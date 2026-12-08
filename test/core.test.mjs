// The pure parts: candidate names, Porkbun parsing, quotes, payment checks, DNS plan, Vercel
// payload, host routing and the owner's signed edits.

import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign as edSign } from 'node:crypto';
import { candidates, isMint, slug, validDomain } from '../src/names.js';
import { cents, makePorkbun, parseBulk, parseOne, parsePricing } from '../src/porkbun.js';
import { idempotencyKey, lamportsFor, memoFor, signQuote, totalCents, verifyQuote } from '../src/quote.js';
import { verifyPayment } from '../src/payment.js';
import { planDns, relName } from '../src/dns.js';
import { addDomainRequest, addedOk } from '../src/vercel.js';
import { checkEdit, contentHash, editMessage, hostToDomain, renderSite, siteRecord } from '../src/sites.js';
import { b58encode } from '../src/base58.js';
import { SERVICE_USD } from '../src/constants.js';
import { QSECRET, addr, payTx } from './fakes.mjs';

test('candidates: a coin gives up to 12 clean, unique domains in order', () => {
  const c = candidates({ name: 'Pepe the Frog!', ticker: '$PEPE' });
  assert.ok(c.length <= 12 && c.length >= 10);
  assert.equal(c[0], 'pepe.fun');
  assert.ok(c.includes('usepepethefrog.fun'));
  assert.ok(c.includes('pepethefrogcoin.fun'));
  assert.ok(c.includes('pepesol.fun'));
  assert.ok(c.includes('pepethefrog.xyz') && c.includes('pepethefrog.lol') && c.includes('pepethefrog.wtf') && c.includes('getpepethefrog.com'));
  assert.equal(new Set(c).size, c.length);
  for (const d of c) assert.ok(validDomain(d), d);
});

test('candidates: typed domains come first, labels stay within 63 characters, junk gives nothing', () => {
  assert.equal(candidates({ typed: 'MyCoin.FUN' })[0], 'mycoin.fun');
  const long = candidates({ name: 'x'.repeat(100) });
  for (const d of long) assert.ok(d.split('.')[0].length <= 63, d);
  assert.deepEqual(candidates({ name: '!!!', ticker: '' }), []);
  assert.equal(slug('Ünïcode Çoin'), 'unicodecoin');
  assert.equal(slug('a -- b', { hyphens: true }), 'a-b');
  assert.ok(!validDomain('-bad.fun') && !validDomain('a.b.fun') && !validDomain('bad-.fun') && !validDomain('a--b.fun'));
  assert.ok(isMint(addr('m')) && !isMint('pepe'));
});

test('porkbun: available, taken, premium, price cap, unresolved and invalid', () => {
  const json = {
    status: 'SUCCESS',
    checked: 6,
    domains: {
      'ok.fun': { response: { avail: 'yes', type: 'registration', price: '1.99', regularPrice: '17.00', premium: 'no', additional: { renewal: { type: 'renewal', price: '17.00' } } } },
      'taken.fun': { response: { avail: 'no', price: '1.99' } },
      'prem.fun': { response: { avail: 'yes', type: 'registration', price: '3000.00', premium: 'yes' } },
      'dear.com': { avail: 'yes', price: '25.01', premium: 'no' },
      'edge.com': { avail: 'yes', price: '25.00', premium: 'no' },
    },
    unresolved: ['slow.xyz'],
    invalid: [{ domain: 'bad.zzz', reason: 'tld' }],
    limits: {},
  };
  const asked = ['ok.fun', 'taken.fun', 'prem.fun', 'dear.com', 'edge.com', 'slow.xyz', 'bad.zzz', 'gone.fun'];
  const { results } = parseBulk(json, asked);
  assert.deepEqual(results.get('ok.fun'), { domain: 'ok.fun', status: 'available', cost_cents: 199, renew_cents: 1700 });
  assert.equal(results.get('taken.fun').status, 'taken');
  assert.equal(results.get('prem.fun').status, 'premium');
  assert.equal(results.get('dear.com').status, 'too_expensive');
  assert.equal(results.get('edge.com').status, 'available', '$25.00 exactly is allowed');
  assert.equal(results.get('slow.xyz').status, 'unknown', 'unresolved is NOT unavailable');
  assert.equal(results.get('bad.zzz').status, 'invalid');
  assert.equal(results.get('gone.fun').status, 'unknown');
  const failed = parseBulk({ status: 'ERROR', code: 'RATE_LIMIT_EXCEEDED' }, ['a.fun']);
  assert.equal(failed.rateLimited, true);
  assert.equal(failed.results.get('a.fun').status, 'unknown');
  assert.equal(cents('9.73'), 973);
  assert.equal(cents('x'), null);
  assert.equal(parseOne('a.fun', { avail: 'yes', price: '' }).status, 'unknown');
  assert.deepEqual(parsePricing({ status: 'SUCCESS', pricing: { fun: { registration: '1.99', renewal: '17.00' }, com: { registration: '11.08', renewal: '11.08' } } }, ['fun', 'com', 'io']), {
    fun: { registration_cents: 199, renewal_cents: 1700 },
    com: { registration_cents: 1108, renewal_cents: 1108 },
  });
});

