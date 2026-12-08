// Did the buyer pay? Reads one getTransaction (jsonParsed) answer and checks: it succeeded, the
// payer signed it, at least `lamports` moved from the payer to the treasury (top-level or inner
// System transfers), and the memo names this domain and quote. Pure.

import { MEMO_PROGRAM, SYSTEM_PROGRAM } from './constants.js';

const keyOf = (k) => (typeof k === 'string' ? k : k && k.pubkey);

function allInstructions(tx) {
  const top = (tx.transaction.message.instructions || []);
  const inner = ((tx.meta && tx.meta.innerInstructions) || []).flatMap((g) => g.instructions || []);
  return [...top, ...inner];
}

export function memosOf(tx) {
  const out = [];
  for (const ix of allInstructions(tx)) {
    if (ix.programId !== MEMO_PROGRAM && ix.program !== 'spl-memo') continue;
    if (typeof ix.parsed === 'string') out.push(ix.parsed);
  }
  // the log line is the fallback: `Program log: Memo (len N): "text"`
  for (const line of (tx.meta && tx.meta.logMessages) || []) {
    const m = /^Program log: Memo \(len \d+\): "(.*)"$/.exec(line);
    if (m) out.push(m[1].replace(/\\"/g, '"'));
  }
  return out;
}

/** Lamports moved from `from` to `to` by System transfers in this transaction (BigInt). */
export function transferred(tx, from, to) {
  let sum = 0n;
  for (const ix of allInstructions(tx)) {
    if (ix.programId !== SYSTEM_PROGRAM && ix.program !== 'system') continue;
    const p = ix.parsed;
    if (!p || (p.type !== 'transfer' && p.type !== 'transferWithSeed') || !p.info) continue;
    if (p.info.source === from && p.info.destination === to) sum += BigInt(p.info.lamports);
  }
  return sum;
}

/**
 * -> { ok, reason?, received } where `received` (BigInt) is what reached the treasury from the
 * payer, so a short or mislabelled payment can still be refunded.
 */
export function verifyPayment(tx, { payer, treasury, lamports, memo }) {
  if (!tx || !tx.transaction || !tx.transaction.message || !tx.meta) return { ok: false, reason: 'not_found', received: 0n };
  if (tx.meta.err) return { ok: false, reason: 'failed_on_chain', received: 0n };
  const keys = tx.transaction.message.accountKeys || [];
  const signer = keys.find((k) => keyOf(k) === payer);
  if (!signer || (typeof signer === 'object' && signer.signer === false)) return { ok: false, reason: 'payer_did_not_sign', received: 0n };
  const received = transferred(tx, payer, treasury);
  if (received === 0n) return { ok: false, reason: 'no_payment_to_treasury', received };
  if (!memosOf(tx).includes(memo)) return { ok: false, reason: 'memo_mismatch', received };
  if (received < BigInt(lamports)) return { ok: false, reason: 'underpaid', received };
  return { ok: true, received };
}
