// REGISTRY in the browser: search, quote, one Phantom transaction (SOL, or any bag through a
// Jupiter ExactOut swap into the same transaction), then the order is followed to live. Nothing
// here holds a key; the server proxies the Solana RPC and signs the quotes.

import { Buffer } from 'buffer';
import { AddressLookupTableAccount, PublicKey } from '@solana/web3.js';
import { buildPayTx } from '../paytx.js';
import { SOL_MINT, TOKEN_2022_PROGRAM, TOKEN_PROGRAM } from '../constants.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getJson(url, init) {
  let res;
  try {
    res = await fetch(url, init);
  } catch {
    throw new Error('The network is not answering. Check your connection and try again.');
  }
  let j = null;
  try {
    j = await res.json();
  } catch {
    /* not json */
  }
  if (!res.ok || (j && j.ok === false)) {
    const e = new Error((j && (j.message || j.error)) || `The server answered ${res.status}.`);
    e.status = res.status;
    e.code = j && j.error;
    throw e;
  }
  return j;
}
const post = (url, body) => getJson(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

export const api = {
  prices: () => getJson('/api/search'),
  search: (q) => getJson(`/api/search?q=${encodeURIComponent(q)}`),
  quote: (body) => post('/api/quote', body),
  swap: (body) => post('/api/swap', body),
  order: (body) => post('/api/order', body),
  orderStatus: (id) => getJson(`/api/order?id=${encodeURIComponent(id)}`),
  stats: () => getJson('/api/stats'),
};

let rpcId = 0;
export async function rpc(method, params = []) {
  const j = await getJson('/api/rpc', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params }) });
  if (j.error) throw new Error(j.error.message || 'RPC error');
  return j.result;
}

export function provider() {
  const p = (window.phantom && window.phantom.solana) || window.solana;
  return p && p.isPhantom ? p : null;
}

export async function connect({ silent = false } = {}) {
  const p = provider();
  if (!p) throw new Error('NO_PHANTOM');
  const r = await p.connect(silent ? { onlyIfTrusted: true } : undefined);
  return ((r && r.publicKey) || p.publicKey).toBase58();
}

export async function solBalance(owner) {
  const r = await rpc('getBalance', [owner, { commitment: 'confirmed' }]);
  return BigInt((r && r.value) || 0);
}

/** The wallet's tokens with a balance: [{ mint, amount (raw string), ui, decimals, symbol, icon }]. */
export async function bags(owner) {
  const out = [];
  for (const programId of [TOKEN_PROGRAM, TOKEN_2022_PROGRAM]) {
    const r = await rpc('getTokenAccountsByOwner', [owner, { programId }, { encoding: 'jsonParsed', commitment: 'confirmed' }]).catch(() => null);
    for (const v of (r && r.value) || []) {
      const info = v.account && v.account.data && v.account.data.parsed && v.account.data.parsed.info;
      if (!info || !info.tokenAmount || info.tokenAmount.amount === '0' || info.mint === SOL_MINT) continue;
      out.push({ mint: info.mint, amount: info.tokenAmount.amount, ui: Number(info.tokenAmount.uiAmountString || info.tokenAmount.uiAmount || 0), decimals: info.tokenAmount.decimals, symbol: null, icon: null, usd: null });
    }
  }
  if (out.length) {
    try {
      const ids = out.slice(0, 100).map((b) => b.mint).join(',');
      const meta = await (await fetch(`https://lite-api.jup.ag/tokens/v2/search?query=${ids}`)).json();
      const by = new Map((Array.isArray(meta) ? meta : []).map((t) => [t.id, t]));
      for (const b of out) {
        const t = by.get(b.mint);
        if (t) {
          b.symbol = t.symbol || null;
          b.icon = t.icon || null;
          b.usd = t.usdPrice ? b.ui * Number(t.usdPrice) : null;
        }
      }
    } catch {
      /* names are a nicety */
    }
  }
  return out.sort((a, b) => (b.usd || 0) - (a.usd || 0));
}

async function lookupTables(addresses) {
  if (!addresses || !addresses.length) return [];
  const r = await rpc('getMultipleAccounts', [addresses, { encoding: 'base64', commitment: 'confirmed' }]);
  return (r.value || []).map((acc, i) => {
    if (!acc) throw new Error('A Jupiter lookup table is missing. Try again.');
    return new AddressLookupTableAccount({ key: new PublicKey(addresses[i]), state: AddressLookupTableAccount.deserialize(Buffer.from(acc.data[0], 'base64')) });
  });
}

/**
 * One Phantom signature. q: the /api/quote answer. inputMint: null = pay with SOL.
 * -> the signature (string).
 */
export async function pay(q, owner, inputMint = null, onStage = () => {}) {
  let swap = null;
  if (inputMint) {
    onStage('route');
    const s = await api.swap({ token: q.token, inputMint });
    swap = s.swap;
  }
  const alts = swap ? await lookupTables(swap.addressLookupTableAddresses) : [];
  const bh = await rpc('getLatestBlockhash', [{ commitment: 'confirmed' }]);
  const tx = buildPayTx({ payer: owner, treasury: q.treasury, lamports: q.quote.lamports, memo: q.memo, blockhash: bh.value.blockhash, swap, alts });
  onStage('sign');
  const p = provider();
  let sig;
  if (p.signAndSendTransaction) {
    const r = await p.signAndSendTransaction(tx);
    sig = typeof r === 'string' ? r : r && r.signature;
  } else {
    const signed = await p.signTransaction(tx);
    sig = await rpc('sendTransaction', [Buffer.from(signed.serialize()).toString('base64'), { encoding: 'base64', maxRetries: 5 }]);
  }
  if (!sig) throw new Error('Phantom did not return a signature.');
  return sig;
}

/** POSTs the order, then polls until it is live / refunded / rejected. onUpdate(order). */
export async function follow(token, sig, onUpdate, { ms = 6 * 60_000 } = {}) {
  let o = null;
  try {
    o = (await api.order({ token, signature: sig })).order;
  } catch (err) {
    if (err.status && err.status < 500) throw err;
  }
  if (o) onUpdate(o);
  const id = o ? o.id : JSON.parse(atob(token.split('.')[0].replace(/-/g, '+').replace(/_/g, '/'))).id;
  const end = Date.now() + ms;
  while (Date.now() < end && (!o || !['live', 'rejected', 'refunded', 'refund_due'].includes(o.state))) {
    await sleep(3000);
    const r = await api.orderStatus(id).catch(() => null);
    if (r && r.order) {
      o = r.order;
      onUpdate(o);
    }
  }
  return o;
}

export const fmt = {
  sol(lamports) {
    const n = Number(BigInt(lamports)) / 1e9;
    return n.toLocaleString('en-US', { maximumFractionDigits: n < 0.01 ? 5 : n < 1 ? 4 : 3 });
  },
  usd(cents) {
    return `$${(Number(cents) / 100).toFixed(2)}`;
  },
  num(n) {
    n = Number(n);
    if (!Number.isFinite(n)) return '–';
    if (n >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
    if (n >= 1e6) return `${(n / 1e6).toFixed(2)}M`;
    if (n >= 1e4) return `${(n / 1e3).toFixed(1)}k`;
    return n.toLocaleString('en-US', { maximumFractionDigits: 2 });
  },
};
