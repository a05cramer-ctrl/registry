// Test doubles. No network anywhere: every outside service is an object or a fetch function here.

import { createHash, randomBytes } from 'node:crypto';
import bs58 from 'bs58';
import { Keypair } from '@solana/web3.js';
import { MEMO_PROGRAM, SYSTEM_PROGRAM } from '../src/constants.js';
import { makeMemoryStore } from '../src/store.js';

export const SEED = 'ab'.repeat(32); // obviously fake
export const SECRET = 'cron-secret-for-tests';
export const QSECRET = 'quote-secret-for-tests-only';

export const addr = (label) => Keypair.fromSeed(createHash('sha256').update(`a:${label}`).digest()).publicKey.toBase58();
export const sigOf = () => bs58.encode(randomBytes(64));

export function fakeClock(start = 1_800_000_000_000) {
  let t = start;
  return { start, now: () => t, sleep: async (ms) => { t += ms; }, tick: (ms) => { t += ms; } };
}

export function fakeRes() {
  const res = { statusCode: 200, headers: {}, body: '' };
  res.setHeader = (k, v) => { res.headers[k.toLowerCase()] = v; };
  res.end = (b) => {
    res.body = b === undefined ? '' : String(b);
    try { res.json = JSON.parse(res.body); } catch { res.json = null; }
  };
  return res;
}

export async function call(handler, req) {
  const res = fakeRes();
  await handler({ headers: {}, url: '/', method: 'GET', ...req }, res);
  return res;
}

/** A getTransaction(jsonParsed) answer for a payment. */
export function payTx({ payer, treasury, lamports, memo, err = null, inner = false, signer = true }) {
  const transfer = { programId: SYSTEM_PROGRAM, program: 'system', parsed: { type: 'transfer', info: { source: payer, destination: treasury, lamports: Number(lamports) } } };
  const memoIx = { programId: MEMO_PROGRAM, program: 'spl-memo', parsed: memo };
  return {
    meta: { err, innerInstructions: inner ? [{ index: 0, instructions: [transfer] }] : [], logMessages: [] },
    transaction: {
      message: {
        accountKeys: [{ pubkey: payer, signer }, { pubkey: treasury, signer: false }],
        instructions: inner ? [{ programId: 'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUJoi5QNyVTaV4', accounts: [], data: '' }, memoIx] : [transfer, memoIx],
      },
    },
  };
}

/** Chain double for orders, refunds and the crank. */
export class FakeChain {
  constructor() {
    this.txs = new Map();
    this.sol = new Map();
    this.sent = [];
    this.status = new Map(); // sig -> { confirmed, err } | null
    this.height = 1000;
    this.tokens = [];
    this.mints = new Map();
  }
  async transaction(sig) { return this.txs.get(sig) || null; }
  async getBalance(a) { return this.sol.get(a) || 0n; }
  async latestBlockhash() { return { blockhash: bs58.encode(randomBytes(32)), lastValidBlockHeight: this.height + 150 }; }
  async blockHeight() { return this.height; }
  async sendRaw(raw) { this.sent.push(raw); return 'x'; }
  async sigStatuses(sigs) { return sigs.map((s) => (this.status.has(s) ? this.status.get(s) : null)); }
  async tokenAccounts() { return this.tokens; }
  async mintInfo(m) { return this.mints.get(m) || null; }
}

/** Porkbun double: availability table, registration outcomes, a DNS zone per domain. */
export class FakePorkbun {
  constructor() {
    this.created = [];
    this.createError = null; // { code } to throw
    this.zones = new Map();
    this.deleted = [];
    this.added = [];
  }
  async create(domain, cost, key) {
    if (this.createError) {
      const e = new Error(this.createError.code);
      e.code = this.createError.code;
      throw e;
    }
    this.created.push({ domain, cost, key });
    this.zones.set(domain, [
      { id: '1', name: domain, type: 'ALIAS', content: 'pixie.porkbun.com', ttl: '600' },
      { id: '2', name: `*.${domain}`, type: 'CNAME', content: 'pixie.porkbun.com', ttl: '600' },
      { id: '3', name: domain, type: 'NS', content: 'curitiba.ns.porkbun.com', ttl: '86400' },
    ]);
    return { domain, cost_cents: cost, order_id: 1 };
  }
  async dnsRecords(d) { return this.zones.get(d) || []; }
  async dnsDelete(d, id) { this.deleted.push(id); this.zones.set(d, this.zones.get(d).filter((r) => r.id !== id)); return true; }
  async dnsCreate(d, r) { this.added.push(r); this.zones.get(d).push({ id: String(100 + this.added.length), ...r, name: r.name ? `${r.name}.${d}` : d }); return 1; }
}

export class FakeVercel {
  constructor() { this.domains = []; this.fail = false; }
  async addDomain(d) { if (this.fail) throw new Error('vercel down'); this.domains.push(d); return true; }
}

export function orderDeps(over = {}) {
  const clock = over.clock || fakeClock();
  return {
    store: makeMemoryStore({ clock }),
    chain: new FakeChain(),
    porkbun: new FakePorkbun(),
    vercel: new FakeVercel(),
    clock,
    treasury: addr('treasury'),
    coin: async (ca) => ({ ca, name: 'Test Coin', ticker: 'TEST', image: 'https://example.test/i.png', description: 'test description', links: { x: null, telegram: null, website: null } }),
    secrets: [],
    ...over,
  };
}
