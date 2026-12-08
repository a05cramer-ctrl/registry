// The order state machine end to end (fakes for chain, Porkbun, Vercel; memory store), refunds,
// the crank's reserve rule, and the buyer's transaction builder.

import test from 'node:test';
import assert from 'node:assert/strict';
import { Keypair, PublicKey, VersionedTransaction } from '@solana/web3.js';
import bs58 from 'bs58';
import { K, TRANSITIONS, advance, newOrder, pendingReserve, publicView, transition } from '../src/orders.js';
import { memoFor, signQuote } from '../src/quote.js';
import { crankBudget, runRefunds } from '../src/crank.js';
import { makeKeys } from '../src/keys.js';
import { buildPayTx, checkPayTx } from '../src/paytx.js';
import { FIXED_RESERVE_LAMPORTS, JUPITER_PROGRAM, MIN_BUY_LAMPORTS } from '../src/constants.js';
import { QSECRET, SEED, addr, orderDeps, payTx, sigOf } from './fakes.mjs';

async function placed(d, { domain = 'pepe.fun', paid = true, lamportsPaid = null } = {}) {
  const payer = addr('payer');
  const { quote } = signQuote(QSECRET, { domain, cost_cents: 199, sol_usd: 150, payer, ca: addr('ca'), now: d.clock.now() });
  const sig = sigOf();
  if (paid) d.chain.txs.set(sig, payTx({ payer, treasury: d.treasury, lamports: lamportsPaid ?? quote.lamports, memo: memoFor(quote) }));
  const o = newOrder(quote, sig, d.clock.now());
  await d.store.set(K.order(o.id), o);
  return { o, quote, sig, payer };
}

test('order: paid -> registering -> dns -> live, with the page, the feed and the counters', async () => {
  const d = orderDeps();
  const { o, quote, sig } = await placed(d);
  const done = await advance(d, o.id);
  assert.equal(done.state, 'live');
  assert.deepEqual(done.history.map((h) => h.state), ['confirming', 'registering', 'dns', 'live']);
  assert.equal(d.porkbun.created.length, 1);
  assert.equal(d.porkbun.created[0].cost, 199, 'the exact Porkbun price');
  assert.match(d.porkbun.created[0].key, /^[0-9a-f-]{36}$/);
  assert.deepEqual(d.porkbun.deleted.sort(), ['1', '2']);
  assert.deepEqual(d.porkbun.added.map((r) => `${r.name}|${r.type}|${r.content}`), ['|A|216.198.79.1', 'www|CNAME|cname.vercel-dns.com']);
  assert.deepEqual(d.vercel.domains, ['pepe.fun']);
  const site = await d.store.getJson(K.site('pepe.fun'));
  assert.equal(site.owner, addr('payer'));
  assert.equal(site.ticker, 'TEST');
  assert.equal(await d.store.get(K.sold), '1');
  assert.equal(await d.store.get(K.lamportsIn), quote.lamports);
  assert.equal(await d.store.get(K.marginOwed), quote.margin_lamports);
  assert.equal(JSON.parse((await d.store.range(K.recent, 0, 11))[0]).domain, 'pepe.fun');
  assert.deepEqual(await d.store.smembers(K.open), []);
  const v = publicView(done);
  assert.equal(v.url, 'https://pepe.fun');
  assert.equal(v.sig, sig);
  // running it again does nothing more
  await advance(d, o.id);
  assert.equal(d.porkbun.created.length, 1);
});

test('order: the registrar says no -> refund_due with a clear message, nothing registered', async () => {
  for (const code of ['INSUFFICIENT_FUNDS', 'DOMAIN_NOT_AVAILABLE', 'ORDER_TOO_LARGE']) {
    const d = orderDeps();
    d.porkbun.createError = { code };
    const { o, quote } = await placed(d);
    const r = await advance(d, o.id);
    assert.equal(r.state, 'refund_due', code);
    assert.match(r.message, /Refund queued/);
    assert.equal(r.refund.lamports, quote.lamports);
    assert.deepEqual(await d.store.smembers(K.refunds), [o.id]);
    assert.equal(BigInt(await pendingReserve(d.store)), BigInt(quote.lamports), 'owed refunds are reserved');
  }
});

