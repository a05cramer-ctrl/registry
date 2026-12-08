// One order = one paid domain. A small state machine kept in Redis, advanced by /api/order (POST
// right after Phantom sends, GET while the page polls). Each step is safe to run again: Porkbun
// gets the same Idempotency-Key, DNS is planned from what is there, Vercel "already added" is ok.
//
//   confirming -> registering -> dns -> live
//        |             |
//        v             v
//     rejected     refund_due -> refunding -> refunded
//   (no valid payment)          (cron sends the SOL back)

import { ORDER_LOCK_S, ORDER_TTL_S, PAY_WAIT_MS, RECENT_MAX } from './constants.js';
import { planDns } from './dns.js';
import { verifyPayment } from './payment.js';
import { idempotencyKey, memoFor } from './quote.js';
import { siteRecord } from './sites.js';
import { brief } from './util.js';

export const TRANSITIONS = {
  confirming: ['registering', 'rejected', 'refund_due'],
  registering: ['dns', 'refund_due'],
  dns: ['live'],
  refund_due: ['refunding'],
  refunding: ['refunded', 'refund_due'],
  live: [],
  rejected: [],
  refunded: [],
};
export const TERMINAL = new Set(['live', 'rejected', 'refunded']);
// Porkbun answers that mean "this will not register": the buyer gets the SOL back
export const REFUND_CODES = new Set(['INSUFFICIENT_FUNDS', 'DOMAIN_NOT_AVAILABLE', 'ORDER_TOO_LARGE', 'COST_MISMATCH', 'MONTHLY_SPEND_LIMIT_EXCEEDED', 'VERIFICATION_REQUIRED', 'ORDER_FAILED', 'INVALID_DOMAIN', 'TERMS_NOT_AGREED']);
const MESSAGES = {
  INSUFFICIENT_FUNDS: 'The registrar could not take this order right now.',
  DOMAIN_NOT_AVAILABLE: 'Someone registered this domain a moment before you.',
  ORDER_TOO_LARGE: 'This domain is above what we can register automatically.',
  COST_MISMATCH: 'The registrar changed the price of this domain.',
};

export const K = {
  order: (id) => `order:${id}`,
  sig: (sig) => `sig:${sig}`,
  lock: (id) => `lock:order:${id}`,
  site: (d) => `site:${d}`,
  open: 'orders:open',
  refunds: 'refunds',
  recent: 'recent',
  sold: 'stats:sold',
  lamportsIn: 'stats:lamports_in',
  marginOwed: 'stats:margin_owed',
  burnedRaw: 'stats:burned_raw',
  spent: 'stats:spent_lamports',
  refunded: 'stats:refunded_lamports',
};

export function transition(order, to, now, extra = {}) {
  const allowed = TRANSITIONS[order.state] || [];
  if (!allowed.includes(to)) throw new Error(`order ${order.id}: ${order.state} -> ${to} is not allowed`);
  const next = { ...order, ...extra, state: to, updated: now, history: [...(order.history || []), { state: to, at: now }] };
  return next;
}

/** A new order from a verified quote and the payment signature. */
export function newOrder(q, sig, now) {
  return {
    id: q.id,
    domain: q.domain,
    cost_cents: q.cost_cents,
    usd_cents: q.usd_cents,
    lamports: q.lamports,
    margin_lamports: q.margin_lamports,
    payer: q.payer,
    ca: q.ca || null,
    memo: memoFor(q),
    quote_expires: q.expires,
    sig,
    state: 'confirming',
    created: now,
    updated: now,
    received: null,
    refund: null,
    error: null,
    message: null,
    history: [{ state: 'confirming', at: now }],
  };
}

/** What the browser sees. */
export function publicView(o) {
  return {
    id: o.id,
    domain: o.domain,
    state: o.state,
    sig: o.sig,
    lamports: o.lamports,
    usd_cents: o.usd_cents,
    message: o.message || null,
    refund_sig: o.refund && o.refund.sig ? o.refund.sig : null,
    url: o.state === 'live' ? `https://${o.domain}` : null,
    created: o.created,
    updated: o.updated,
  };
}

const save = (store, o) => store.set(K.order(o.id), o, { ex: ORDER_TTL_S });

async function toRefund(store, o, now, lamports, message, error) {
  const next = transition(o, 'refund_due', now, { refund: { lamports: String(lamports) }, message, error });
  await save(store, next);
  await store.sadd(K.refunds, o.id);
  await store.sadd(K.open, o.id);
  return next;
}