test('porkbun client: header auth, bulk body, idempotent create with exact cost, error codes', async () => {
  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push({ url, init, body: JSON.parse(init.body) });
    if (url.endsWith('/domain/checkDomain')) return { status: 200, json: async () => ({ status: 'SUCCESS', domains: { 'a.fun': { response: { avail: 'yes', price: '1.99', type: 'registration', premium: 'no' } } }, unresolved: [], invalid: [] }) };
    if (url.includes('/domain/create/ok.fun')) return { status: 200, json: async () => ({ status: 'SUCCESS', domain: 'ok.fun', cost: 199, orderId: 7 }) };
    if (url.includes('/domain/create/')) return { status: 400, json: async () => ({ status: 'ERROR', code: 'INSUFFICIENT_FUNDS', message: 'no', cost: 199, balance: 0, shortfall: 199 }) };
    return { status: 404, json: async () => ({}) };
  };
  const pb = makePorkbun({ key: 'pk1_test', secret: 'sk1_test', fetchImpl });
  const r = await pb.check(['a.fun', 'a.fun', 'not a domain']);
  assert.equal(r.get('a.fun').status, 'available');
  assert.deepEqual(seen[0].body, { domains: ['a.fun'] });
  assert.equal(seen[0].init.headers['X-API-Key'], 'pk1_test');
  assert.equal(seen[0].init.headers['X-Secret-API-Key'], 'sk1_test');
  const ok = await pb.create('ok.fun', 199, 'k-1');
  assert.equal(ok.order_id, 7);
  const c = seen.at(-1);
  assert.deepEqual(c.body, { cost: 199, agreeToTerms: 'yes', whoisPrivacy: 'yes' });
  assert.equal(c.init.headers['Idempotency-Key'], 'k-1');
  await assert.rejects(pb.create('poor.fun', 199, 'k-2'), (e) => e.code === 'INSUFFICIENT_FUNDS' && e.shortfall === 199);
  await assert.rejects(makePorkbun({ fetchImpl }).check(['a.fun']), (e) => e.code === 'NOT_CONFIGURED');
});