test('order: a network error keeps it registering (same idempotency key next time); DNS/Vercel errors retry', async () => {
  const d = orderDeps();
  d.porkbun.createError = { code: 'NETWORK' };
  const { o } = await placed(d);
  let r = await advance(d, o.id);
  assert.equal(r.state, 'registering');
  d.porkbun.createError = null;
  d.vercel.fail = true;
  r = await advance(d, o.id);
  assert.equal(r.state, 'dns');
  assert.match(r.error, /vercel down/);
  d.vercel.fail = false;
  r = await advance(d, o.id);
  assert.equal(r.state, 'live');
});

test('order: payments that do not match are refused or refunded, never registered', async () => {
  let d = orderDeps();
  let p = await placed(d, { lamportsPaid: '5' });
  let r = await advance(d, p.o.id);
  assert.equal(r.state, 'refund_due', 'underpaid: what came in goes back');
  assert.equal(r.refund.lamports, '5');
  assert.equal(d.porkbun.created.length, 0);

  d = orderDeps();
  p = await placed(d, { paid: false });
  r = await advance(d, p.o.id, { budgetMs: 10_000 });
  assert.equal(r.state, 'confirming', 'not on chain yet: keeps looking');
  d.clock.tick(8 * 60_000);
  r = await advance(d, p.o.id, { budgetMs: 5_000 });
  assert.equal(r.state, 'rejected');
  assert.match(r.message, /Nothing was charged/);
});

test('order: one order at a time (lock) and only allowed transitions', async () => {
  const d = orderDeps();
  const { o } = await placed(d);
  await d.store.claim(K.lock(o.id), '1', 55);
  const r = await advance(d, o.id);
  assert.equal(r.state, 'confirming', 'locked: untouched');
  assert.throws(() => transition({ ...o, state: 'live' }, 'refund_due', 1));
  assert.throws(() => transition({ ...o, state: 'confirming' }, 'live', 1));
  assert.deepEqual(TRANSITIONS.refunding, ['refunded', 'refund_due']);
});

test('refunds: sent once, settled when confirmed, resent when the blockhash expired', async () => {
  const d = orderDeps();
  const keys = makeKeys(SEED);
  d.treasury = keys.treasury().publicKey.toBase58();
  d.porkbun.createError = { code: 'DOMAIN_NOT_AVAILABLE' };
  const { o, payer } = await placed(d);
  await advance(d, o.id);
  d.chain.sol.set(d.treasury, 10_000_000_000n);
  const cfg = { seed: SEED };
  let r = await runRefunds({ cfg, keys, store: d.store, chain: d.chain, clock: d.clock });
  assert.equal(r.sent.length, 1);
  let cur = await d.store.getJson(K.order(o.id));
  assert.equal(cur.state, 'refunding');
  const tx = VersionedTransaction.deserialize(Buffer.from(d.chain.sent[0], 'base64'));
  assert.ok(tx.message.staticAccountKeys.some((k) => k.toBase58() === payer), 'goes back to the payer');
  // not landed, blockhash still valid: wait
  r = await runRefunds({ cfg, keys, store: d.store, chain: d.chain, clock: d.clock });
  assert.equal(r.waiting.length, 1);
  assert.equal(d.chain.sent.length, 1);
  // expired: sent again
  d.chain.height = 5000;
  r = await runRefunds({ cfg, keys, store: d.store, chain: d.chain, clock: d.clock });
  assert.equal(d.chain.sent.length, 2);
  cur = await d.store.getJson(K.order(o.id));
  d.chain.status.set(cur.refund.sig, { confirmed: true, err: null });
  r = await runRefunds({ cfg, keys, store: d.store, chain: d.chain, clock: d.clock });
  assert.equal(r.settled.length, 1);
  cur = await d.store.getJson(K.order(o.id));
  assert.equal(cur.state, 'refunded');
  assert.deepEqual(await d.store.smembers(K.refunds), []);
  assert.equal(await pendingReserve(d.store), 0n);
});

