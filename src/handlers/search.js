// GET /api/search            the price table ("from $X" per TLD), public Porkbun pricing, cached 6 h
// GET /api/search?q=<CA|name> the coin (for a CA) and up to 12 domains with availability and price

import { loadConfig, shopReady } from '../config.js';
import { CHECK_CACHE_S, MAX_DOMAIN_USD, PRICING_CACHE_S, SERVICE_USD, SOL_MINT, TLDS } from '../constants.js';
import { makeDeps } from '../deps.js';
import { allow, clientIp, notConfigured, query, send } from '../http.js';
import { candidates, isMint } from '../names.js';
import { lamportsFor, totalCents } from '../quote.js';
import { makeLimiter } from '../rpcproxy.js';

const limiter = makeLimiter({ max: 20, windowMs: 60_000 });

/** Availability for `domains`, from the 10-minute cache where possible. Unknown answers are not cached. */
export async function checkCached({ store, porkbun }, domains) {
  const out = new Map();
  const miss = [];
  for (const d of domains) {
    const hit = await store.getJson(`chk:${d}`).catch(() => null);
    if (hit) out.set(d, hit);
    else miss.push(d);
  }
  if (miss.length) {
    const fresh = await porkbun.check(miss, MAX_DOMAIN_USD);
    for (const [d, v] of fresh) {
      out.set(d, v);
      if (v.status !== 'unknown') await store.set(`chk:${d}`, v, { ex: CHECK_CACHE_S }).catch(() => {});
    }
  }
  return out;
}

export function create({ cfg = loadConfig, deps = makeDeps, limit = limiter } = {}) {
  return async function search(req, res) {
    if (!allow(req, res, ['GET'])) return;
    let c;
    let d;
    try {
      c = cfg();
      d = deps(c);
    } catch {
      return notConfigured(res);
    }
    const q = query(req, 'q').trim().slice(0, 80);
    try {
      if (!q) {
        let pricing = await d.store.getJson('pricing').catch(() => null);
        if (!pricing) {
          pricing = await d.porkbun.pricing(TLDS);
          if (Object.keys(pricing).length) await d.store.set('pricing', pricing, { ex: PRICING_CACHE_S }).catch(() => {});
        }
        const from = Object.entries(pricing)
          .filter(([, p]) => p.registration_cents <= MAX_DOMAIN_USD * 100)
          .map(([tld, p]) => ({ tld, usd_cents: totalCents(p.registration_cents) }))
          .sort((a, b) => a.usd_cents - b.usd_cents);
        return send(res, 200, { ok: true, open: shopReady(c), from }, 'public, s-maxage=3600');
      }
      if (!shopReady(c)) return notConfigured(res);
      if (!limit.take(clientIp(req), 1, d.clock.now()).ok) return send(res, 429, { ok: false, error: 'Too many searches. Try again in a minute.' });
      let coin = null;
      if (isMint(q)) {
        coin = await d.coin(q);
        if (!coin) return send(res, 404, { ok: false, error: 'No coin found for this CA yet. Type a name instead.' });
      }
      const list = coin ? candidates({ name: coin.name, ticker: coin.ticker }) : candidates({ name: q, typed: q });
      if (!list.length) return send(res, 400, { ok: false, error: 'Type a name with letters or numbers.' });
      let checked;
      try {
        checked = await checkCached(d, list);
      } catch (err) {
        if (err && err.code === 'RATE_LIMIT_EXCEEDED') return send(res, 429, { ok: false, error: 'Lots of searches right now. Try again in a minute.' });
        throw err;
      }
      const prices = await d.jup.prices([SOL_MINT]).catch(() => new Map());
      const solUsd = prices.get(SOL_MINT) || null;
      const results = list
        .map((dom) => checked.get(dom) || { domain: dom, status: 'unknown' })
        .filter((r) => r.status === 'available' || r.status === 'taken' || r.status === 'unknown')
        .map((r) => {
          if (r.status !== 'available') return { domain: r.domain, status: r.status };
          const usd = totalCents(r.cost_cents);
          const lam = solUsd ? lamportsFor(usd, solUsd) : null;
          return { domain: r.domain, status: 'available', usd_cents: usd, renew_cents: r.renew_cents === null ? null : r.renew_cents + 0, lamports: lam === null ? null : lam.toString() };
        });
      return send(res, 200, { ok: true, coin, results, sol_usd: solUsd, service_usd: SERVICE_USD });
    } catch {
      return send(res, 502, { ok: false, error: 'Search is not answering right now. Try again.' });
    }
  };
}

export default create();
