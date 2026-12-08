// Quotes: what the buyer pays for one domain, signed with QUOTE_SECRET (HMAC-SHA256) so neither
// the price, the domain nor the payer can be changed in the browser. Valid for 2 minutes.
//   token = base64url(JSON payload) + "." + base64url(hmac(payload))

import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { MEMO_PREFIX, QUOTE_TTL_MS, SERVICE_USD } from './constants.js';

const b64u = (buf) => Buffer.from(buf).toString('base64url');
const mac = (secret, body) => createHmac('sha256', secret).update(body).digest();

/** USD cents -> lamports at `solUsd`, rounded up (the buyer never pays less than the price). */
export function lamportsFor(usdCents, solUsd) {
  if (!(solUsd > 0) || !(usdCents > 0)) return null;
  // integer maths: lamports = ceil(cents * 1e9 / (solUsd * 100)), price kept to 6 decimals
  const micro = BigInt(Math.round(solUsd * 1e6)); // USD per SOL x 1e6
  const num = BigInt(usdCents) * 10n ** 9n * 10n ** 4n; // cents x 1e9 x (1e6 / 100)
  return (num + micro - 1n) / micro;
}

export const totalCents = (costCents) => Number(costCents) + SERVICE_USD * 100;
export const memoFor = (q) => `${MEMO_PREFIX}:${q.domain}:${q.id}`;

/** Builds and signs a quote. */
export function signQuote(secret, { domain, cost_cents, sol_usd, payer, ca = null, now }) {
  const usd = totalCents(cost_cents);
  const lamports = lamportsFor(usd, sol_usd);
  if (lamports === null) throw new Error('no SOL price');
  const margin = (lamports * BigInt(SERVICE_USD * 100)) / BigInt(usd);
  const payload = {
    v: 1,
    id: randomBytes(8).toString('hex'),
    domain,
    cost_cents: Number(cost_cents),
    usd_cents: usd,
    lamports: lamports.toString(),
    margin_lamports: margin.toString(),
    payer,
    ca: ca || null,
    expires: now + QUOTE_TTL_MS,
  };
  const body = b64u(JSON.stringify(payload));
  return { token: `${body}.${b64u(mac(secret, body))}`, quote: payload };
}

/** -> { ok: true, quote } | { ok: false, error: 'bad_quote' | 'tampered' | 'expired' }. `graceMs` after expiry is allowed. */
export function verifyQuote(secret, token, now, graceMs = 0) {
  if (!secret || typeof token !== 'string' || token.length > 2000) return { ok: false, error: 'bad_quote' };
  const [body, sig, extra] = token.split('.');
  if (!body || !sig || extra !== undefined) return { ok: false, error: 'bad_quote' };
  const want = mac(secret, body);
  const got = Buffer.from(sig, 'base64url');
  if (got.length !== want.length || !timingSafeEqual(got, want)) return { ok: false, error: 'tampered' };
  let q;
  try {
    q = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch {
    return { ok: false, error: 'bad_quote' };
  }
  if (!q || q.v !== 1 || typeof q.expires !== 'number') return { ok: false, error: 'bad_quote' };
  if (now > q.expires + graceMs) return { ok: false, error: 'expired', quote: q };
  return { ok: true, quote: q };
}

/** Porkbun's Idempotency-Key for an order: the payment signature hashed into a UUID shape. */
export function idempotencyKey(signature) {
  const h = createHash('sha256').update(`registry:${signature}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${((parseInt(h[16], 16) & 3) | 8).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}
