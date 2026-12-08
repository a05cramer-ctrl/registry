// The buyer's one transaction, built in the browser (and in the tests, byte for byte):
//   [compute budget] [Jupiter setup + ExactOut swap + cleanup, when paying with a bag]
//   SystemProgram.transfer(lamports -> treasury)  +  memo "registry:<domain>:<quoteId>"
// Before Phantom is asked to sign, every program the transaction calls is checked against
// PAY_PROGRAMS; anything else and nothing is signed.

import { Buffer } from 'buffer';
import { ComputeBudgetProgram, PublicKey, SystemProgram, TransactionInstruction, TransactionMessage, VersionedTransaction } from '@solana/web3.js';
import { COMPUTE_BUDGET_PROGRAM, MEMO_PROGRAM, PAY_PROGRAMS, PRIORITY_MICROLAMPORTS } from './constants.js';

const PAY_SET = new Set(PAY_PROGRAMS);
const EXTRA_UNITS = 40_000; // the transfer + memo on top of what Jupiter measured for the swap

/** One instruction as Jupiter's swap-instructions returns it -> TransactionInstruction. */
export function fromJupiter(j) {
  if (!j || typeof j.programId !== 'string' || !Array.isArray(j.accounts) || typeof j.data !== 'string') throw new Error('bad instruction from Jupiter');
  return new TransactionInstruction({
    programId: new PublicKey(j.programId),
    keys: j.accounts.map((a) => ({ pubkey: new PublicKey(a.pubkey), isSigner: !!a.isSigner, isWritable: !!a.isWritable })),
    data: Buffer.from(j.data, 'base64'),
  });
}

/** Jupiter's compute-unit limit (instruction 2, u32 LE), or null. */
export function unitLimitOf(ix) {
  if (ix.programId.toBase58() !== COMPUTE_BUDGET_PROGRAM || ix.data.length < 5 || ix.data[0] !== 2) return null;
  return ix.data.readUInt32LE(1);
}

export function buildPayTx({ payer, treasury, lamports, memo, blockhash, swap = null, alts = [] }) {
  const payerKey = new PublicKey(payer);
  const ixs = [];
  if (swap) {
    let units = 200_000;
    for (const j of swap.computeBudgetInstructions || []) {
      const ix = fromJupiter(j);
      const u = unitLimitOf(ix);
      if (u !== null) units = u;
      else ixs.push(ix); // the priority fee Jupiter picked
    }
    ixs.unshift(ComputeBudgetProgram.setComputeUnitLimit({ units: Math.min(1_400_000, units + EXTRA_UNITS) }));
    for (const j of swap.setupInstructions || []) ixs.push(fromJupiter(j));
    ixs.push(fromJupiter(swap.swapInstruction));
    if (swap.cleanupInstruction) ixs.push(fromJupiter(swap.cleanupInstruction)); // unwraps the SOL into the wallet
    for (const j of swap.otherInstructions || []) ixs.push(fromJupiter(j));
  } else {
    ixs.push(ComputeBudgetProgram.setComputeUnitLimit({ units: EXTRA_UNITS }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: PRIORITY_MICROLAMPORTS }));
  }
  ixs.push(SystemProgram.transfer({ fromPubkey: payerKey, toPubkey: new PublicKey(treasury), lamports: BigInt(lamports) }));
  ixs.push(new TransactionInstruction({ programId: new PublicKey(MEMO_PROGRAM), keys: [{ pubkey: payerKey, isSigner: true, isWritable: false }], data: Buffer.from(memo, 'utf8') }));
  const message = new TransactionMessage({ payerKey, recentBlockhash: blockhash, instructions: ixs }).compileToV0Message(alts);
  const tx = new VersionedTransaction(message);
  checkPayTx(tx, { payer, treasury, lamports, memo });
  return tx;
}

/** Throws unless: one signer (the payer), only allowlisted programs, the exact transfer and memo. */
export function checkPayTx(tx, { payer, treasury, lamports, memo }) {
  const m = tx.message;
  const keys = m.staticAccountKeys.map((k) => k.toBase58());
  if (m.header.numRequiredSignatures !== 1 || keys[0] !== payer) throw new Error('the payment must be signed by your wallet only');
  let transfer = 0;
  let memoOk = false;
  for (const ix of m.compiledInstructions) {
    if (ix.programIdIndex >= keys.length) throw new Error('a program is hidden in a lookup table');
    const program = keys[ix.programIdIndex];
    if (!PAY_SET.has(program)) throw new Error(`unexpected program in the payment: ${program}`);
    const data = Buffer.from(ix.data);
    if (program === '11111111111111111111111111111111' && data.length === 12 && data.readUInt32LE(0) === 2) {
      const from = keys[ix.accountKeyIndexes[0]];
      const to = keys[ix.accountKeyIndexes[1]];
      if (from === payer && to === treasury) {
        if (data.readBigUInt64LE(4) !== BigInt(lamports)) throw new Error('the transfer is not the quoted amount');
        transfer++;
      }
    }
    if (program === MEMO_PROGRAM && data.toString('utf8') === memo) memoOk = true;
  }
  if (transfer !== 1 || !memoOk) throw new Error('the payment does not match the quote');
  return true;
}
