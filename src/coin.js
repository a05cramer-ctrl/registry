// A pump.fun coin's public face, read server-side from DexScreener and Jupiter: name, ticker,
// image, description, links, price and market cap. Anything that is not there stays empty.

import { safeFetch } from './hosts.js';
import { DEX_BASE } from './constants.js';

const httpsUrl = (u) => {
  try {
    const x = new URL(String(u));
    return x.protocol === 'https:' ? x.href : null;
  } catch {
    return null;
  }
};
const clip = (s, n) => (typeof s === 'string' ? s.replace(/\s+/g, ' ').trim().slice(0, n) : '');

/** DexScreener pairs + a Jupiter token -> one coin. Pure. */
export function mergeCoin(mint, pairs, jup) {
  const mine = (Array.isArray(pairs) ? pairs : []).filter((p) => p && p.baseToken && p.baseToken.address === mint);
  mine.sort((a, b) => ((b.liquidity && b.liquidity.usd) || 0) - ((a.liquidity && a.liquidity.usd) || 0));
  const p = mine[0] || null;
  const info = (p && p.info) || {};
  const links = { x: null, telegram: null, website: null };
  for (const s of info.socials || []) {
    const t = String(s.type || '').toLowerCase();
    if ((t === 'twitter' || t === 'x') && !links.x) links.x = httpsUrl(s.url);
    if (t === 'telegram' && !links.telegram) links.telegram = httpsUrl(s.url);
  }
  for (const w of info.websites || []) if (!links.website) links.website = httpsUrl(w.url);
  if (jup) {
    links.x = links.x || httpsUrl(jup.twitter);
    links.telegram = links.telegram || httpsUrl(jup.telegram);
    links.website = links.website || httpsUrl(jup.website);
  }
  const name = clip((p && p.baseToken.name) || (jup && jup.name), 40);
  const ticker = clip((p && p.baseToken.symbol) || (jup && jup.symbol), 16).replace(/^\$/, '');
  if (!name && !ticker) return null;
  return {
    ca: mint,
    name: name || ticker,
    ticker: ticker || name,
    image: httpsUrl(info.imageUrl) || httpsUrl(jup && jup.icon),
    description: clip(info.description || (jup && jup.description) || '', 600),
    links,
    price_usd: p && p.priceUsd ? Number(p.priceUsd) : jup && jup.usdPrice ? Number(jup.usdPrice) : null,
    mcap_usd: p ? Number(p.marketCap || p.fdv) || null : jup && jup.mcap ? Number(jup.mcap) : null,
  };
}

export async function fetchCoin(mint, { jup, fetchImpl = safeFetch } = {}) {
  const dex = (async () => {
    try {
      const r = await fetchImpl(`${DEX_BASE}/tokens/v1/solana/${encodeURIComponent(mint)}`, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(6000) });
      return r.ok ? await r.json() : [];
    } catch {
      return [];
    }
  })();
  const j = jup ? jup.token(mint).catch(() => null) : Promise.resolve(null);
  const [pairs, token] = await Promise.all([dex, j]);
  return mergeCoin(mint, pairs, token);
}
