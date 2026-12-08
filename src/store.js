// The little state REGISTRY keeps: Upstash Redis over its REST API (one command per POST), or an
// in-memory map when Redis is not configured (one instance only: fine for availability caching,
// never used for orders, which need Redis). Same small command set either way.

import { safeFetch } from './hosts.js';

export function makeRedis({ url, token, fetchImpl = safeFetch, timeoutMs = 6000 }) {
  async function cmd(...args) {
    let res;
    try {
      res = await fetchImpl(url, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(args.map((a) => (typeof a === 'bigint' ? a.toString() : a))),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      throw new Error(`redis ${args[0]}: network`);
    }
    let j = null;
    try {
      j = await res.json();
    } catch {
      /* not json */
    }
    if (!res.ok || !j || j.error) throw new Error(`redis ${args[0]}: ${(j && j.error) || `http ${res.status}`}`);
    return j.result;
  }
  return wrap(cmd, true);
}

/** In-memory store with the same commands (tests and the no-Redis fallback). `clock` for expiry. */
export function makeMemoryStore({ clock = { now: () => Date.now() } } = {}) {
  const data = new Map(); // key -> { v, exp }
  const live = (k) => {
    const e = data.get(k);
    if (e && e.exp && clock.now() >= e.exp) {
      data.delete(k);
      return undefined;
    }
    return e;
  };
  async function cmd(name, ...a) {
    const op = name.toUpperCase();
    if (op === 'GET') return live(a[0]) ? live(a[0]).v : null;
    if (op === 'SET') {
      const [k, v, ...opts] = a;
      let exp = 0;
      let nx = false;
      for (let i = 0; i < opts.length; i++) {
        const o = String(opts[i]).toUpperCase();
        if (o === 'EX') exp = clock.now() + Number(opts[++i]) * 1000;
        else if (o === 'NX') nx = true;
      }
      if (nx && live(k)) return null;
      data.set(k, { v: String(v), exp });
      return 'OK';
    }
    if (op === 'DEL') return a.reduce((n, k) => n + (data.delete(k) ? 1 : 0), 0);
    if (op === 'INCRBY') {
      const cur = live(a[0]);
      const n = BigInt(cur ? cur.v : 0) + BigInt(a[1]);
      data.set(a[0], { v: n.toString(), exp: cur ? cur.exp : 0 });
      return Number(n);
    }
    if (op === 'LPUSH') {
      const cur = live(a[0]);
      const list = cur ? JSON.parse(cur.v) : [];
      for (const v of a.slice(1)) list.unshift(String(v));
      data.set(a[0], { v: JSON.stringify(list), exp: 0 });
      return list.length;
    }
    if (op === 'LRANGE') {
      const cur = live(a[0]);
      const list = cur ? JSON.parse(cur.v) : [];
      const end = Number(a[2]) < 0 ? list.length + Number(a[2]) : Number(a[2]);
      return list.slice(Number(a[1]), end + 1);
    }
    if (op === 'LTRIM') {
      const cur = live(a[0]);
      if (!cur) return 'OK';
      const list = JSON.parse(cur.v);
      cur.v = JSON.stringify(list.slice(Number(a[1]), Number(a[2]) + 1));
      return 'OK';
    }
    if (op === 'SADD') {
      const cur = live(a[0]);
      const set = new Set(cur ? JSON.parse(cur.v) : []);
      const before = set.size;
      for (const v of a.slice(1)) set.add(String(v));
      data.set(a[0], { v: JSON.stringify([...set]), exp: 0 });
      return set.size - before;
    }
    if (op === 'SREM') {
      const cur = live(a[0]);
      if (!cur) return 0;
      const set = new Set(JSON.parse(cur.v));
      let n = 0;
      for (const v of a.slice(1)) if (set.delete(String(v))) n++;
      cur.v = JSON.stringify([...set]);
      return n;
    }
    if (op === 'SMEMBERS') {
      const cur = live(a[0]);
      return cur ? JSON.parse(cur.v) : [];
    }
    throw new Error(`memory store: ${op} is not supported`);
  }
  const s = wrap(cmd, false);
  s.data = data;
  return s;
}

function wrap(cmd, durable) {
  return {
    durable,
    cmd,
    get: (k) => cmd('GET', k),
    async getJson(k) {
      const v = await cmd('GET', k);
      if (v === null || v === undefined) return null;
      try {
        return JSON.parse(v);
      } catch {
        return null;
      }
    },
    set: (k, v, { ex = 0, nx = false } = {}) => cmd('SET', k, typeof v === 'string' ? v : JSON.stringify(v), ...(ex ? ['EX', ex] : []), ...(nx ? ['NX'] : [])),
    /** true when the key was free and is now ours */
    async claim(k, v, ex = 0) {
      return (await cmd('SET', k, v, ...(ex ? ['EX', ex] : []), 'NX')) === 'OK';
    },
    del: (k) => cmd('DEL', k),
    incrBy: (k, n) => cmd('INCRBY', k, BigInt(n).toString()),
    async push(k, v, max) {
      await cmd('LPUSH', k, typeof v === 'string' ? v : JSON.stringify(v));
      if (max) await cmd('LTRIM', k, 0, max - 1);
    },
    range: (k, a, b) => cmd('LRANGE', k, a, b),
    sadd: (k, v) => cmd('SADD', k, v),
    srem: (k, v) => cmd('SREM', k, v),
    smembers: (k) => cmd('SMEMBERS', k),
  };
}

let fallback = null;
/** Redis when configured, else one shared in-memory store per instance. */
export function storeFor(cfg) {
  if (cfg.redis) return makeRedis(cfg.redis);
  if (!fallback) fallback = makeMemoryStore();
  return fallback;
}
