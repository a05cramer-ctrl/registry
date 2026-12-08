// Porkbun API v3: availability (bulk checkDomain), the public price table, registration and DNS.
// `fetchImpl` is injected. Parsing is split out and pure, so the tests cover every answer shape.

import { safeFetch } from './hosts.js';
import { CHECK_BATCH, MAX_DOMAIN_USD, PORKBUN_BASE } from './constants.js';
import { validDomain } from './names.js';

const yes = (v) => v === true || v === 'yes' || v === 'true' || v === 1 || v === '1';

/** "9.68" | 9.68 -> 968 (integer cents), null when it is not a price. */
export function cents(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(String(v).replace(/[$,\s]/g, ''));
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n * 100);
}

/**
 * One single-check `response` object -> what we offer.
 *   { domain, status: 'available' | 'taken' | 'premium' | 'too_expensive' | 'unknown', cost_cents, renew_cents }
 */
export function parseOne(domain, r, maxUsd = MAX_DOMAIN_USD) {
  if (!r || typeof r !== 'object') return { domain, status: 'unknown', cost_cents: null, renew_cents: null };
  const cost = cents(r.price);
  const renew = cents(r.additional && r.additional.renewal && r.additional.renewal.price) ?? cents(r.regularPrice);
  const base = { domain, cost_cents: cost, renew_cents: renew };
  if (!yes(r.avail)) return { ...base, status: 'taken' };
  if (yes(r.premium) || (r.type && String(r.type).toLowerCase() !== 'registration')) return { ...base, status: 'premium' };
  if (cost === null || cost <= 0) return { ...base, status: 'unknown' };
  if (cost > maxUsd * 100) return { ...base, status: 'too_expensive' };
  return { ...base, status: 'available' };
}

/**
 * A bulk checkDomain answer -> Map(domain -> parsed). `unresolved` names come back as 'unknown'
 * (retry them: they are NOT unavailable); `invalid` names as 'invalid'.
 */
export function parseBulk(json, asked, maxUsd = MAX_DOMAIN_USD) {
  const out = new Map();
  if (!json || json.status !== 'SUCCESS') {
    for (const d of asked) out.set(d, { domain: d, status: 'unknown', cost_cents: null, renew_cents: null });
    return { results: out, rateLimited: !!(json && /RATE_LIMIT/i.test(String(json.code || json.message || ''))) };
  }
  const domains = json.domains && typeof json.domains === 'object' ? json.domains : {};
  const lower = new Map(Object.entries(domains).map(([k, v]) => [k.toLowerCase(), v]));
  const unresolved = new Set((json.unresolved || []).map((d) => String(d).toLowerCase()));
  const invalid = new Set((json.invalid || []).map((x) => String(typeof x === 'string' ? x : x && (x.domain || x.name)).toLowerCase()));
  for (const d of asked) {
    if (invalid.has(d)) out.set(d, { domain: d, status: 'invalid', cost_cents: null, renew_cents: null });
    else if (unresolved.has(d) || !lower.has(d)) out.set(d, { domain: d, status: 'unknown', cost_cents: null, renew_cents: null });
    else {
      const v = lower.get(d);
      out.set(d, parseOne(d, v && v.response ? v.response : v, maxUsd));
    }
  }
  return { results: out, rateLimited: false };
}

/** The public pricing table -> { tld: { registration_cents, renewal_cents } } for the TLDs we sell. */
export function parsePricing(json, tlds) {
  const out = {};
  const p = json && json.pricing;
  if (!p || typeof p !== 'object') return out;
  for (const t of tlds) {
    const row = p[t];
    if (!row) continue;
    const reg = cents(row.registration);
    if (reg === null) continue;
    out[t] = { registration_cents: reg, renewal_cents: cents(row.renewal) };
  }
  return out;
}

export class PorkbunError extends Error {
  constructor(code, message, status, extra = {}) {
    super(message || code);
    this.code = code;
    this.status = status;
    Object.assign(this, extra);
  }
}