test('quotes: signed, checked, tamper-proof, 2 minutes', () => {
  const now = 1_800_000_000_000;
  const payer = addr('payer');
  const { token, quote } = signQuote(QSECRET, { domain: 'pepe.fun', cost_cents: 199, sol_usd: 150, payer, ca: null, now });
  assert.equal(quote.usd_cents, 199 + SERVICE_USD * 100);
  assert.equal(totalCents(199), 599);
  // $5.99 at $150 = 0.039933.. SOL, rounded up to the lamport
  assert.equal(quote.lamports, '39933334');
  assert.ok(BigInt(quote.margin_lamports) > 0n && BigInt(quote.margin_lamports) < BigInt(quote.lamports));
  assert.equal(verifyQuote(QSECRET, token, now + 60_000).ok, true);
  assert.equal(verifyQuote(QSECRET, token, now + 121_000).error, 'expired');
  assert.equal(verifyQuote(QSECRET, token, now + 121_000, 90_000).ok, true, 'grace');
  assert.equal(verifyQuote('another-secret-xxxxxxxx', token, now).error, 'tampered');
  const [body, mac] = token.split('.');
  const forged = Buffer.from(JSON.stringify({ ...quote, lamports: '1' })).toString('base64url');
  assert.equal(verifyQuote(QSECRET, `${forged}.${mac}`, now).error, 'tampered');
  assert.equal(verifyQuote(QSECRET, `${body}`, now).error, 'bad_quote');
  assert.equal(verifyQuote(null, token, now).error, 'bad_quote');
  assert.equal(memoFor(quote), `registry:pepe.fun:${quote.id}`);
  assert.equal(lamportsFor(100, 100), 10_000_000n);
  assert.equal(lamportsFor(100, 0), null);
  assert.match(idempotencyKey('sig'), /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(idempotencyKey('sig'), idempotencyKey('sig'));
});

test('payment: amount, payer, memo, failure, inner transfers', () => {
  const payer = addr('payer');
  const treasury = addr('treasury');
  const memo = 'registry:pepe.fun:00112233aabbccdd';
  const want = { payer, treasury, lamports: '1000', memo };
  assert.deepEqual(verifyPayment(payTx({ payer, treasury, lamports: 1000, memo }), want), { ok: true, received: 1000n });
  assert.equal(verifyPayment(payTx({ payer, treasury, lamports: 1500, memo, inner: true }), want).ok, true, 'a swap tx with the transfer inside');
  const short = verifyPayment(payTx({ payer, treasury, lamports: 999, memo }), want);
  assert.deepEqual([short.ok, short.reason, short.received], [false, 'underpaid', 999n]);
  assert.equal(verifyPayment(payTx({ payer, treasury, lamports: 1000, memo: 'registry:other.fun:00112233aabbccdd' }), want).reason, 'memo_mismatch');
  assert.equal(verifyPayment(payTx({ payer: addr('someone'), treasury, lamports: 1000, memo }), want).reason, 'payer_did_not_sign');
  assert.equal(verifyPayment(payTx({ payer, treasury, lamports: 1000, memo, signer: false }), want).reason, 'payer_did_not_sign');
  assert.equal(verifyPayment(payTx({ payer, treasury: addr('x'), lamports: 1000, memo }), want).reason, 'no_payment_to_treasury');
  assert.equal(verifyPayment(payTx({ payer, treasury, lamports: 1000, memo, err: { InstructionError: [0, 'x'] } }), want).reason, 'failed_on_chain');
  assert.equal(verifyPayment(null, want).reason, 'not_found');
});

test('dns: Porkbun parking records go, A @ and CNAME www to Vercel come, NS stays', () => {
  const existing = [
    { id: '1', name: 'pepe.fun', type: 'ALIAS', content: 'pixie.porkbun.com' },
    { id: '2', name: '*.pepe.fun', type: 'CNAME', content: 'pixie.porkbun.com' },
    { id: '3', name: 'pepe.fun', type: 'NS', content: 'curitiba.ns.porkbun.com' },
    { id: '4', name: 'pepe.fun', type: 'TXT', content: 'v=spf1' },
    { id: '5', name: 'mail.pepe.fun', type: 'A', content: '1.2.3.4' },
  ];
  assert.deepEqual(planDns('pepe.fun', existing), {
    deletes: ['1', '2'],
    creates: [
      { name: '', type: 'A', content: '216.198.79.1', ttl: '600' },
      { name: 'www', type: 'CNAME', content: 'cname.vercel-dns.com', ttl: '600' },
    ],
  });
  const done = [{ id: '9', name: 'pepe.fun', type: 'A', content: '216.198.79.1' }, { id: '10', name: 'www.pepe.fun', type: 'CNAME', content: 'cname.vercel-dns.com.' }];
  assert.deepEqual(planDns('pepe.fun', done), { deletes: [], creates: [] }, 'running it again changes nothing');
  assert.equal(relName('www.pepe.fun', 'pepe.fun'), 'www');
});

test('vercel: domain add request for the project and team; already-added counts as done', () => {
  const r = addDomainRequest({ token: 'tok', teamId: 'team_1', project: 'useregistry' }, 'pepe.fun');
  assert.equal(r.url, 'https://api.vercel.com/v10/projects/useregistry/domains?teamId=team_1');
  assert.equal(r.init.headers.Authorization, 'Bearer tok');
  assert.deepEqual(JSON.parse(r.init.body), { name: 'pepe.fun' });
  const w = addDomainRequest({ token: 'tok', teamId: null, project: 'useregistry' }, 'www.pepe.fun', 'pepe.fun');
  assert.equal(w.url, 'https://api.vercel.com/v10/projects/useregistry/domains');
  assert.deepEqual(JSON.parse(w.init.body), { name: 'www.pepe.fun', redirect: 'pepe.fun', redirectStatusCode: 308 });
  assert.ok(addedOk(200, {}));
  assert.ok(addedOk(409, { error: { code: 'domain_already_in_use_by_this_project' } }));
  assert.ok(!addedOk(409, { error: { code: 'domain_taken' } }));
  assert.ok(!addedOk(403, {}));
});

test('routing: sold-domain hosts go to the coin page, our own hosts never do', () => {
  assert.equal(hostToDomain('Pepe.FUN'), 'pepe.fun');
  assert.equal(hostToDomain('www.pepe.fun:443'), 'pepe.fun');
  for (const own of ['useregistry.fun', 'www.useregistry.fun', 'registry.fun', 'useregistry-git-main.vercel.app', 'localhost', '']) assert.equal(hostToDomain(own), null, own);
  assert.equal(hostToDomain('a.b.pepe.fun'), null);
});

function ownerKeys() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const raw = publicKey.export({ format: 'der', type: 'spki' }).subarray(12);
  return { owner: b58encode(raw), sign: (msg) => b58encode(edSign(null, Buffer.from(msg, 'utf8'), privateKey)) };
}

