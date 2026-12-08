// The real clients for one request, built from the configuration. Tests pass their own.

import { makeChain } from './chain.js';
import { fetchCoin } from './coin.js';
import { CHECK_CACHE_S } from './constants.js';
import { makeJupiter } from './jupiter.js';
import { makeKeys } from './keys.js';
import { makePorkbun } from './porkbun.js';
import { storeFor } from './store.js';
import { realClock } from './util.js';
import { makeVercel } from './vercel.js';
import { secretsOf } from './config.js';

/** The coin behind a CA, cached 10 minutes in the store. */
export async function coinCached(store, jup, ca, fetchImpl) {
  const key = `coin:${ca}`;
  const hit = await store.getJson(key).catch(() => null);
  if (hit) return hit.coin;
  const coin = await fetchCoin(ca, { jup, ...(fetchImpl ? { fetchImpl } : {}) });
  await store.set(key, { coin }, { ex: CHECK_CACHE_S }).catch(() => {});
  return coin;
}

export function makeDeps(c) {
  const store = storeFor(c);
  const jup = makeJupiter({ base: c.jupBase, apiKey: c.jupApiKey });
  const keys = makeKeys(c.seed);
  return {
    cfg: c,
    store,
    jup,
    keys,
    chain: makeChain({ rpcUrl: c.rpcUrl }),
    porkbun: makePorkbun(c.porkbun || {}),
    vercel: c.vercel ? makeVercel(c.vercel) : null,
    clock: realClock,
    coin: (ca) => coinCached(store, jup, ca),
    secrets: secretsOf(c),
  };
}
