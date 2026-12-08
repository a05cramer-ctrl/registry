// The endpoints with fakes behind them: calm "not configured" answers, search, quote, order
// (including replay), site routing and the owner's edit, stats, cron auth.

import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign as edSign } from 'node:crypto';
import { loadConfig, shopReady } from '../src/config.js';
import { create as createSearch } from '../src/handlers/search.js';
import { create as createQuote } from '../src/handlers/quote.js';
import { create as createOrder } from '../src/handlers/order.js';
import { create as createSite } from '../src/handlers/site.js';
import { create as createStats } from '../src/handlers/stats.js';
import { create as createCrank } from '../src/handlers/crank.js';
import { create as createRefunds } from '../src/handlers/refunds.js';
import { create as createSwap } from '../src/handlers/swap.js';
import { makeKeys } from '../src/keys.js';
import { makeLimiter } from '../src/rpcproxy.js';
import { K } from '../src/orders.js';
import { clearStatsCache } from '../src/stats.js';
import { contentHash, editMessage } from '../src/sites.js';
import { hostAllowed } from '../src/hosts.js';
import { b58encode } from '../src/base58.js';
import { SOL_MINT } from '../src/constants.js';
import { QSECRET, SECRET, SEED, addr, call, orderDeps, payTx } from './fakes.mjs';

const ENV = {
  HELIUS_API_KEY: 'helius-test', MASTER_SEED: SEED, QUOTE_SECRET: QSECRET, CRON_SECRET: SECRET,
  PORKBUN_API_KEY: 'pk1_test', PORKBUN_SECRET_KEY: 'sk1_test', VERCEL_TOKEN: 'vt_test', VERCEL_TEAM_ID: 'team_test',
  UPSTASH_REDIS_REST_URL: 'https://test-1.upstash.io', UPSTASH_REDIS_REST_TOKEN: 'up_test',
};
const cfgOf = (env) => () => loadConfig({ env });

function world() {
  const d = orderDeps();
  const keys = makeKeys(SEED);
  d.keys = keys;
  d.cfg = loadConfig({ env: ENV });
  d.treasury = keys.treasury().publicKey.toBase58();
  d.jup = { prices: async () => new Map([[SOL_MINT, 150]]) };
  d.porkbun.check = async (list) => new Map(list.map((x) => [x, x.startsWith('taken') ? { domain: x, status: 'taken' } : x.startsWith('prem') ? { domain: x, status: 'premium' } : { domain: x, status: 'available', cost_cents: 199, renew_cents: 1700 }]));
  d.porkbun.pricing = async () => ({ fun: { registration_cents: 199, renewal_cents: 1700 }, com: { registration_cents: 1108, renewal_cents: 1108 }, io: { registration_cents: 3000, renewal_cents: 3000 } });
  return { d, deps: () => d };
}

test('config: shop opens only with every key; Upstash host joins the allowlist', () => {
  assert.equal(shopReady(loadConfig({ env: {} })), false);
  assert.equal(shopReady(loadConfig({ env: ENV })), true);
  assert.equal(shopReady(loadConfig({ env: { ...ENV, QUOTE_SECRET: 'short' } })), false);
  assert.ok(hostAllowed('https://test-1.upstash.io/', ENV));
  assert.ok(!hostAllowed('https://evil.example/', ENV));
  assert.ok(!hostAllowed('http://api.porkbun.com/', ENV));
  assert.ok(hostAllowed('https://api.porkbun.com/api/json/v3/pricing/get', {}));
});

test('no keys: search, quote, swap, order, stats answer "not configured", calmly', async () => {
  const empty = cfgOf({});
  const boom = () => { throw new Error('must not build clients'); };
  for (const [h, req] of [
    [createSearch({ cfg: empty, deps: () => ({ clock: { now: () => 0 } }) }), { url: '/api/search?q=pepe', query: { q: 'pepe' } }],
    [createQuote({ cfg: empty, deps: boom }), { method: 'POST', body: { domain: 'a.fun' } }],
    [createSwap({ cfg: empty, deps: boom }), { method: 'POST', body: {} }],
    [createOrder({ cfg: empty, deps: boom }), { method: 'POST', body: {} }],
    [createOrder({ cfg: empty, deps: boom }), { method: 'GET', url: '/api/order?id=00' }],
    [createStats({ cfg: empty, deps: boom }), {}],
  ]) {
    const r = await call(h, req);
    assert.equal(r.statusCode, 503);
    assert.deepEqual(r.json, { ok: false, error: 'not configured' });
  }
});

test('search: a name gives priced candidates in SOL, taken ones marked, premium hidden', async () => {
  const { deps } = world();
  const h = createSearch({ cfg: cfgOf(ENV), deps, limit: makeLimiter({ max: 100 }) });
  const r = await call(h, { url: '/api/search?q=pepe', query: { q: 'pepe' } });
  assert.equal(r.statusCode, 200);
  assert.equal(r.json.results[0].domain, 'pepe.fun');
  assert.equal(r.json.results[0].status, 'available');
  assert.equal(r.json.results[0].usd_cents, 599);
  assert.equal(r.json.results[0].lamports, '39933334');
  const p = await call(h, { url: '/api/search', query: {} });
  assert.deepEqual(p.json.from, [{ tld: 'fun', usd_cents: 599 }, { tld: 'com', usd_cents: 1508 }], '$30 .io is over the cap');
  assert.equal(p.json.open, true);
});