test('edits: only the paying wallet, only fresh, only clean https links', () => {
  const k = ownerKeys();
  const now = 1_800_000_000_000;
  const record = siteRecord({ domain: 'pepe.fun', coin: { ca: addr('ca'), name: 'Pepe', ticker: 'PEPE' }, order: { id: '1', payer: k.owner }, now });
  const fields = { headline: 'Hello', description: 'Line one\nLine two', links: { x: 'https://x.com/pepe', telegram: null, website: null } };
  const body = (over = {}) => {
    const b = { domain: 'pepe.fun', nonce: 'ab'.repeat(12), time: now, fields, ...over };
    b.signature = (over.signer || k).sign(editMessage({ domain: 'pepe.fun', nonce: b.nonce, time: b.time, hash: contentHash(b.fields) }));
    return b;
  };
  const ok = checkEdit(record, body(), now + 1000);
  assert.equal(ok.ok, true);
  assert.equal(ok.fields.description, 'Line one\nLine two');
  assert.equal(checkEdit(record, body({ signer: ownerKeys() }), now).status, 401);
  assert.equal(checkEdit(record, body(), now + 6 * 60_000).status, 400, 'too old');
  const tampered = body();
  tampered.fields = { ...fields, headline: 'Changed' };
  assert.equal(checkEdit(record, tampered, now).status, 401);
  assert.equal(checkEdit(record, body({ fields: { ...fields, links: { x: 'javascript:alert(1)' } } }), now).status, 400);
  assert.equal(checkEdit(null, body(), now).status, 404);
});

test('coin page: real data, escaped, https links only', () => {
  const html = renderSite({ domain: 'pepe.fun', ca: addr('ca'), name: '<script>x</script>', ticker: 'PEPE', image: 'https://i.test/a.png', headline: '', description: 'a "quote"', links: { x: 'https://x.com/p', telegram: null, website: null }, owner: addr('o') });
  assert.ok(!html.includes('<script>x</script>'));
  assert.ok(html.includes('&lt;script&gt;x&lt;/script&gt;'));
  assert.ok(html.includes(`https://pump.fun/coin/${addr('ca')}`));
  assert.ok(html.includes('https://x.com/p'));
  assert.ok(!/telegram/i.test(html.split('<form')[0].split('class="links"')[1].split('</div>')[0]));
});