export function makePorkbun({ key = null, secret = null, fetchImpl = safeFetch, base = PORKBUN_BASE } = {}) {
  async function call(path, { body = {}, auth = true, headers = {}, timeoutMs = 20_000 } = {}) {
    const h = { 'Content-Type': 'application/json', Accept: 'application/json', ...headers };
    if (auth) {
      if (!key || !secret) throw new PorkbunError('NOT_CONFIGURED', 'Porkbun keys are not set', 0);
      h['X-API-Key'] = key;
      h['X-Secret-API-Key'] = secret;
    }
    let res;
    try {
      res = await fetchImpl(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
    } catch (err) {
      throw new PorkbunError('NETWORK', err && err.name === 'TimeoutError' ? 'porkbun timeout' : 'porkbun unreachable', 0);
    }
    let json = null;
    try {
      json = await res.json();
    } catch {
      /* not json */
    }
    return { status: res.status, json };
  }
  const fail = (r) => {
    const j = r.json || {};
    const code = String(j.code || (r.status === 429 ? 'RATE_LIMIT_EXCEEDED' : 'ERROR'));
    return new PorkbunError(code, String(j.message || code).slice(0, 200), r.status, { cost: j.cost, balance: j.balance, shortfall: j.shortfall });
  };

  return {
    /** Map(domain -> parsed) for up to 25 names per call (batched). */
    async check(domains, maxUsd = MAX_DOMAIN_USD) {
      const out = new Map();
      const list = [...new Set(domains)].filter(validDomain);
      for (let i = 0; i < list.length; i += CHECK_BATCH) {
        const part = list.slice(i, i + CHECK_BATCH);
        const r = await call('/domain/checkDomain', { body: { domains: part } });
        const { results, rateLimited } = parseBulk(r.json, part, maxUsd);
        if (rateLimited || r.status === 429) throw new PorkbunError('RATE_LIMIT_EXCEEDED', 'porkbun rate limit', 429);
        for (const [d, v] of results) out.set(d, v);
      }
      return out;
    },
    /** Public (unauthenticated) price table for `tlds`. */
    async pricing(tlds) {
      const r = await call('/pricing/get', { body: { tlds }, auth: false });
      if (!r.json || r.json.status !== 'SUCCESS') throw fail(r);
      return parsePricing(r.json, tlds);
    },
    /** Registers `domain` paying exactly `costCents` from the account credit. */
    async create(domain, costCents, idempotencyKey) {
      const r = await call(`/domain/create/${encodeURIComponent(domain)}`, {
        body: { cost: Number(costCents), agreeToTerms: 'yes', whoisPrivacy: 'yes' },
        headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {},
        timeoutMs: 40_000,
      });
      if (!r.json || r.json.status !== 'SUCCESS') throw fail(r);
      return { domain: r.json.domain || domain, cost_cents: r.json.cost ?? costCents, order_id: r.json.orderId ?? null };
    },
    async dnsRecords(domain) {
      const r = await call(`/dns/retrieve/${encodeURIComponent(domain)}`);
      if (!r.json || r.json.status !== 'SUCCESS') throw fail(r);
      return Array.isArray(r.json.records) ? r.json.records : [];
    },
    async dnsDelete(domain, id) {
      const r = await call(`/dns/delete/${encodeURIComponent(domain)}/${encodeURIComponent(String(id))}`);
      if (!r.json || r.json.status !== 'SUCCESS') throw fail(r);
      return true;
    },
    async dnsCreate(domain, record) {
      const r = await call(`/dns/create/${encodeURIComponent(domain)}`, { body: record });
      if (r.json && r.json.status === 'SUCCESS') return r.json.id ?? true;
      const e = fail(r);
      if (e.code === 'DUPLICATE_RECORD') return (r.json && r.json.existingId) || true; // already there: fine
      throw e;
    },
  };
}