/**
 * Moves an order forward as far as it goes within `budgetMs`. deps: { store, chain, porkbun,
 * vercel, treasury (base58), clock, coin(ca) -> coin|null, secrets }. Returns the order.
 */
export async function advance(deps, id, { budgetMs = 45_000 } = {}) {
  const { store, clock } = deps;
  const started = clock.now();
  if (!(await store.claim(K.lock(id), String(started), ORDER_LOCK_S))) return store.getJson(K.order(id));
  try {
    let o = await store.getJson(K.order(id));
    while (o && !TERMINAL.has(o.state) && o.state !== 'refund_due' && o.state !== 'refunding') {
      const before = o.state;
      o = await step(deps, o, started + budgetMs);
      if (!o || o.state === before) break; // waiting on the outside world: the next poll tries again
    }
    return o;
  } finally {
    await store.del(K.lock(id));
  }
}

async function step(deps, o, deadline) {
  const { store, chain, porkbun, vercel, clock } = deps;
  const now = () => clock.now();
  const secrets = deps.secrets || [];

  if (o.state === 'confirming') {
    let tx = null;
    do {
      try {
        tx = await chain.transaction(o.sig);
      } catch {
        tx = null;
      }
      if (tx) break;
      if (now() + 2000 > Math.min(deadline, now() + PAY_WAIT_MS)) break;
      await clock.sleep(2000);
    } while (now() < deadline);
    if (!tx) {
      // never landed: after the quote is long gone, give up (no SOL moved, nothing to refund)
      if (now() > o.quote_expires + 5 * 60_000) {
        const next = transition(o, 'rejected', now(), { message: 'The payment never reached the chain. Nothing was charged.', error: 'not_found' });
        await save(store, next);
        return next;
      }
      return o;
    }
    const v = verifyPayment(tx, { payer: o.payer, treasury: deps.treasury, lamports: o.lamports, memo: o.memo });
    if (!v.ok) {
      if (v.received > 0n) return toRefund(store, o, now(), v.received, 'The payment did not match the quote. Refund queued.', v.reason);
      const next = transition(o, 'rejected', now(), { message: 'This transaction is not a payment for this domain.', error: v.reason });
      await save(store, next);
      return next;
    }
    await store.incrBy(K.lamportsIn, v.received);
    await store.sadd(K.open, o.id);
    const next = transition(o, 'registering', now(), { received: v.received.toString() });
    await save(store, next);
    return next;
  }

  if (o.state === 'registering') {
    try {
      await porkbun.create(o.domain, o.cost_cents, idempotencyKey(o.sig));
    } catch (err) {
      if (err && REFUND_CODES.has(err.code)) {
        return toRefund(store, o, now(), o.received || o.lamports, `${MESSAGES[err.code] || 'The registrar refused this order.'} Refund queued: your SOL goes back to your wallet.`, err.code);
      }
      const next = { ...o, error: brief(err, secrets), updated: now() };
      await save(store, next);
      return next; // network / 5xx: the same idempotent call is tried again
    }
    const next = transition(o, 'dns', now(), { error: null, registered_at: now() });
    await save(store, next);
    return next;
  }

  if (o.state === 'dns') {
    try {
      const plan = planDns(o.domain, await porkbun.dnsRecords(o.domain));
      for (const id of plan.deletes) await porkbun.dnsDelete(o.domain, id);
      for (const r of plan.creates) await porkbun.dnsCreate(o.domain, r);
      await vercel.addDomain(o.domain);
    } catch (err) {
      const next = { ...o, error: brief(err, secrets), updated: now() };
      await save(store, next);
      return next;
    }
    const coin = o.ca ? await Promise.resolve(deps.coin(o.ca)).catch(() => null) : null;
    const site = siteRecord({ domain: o.domain, coin, order: o, now: now() });
    await store.set(K.site(o.domain), site);
    await store.push(K.recent, { domain: o.domain, name: site.name, ticker: site.ticker, image: site.image, at: now() }, RECENT_MAX);
    await store.incrBy(K.sold, 1);
    await store.incrBy(K.marginOwed, BigInt(o.margin_lamports || 0));
    await store.srem(K.open, o.id);
    const next = transition(o, 'live', now(), { error: null, message: null });
    await save(store, next);
    return next;
  }
  return o;
}

/** Lamports the treasury must keep for paid orders that are not finished (and refunds owed). */
export async function pendingReserve(store) {
  let sum = 0n;
  for (const id of await store.smembers(K.open)) {
    const o = await store.getJson(K.order(id));
    if (!o || TERMINAL.has(o.state)) continue;
    sum += BigInt((o.refund && o.refund.lamports) || o.received || o.lamports || 0);
  }
  return sum;
}