test('quote + order: pay, POST, live; the same signature cannot buy twice', async () => {
  const { d, deps } = world();
  const payer = addr('payer');
  const q = await call(createQuote({ cfg: cfgOf(ENV), deps }), { method: 'POST', body: { domain: 'pepe.fun', payer, ca: addr('ca') } });
  assert.equal(q.statusCode, 200, JSON.stringify(q.json));
  assert.equal(q.json.treasury, d.treasury);
  const sig = b58encode(Buffer.alloc(64, 9));
  d.chain.txs.set(sig, payTx({ payer, treasury: d.treasury, lamports: q.json.quote.lamports, memo: q.json.memo }));
  const order = createOrder({ cfg: cfgOf(ENV), deps, budgetMs: 10_000 });
  const r = await call(order, { method: 'POST', body: { token: q.json.token, signature: sig } });
  assert.equal(r.statusCode, 200, JSON.stringify(r.json));
  assert.equal(r.json.order.state, 'live');
  assert.equal(r.json.order.url, 'https://pepe.fun');
  const again = await call(order, { method: 'POST', body: { token: q.json.token, signature: sig } });
  assert.equal(again.json.order.state, 'live', 'same quote + same signature: the same order');
  const q2 = await call(createQuote({ cfg: cfgOf(ENV), deps }), { method: 'POST', body: { domain: 'pepecoin.fun', payer } });
  const replay = await call(order, { method: 'POST', body: { token: q2.json.token, signature: sig } });
  assert.equal(replay.statusCode, 409, 'one payment, one domain');
  const other = await call(order, { method: 'POST', body: { token: q.json.token, signature: b58encode(Buffer.alloc(64, 8)) } });
  assert.equal(other.statusCode, 409, 'one quote, one payment');
  const st = await call(order, { method: 'GET', url: `/api/order?id=${r.json.order.id}`, query: { id: r.json.order.id } });
  assert.equal(st.json.order.state, 'live');
  const bad = await call(order, { method: 'POST', body: { token: q.json.token.replace(/.$/, 'A'), signature: sig } });
  assert.equal(bad.statusCode, 400);
  const taken = await call(createQuote({ cfg: cfgOf(ENV), deps }), { method: 'POST', body: { domain: 'taken.fun', payer } });
  assert.equal(taken.statusCode, 409);
});

test('site: sold domain -> coin page; anything else -> the landing; owner edit saved once', async () => {
  const { d, deps } = world();
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const owner = b58encode(publicKey.export({ format: 'der', type: 'spki' }).subarray(12));
  await d.store.set(K.site('pepe.fun'), { domain: 'pepe.fun', ca: addr('ca'), name: 'Pepe', ticker: 'PEPE', image: null, headline: '', description: 'frog', links: { x: null, telegram: null, website: null }, owner });
  const h = createSite({ cfg: cfgOf(ENV), deps });
  const page = await call(h, { headers: { host: 'www.pepe.fun' } });
  assert.equal(page.statusCode, 200);
  assert.match(page.headers['content-type'], /text\/html/);
  assert.ok(page.body.includes('Pepe') && page.body.includes(addr('ca')));
  for (const host of ['useregistry.fun', 'unsold.fun', 'x.vercel.app']) {
    const r = await call(h, { headers: { host } });
    assert.equal(r.statusCode, 302, host);
    assert.equal(r.headers.location, '/index.html');
  }
  const fields = { headline: 'Frogs only', description: 'new', links: { x: 'https://x.com/pepe', telegram: null, website: null } };
  const nonce = 'cd'.repeat(12);
  const time = d.clock.now();
  const signature = b58encode(edSign(null, Buffer.from(editMessage({ domain: 'pepe.fun', nonce, time, hash: contentHash(fields) })), privateKey));
  const body = { domain: 'pepe.fun', nonce, time, fields, signature };
  const e1 = await call(h, { method: 'POST', headers: { host: 'pepe.fun' }, body });
  assert.equal(e1.statusCode, 200, JSON.stringify(e1.json));
  assert.equal((await d.store.getJson(K.site('pepe.fun'))).headline, 'Frogs only');
  const e2 = await call(h, { method: 'POST', headers: { host: 'pepe.fun' }, body });
  assert.equal(e2.statusCode, 409, 'a signature works once');
});

test('stats: counts from the order flow, the real recent feed only', async () => {
  clearStatsCache();
  const { d, deps } = world();
  d.store.set(K.sold, '3');
  d.store.set(K.lamportsIn, '1500000000');
  await d.store.push(K.recent, { domain: 'pepe.fun', name: 'Pepe', ticker: 'PEPE', image: null, at: 1 }, 12);
  const r = await call(createStats({ cfg: cfgOf(ENV), deps }), {});
  assert.equal(r.statusCode, 200);
  assert.equal(r.json.domains_sold, 3);
  assert.equal(r.json.sol_collected, 1.5);
  assert.equal(r.json.registry_burned, 0);
  assert.deepEqual(r.json.recent.map((x) => x.domain), ['pepe.fun']);
});

test('cron endpoints: only with the secret', async () => {
  const { deps } = world();
  for (const h of [createCrank({ cfg: cfgOf(ENV), deps }), createRefunds({ cfg: cfgOf(ENV), deps })]) {
    const r = await call(h, { method: 'POST', headers: { authorization: 'Bearer nope' } });
    assert.equal(r.statusCode, 401);
  }
  const g = await call(createCrank({ cfg: cfgOf(ENV), deps }), { method: 'GET' });
  assert.equal(g.json.treasury, makeKeys(SEED).treasury().publicKey.toBase58());
  const ok = await call(createRefunds({ cfg: cfgOf(ENV), deps }), { method: 'POST', headers: { authorization: `Bearer ${SECRET}` } });
  assert.equal(ok.statusCode, 200);
});