test('crank: spends only the margin owed, never the reserve', () => {
  const sol = (n) => BigInt(Math.round(n * 1e9));
  assert.equal(crankBudget({ balance: sol(1), reserve: sol(0.5), marginOwed: sol(0.1) }), sol(0.1));
  assert.equal(crankBudget({ balance: sol(1), reserve: sol(0.95), marginOwed: sol(0.1) }), sol(0.05), 'capped by what is above the reserve');
  assert.equal(crankBudget({ balance: sol(1), reserve: sol(1.2), marginOwed: sol(0.1) }), 0n, 'below the reserve: nothing');
  assert.equal(crankBudget({ balance: sol(1), reserve: 0n, marginOwed: MIN_BUY_LAMPORTS - 1n }), 0n, 'too small to bother');
  assert.equal(crankBudget({ balance: sol(1), reserve: 0n, marginOwed: sol(0.2), bps: 5000 }), sol(0.1));
  assert.ok(FIXED_RESERVE_LAMPORTS > 0n);
});

test('pay tx: SOL only -> exact transfer + memo, one signer; tampering and foreign programs are refused', () => {
  const payer = Keypair.generate().publicKey.toBase58();
  const treasury = addr('treasury');
  const memo = 'registry:pepe.fun:00112233aabbccdd';
  const blockhash = bs58.encode(Buffer.alloc(32, 3));
  const tx = buildPayTx({ payer, treasury, lamports: '39933334', memo, blockhash });
  assert.equal(tx.message.header.numRequiredSignatures, 1);
  assert.ok(checkPayTx(tx, { payer, treasury, lamports: '39933334', memo }));
  assert.throws(() => checkPayTx(tx, { payer, treasury, lamports: '1', memo }), /quoted amount/);
  assert.throws(() => checkPayTx(tx, { payer, treasury, lamports: '39933334', memo: 'registry:x.fun:1' }), /does not match/);
  const evil = { programId: addr('evil'), accounts: [], data: '' };
  const swap = { computeBudgetInstructions: [], setupInstructions: [], swapInstruction: evil, cleanupInstruction: null, otherInstructions: [], addressLookupTableAddresses: [] };
  assert.throws(() => buildPayTx({ payer, treasury, lamports: '1', memo, blockhash, swap }), /unexpected program/);
});

test('pay tx: with a Jupiter ExactOut swap in front, compute limit raised, still one signature', () => {
  const payer = Keypair.generate().publicKey.toBase58();
  const treasury = addr('treasury');
  const memo = 'registry:pepe.fun:00112233aabbccdd';
  const blockhash = bs58.encode(Buffer.alloc(32, 4));
  const cu = Buffer.alloc(5);
  cu[0] = 2;
  cu.writeUInt32LE(150_000, 1);
  const jupIx = { programId: JUPITER_PROGRAM, accounts: [{ pubkey: payer, isSigner: true, isWritable: true }, { pubkey: addr('pool'), isSigner: false, isWritable: true }], data: Buffer.from([1, 2, 3]).toString('base64') };
  const swap = {
    computeBudgetInstructions: [{ programId: 'ComputeBudget111111111111111111111111111111', accounts: [], data: cu.toString('base64') }],
    setupInstructions: [],
    swapInstruction: jupIx,
    cleanupInstruction: null,
    otherInstructions: [],
    addressLookupTableAddresses: [],
  };
  const tx = buildPayTx({ payer, treasury, lamports: '1000', memo, blockhash, swap });
  const first = tx.message.compiledInstructions[0];
  assert.equal(Buffer.from(first.data).readUInt32LE(1), 190_000);
  const programs = tx.message.compiledInstructions.map((ix) => tx.message.staticAccountKeys[ix.programIdIndex].toBase58());
  assert.deepEqual(programs, ['ComputeBudget111111111111111111111111111111', JUPITER_PROGRAM, '11111111111111111111111111111111', 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr']);
  assert.ok(new PublicKey(payer).equals(tx.message.staticAccountKeys[0]));
});
