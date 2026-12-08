// The live numbers on the site: domains sold, SOL paid in, $REGISTRY bought and burned, and the
// last 12 domains registered. Counted by the order flow and the crank as they happen; nothing is
// ever estimated or filled in.

import { SOL_MINT, STATS_CACHE_MS } from './constants.js';
import { K } from './orders.js';
import { brief, solNumber, uiAmount } from './util.js';

export async function computeStats({ cfg, keys, store, chain, jup, clock }) {
  const out = { ok: true, domains_sold: null, sol_collected: null, registry_burned: null, registry_mint: cfg.mint, treasury: null, sol_usd: null, recent: [], updated_at: Math.floor(clock.now() / 1000) };
  const errors = {};
  const part = async (name, fn) => {
    try {
      return await fn();
    } catch (err) {
      errors[name] = brief(err, [cfg.rpcUrl, cfg.seed]);
      return undefined;
    }
  };
  if (keys) out.treasury = keys.treasury().publicKey.toBase58();
  const [sold, lin, burned, recent, prices] = await Promise.all([
    part('sold', () => store.get(K.sold)),
    part('sol', () => store.get(K.lamportsIn)),
    part('burned', () => store.get(K.burnedRaw)),
    part('recent', () => store.range(K.recent, 0, 11)),
    part('prices', () => jup.prices([SOL_MINT])),
  ]);
  if (sold !== undefined) out.domains_sold = Number(sold || 0);
  if (lin !== undefined) out.sol_collected = solNumber(BigInt(lin || 0));
  if (prices && prices.get(SOL_MINT)) out.sol_usd = prices.get(SOL_MINT);
  if (Array.isArray(recent)) {
    out.recent = recent.map((r) => {
      try {
        const v = typeof r === 'string' ? JSON.parse(r) : r;
        return { domain: v.domain, name: v.name || null, ticker: v.ticker || null, image: v.image || null, at: v.at };
      } catch {
        return null;
      }
    }).filter((r) => r && r.domain);
  }
  if (burned !== undefined) {
    const raw = BigInt(burned || 0);
    if (raw === 0n) out.registry_burned = 0;
    else if (cfg.mint) {
      const info = await part('mint', () => chain.mintInfo(cfg.mint));
      if (info) out.registry_burned = uiAmount(raw, info.decimals);
    }
  }
  if (Object.keys(errors).length) out.errors = errors;
  if (out.domains_sold === null) out.ok = false;
  return out;
}

let cached = null;
let inFlight = null;
export async function cachedStats(deps, now = deps.clock.now()) {
  if (cached && now - cached.at < STATS_CACHE_MS) return cached.value;
  if (!inFlight) {
    inFlight = computeStats(deps)
      .then((value) => {
        cached = { at: deps.clock.now(), value };
        return value;
      })
      .finally(() => {
        inFlight = null;
      });
  }
  return inFlight;
}
export const clearStatsCache = () => {
  cached = null;
  inFlight = null;
};
