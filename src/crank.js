// Two scheduled jobs on the treasury, each one bounded and safe to run again.
//   runCrank   (hourly): the service margin of finished orders buys $REGISTRY via Jupiter, and every
//              $REGISTRY the treasury holds is burned. It only ever spends SOL above the reserve:
//              a fixed 0.02 SOL plus every paid order that is not finished and every refund owed.
//   runRefunds (every 10 min): orders the registrar refused get their SOL sent back.

import {
  FIXED_RESERVE_LAMPORTS,
  MARGIN_BURN_BPS,
  MIN_BUY_LAMPORTS,
  MIN_PAY_LAMPORTS,
  REFUNDS_PER_RUN,
  SOL_MINT,
  TX_WAIT_MS,
} from './constants.js';
import { secretsOf } from './config.js';
import { K, TERMINAL, pendingReserve, transition } from './orders.js';
import { buildBurnTx, buildRefundTx, signSwapTx } from './tx.js';
import { brief, solNumber, uiAmount } from './util.js';

/** How much SOL the crank may spend on $REGISTRY now (BigInt, 0n = nothing). Pure. */
export function crankBudget({ balance, reserve, marginOwed, bps = MARGIN_BURN_BPS }) {
  const free = BigInt(balance) - BigInt(reserve);
  const owed = (BigInt(marginOwed) * BigInt(bps)) / 10_000n;
  const spend = owed < free ? owed : free;
  return spend >= MIN_BUY_LAMPORTS ? spend : 0n;
}

/** Polls until every signature is confirmed or failed, or `ms` is over. Map(sig -> confirmed|failed|pending). */
export async function waitFor(chain, clock, sigs, ms) {
  const out = new Map(sigs.map((s) => [s, 'pending']));
  const end = clock.now() + Math.max(0, ms);
  while ([...out.values()].includes('pending')) {
    const open = [...out].filter(([, v]) => v === 'pending').map(([s]) => s);
    const st = await chain.sigStatuses(open);
    open.forEach((s, i) => {
      const v = st[i];
      if (v && v.err) out.set(s, 'failed');
      else if (v && v.confirmed) out.set(s, 'confirmed');
    });
    if (![...out.values()].includes('pending') || clock.now() >= end) break;
    await clock.sleep(1_500);
  }
  return out;
}

let running = false;

export async function runCrank(deps) {
  if (running) return { ok: true, busy: true };
  running = true;
  try {
    return await crank(deps);
  } finally {
    running = false;
  }
}

async function crank({ cfg, keys, store, chain, jup, clock }) {
  const started = clock.now();
  const left = () => started + cfg.budgetMs - clock.now();
  const secrets = secretsOf(cfg);
  const wallet = keys.treasury();
  const address = wallet.publicKey.toBase58();
  const s = { ok: true, at: Math.floor(started / 1000), treasury: address, registry_mint: cfg.mint, balance_sol: null, reserve_sol: null, budget_sol: 0, buy: null, burn: [], notes: [] };
  try {
    const balance = await chain.getBalance(address);
    s.balance_sol = solNumber(balance);
    const reserve = FIXED_RESERVE_LAMPORTS + (await pendingReserve(store));
    s.reserve_sol = solNumber(reserve);
    if (balance < MIN_PAY_LAMPORTS) {
      s.notes.push('the treasury cannot pay network fees yet');
      return done(s, clock, started);
    }
    if (!cfg.mint) {
      s.notes.push('REGISTRY_MINT is not set: buy and burn skipped');
      return done(s, clock, started);
    }
    const mint = await chain.mintInfo(cfg.mint);
    if (!mint) {
      s.notes.push('REGISTRY_MINT is not a mint on chain');
      return done(s, clock, started);
    }
    const owed = BigInt((await store.get(K.marginOwed)) || 0);
    const spend = crankBudget({ balance, reserve, marginOwed: owed });
    s.budget_sol = solNumber(spend);
    if (spend > 0n && left() > TX_WAIT_MS) {
      try {
        const quote = await jup.quote({ inputMint: SOL_MINT, outputMint: cfg.mint, amount: spend });
        if (!quote) s.notes.push('no Jupiter route to $REGISTRY yet');
        else {
          const swap = await jup.swapTransaction({ quote, user: address });
          const signed = signSwapTx(swap.swapTransaction, wallet);
          // counted as spent before sending, given back if it fails: never bought twice
          const margin = (spend * 10_000n) / BigInt(MARGIN_BURN_BPS);
          await store.incrBy(K.marginOwed, -margin);
          await chain.sendRaw(signed.raw);
          const st = (await waitFor(chain, clock, [signed.sig], Math.min(TX_WAIT_MS, left() - 5_000))).get(signed.sig);
          if (st === 'failed') await store.incrBy(K.marginOwed, margin);
          else await store.incrBy(K.spent, spend);
          s.buy = { sol: solNumber(spend), sig: signed.sig, status: st };
        }
      } catch (err) {
        s.notes.push(`buy: ${brief(err, secrets)}`);
      }
    }
    const held = (await chain.tokenAccounts(address)).filter((a) => a.mint === cfg.mint && a.amount > 0n);
    for (const a of held) {
      try {
        const { blockhash } = await chain.latestBlockhash();
        const built = buildBurnTx({ payer: wallet, account: a.address, mint: a.mint, program: a.program, amount: a.amount, blockhash });
        if (!built) throw new Error('burn transaction could not be built');
        await chain.sendRaw(built.raw);
        const st = (await waitFor(chain, clock, [built.sig], Math.min(TX_WAIT_MS, left() - 3_000))).get(built.sig);
        if (st === 'confirmed') await store.incrBy(K.burnedRaw, a.amount);
        s.burn.push({ amount: a.amount.toString(), ui: uiAmount(a.amount, a.decimals), sig: built.sig, status: st });
      } catch (err) {
        s.notes.push(`burn: ${brief(err, secrets)}`);
      }
    }
  } catch (err) {
    s.ok = false;
    s.error = brief(err, secrets);
  }
  return done(s, clock, started);
}

function done(s, clock, started) {
  if (!s.notes.length) delete s.notes;
  s.took_ms = clock.now() - started;
  return s;
}

/** Sends owed refunds and settles the ones already sent. */
export async function runRefunds({ cfg, keys, store, chain, clock }) {
  const started = clock.now();
  const secrets = secretsOf(cfg);
  const wallet = keys.treasury();
  const out = { ok: true, sent: [], settled: [], waiting: [], notes: [] };
  const save = (o) => store.set(K.order(o.id), o, { ex: 400 * 24 * 3600 });
  try {
    const ids = (await store.smembers(K.refunds)).slice(0, REFUNDS_PER_RUN);
    let height = null;
    for (const id of ids) {
      let o = await store.getJson(K.order(id));
      if (!o || TERMINAL.has(o.state)) {
        await store.srem(K.refunds, id);
        continue;
      }
      if (o.state === 'refunding') {
        const [st] = await chain.sigStatuses([o.refund.sig]);
        if (st && st.confirmed && !st.err) {
          o = transition(o, 'refunded', clock.now(), { message: 'Refunded to your wallet.' });
          await save(o);
          await store.srem(K.refunds, id);
          await store.srem(K.open, id);
          await store.incrBy(K.refunded, BigInt(o.refund.lamports));
          out.settled.push({ id, sig: o.refund.sig });
          continue;
        }
        if (height === null) height = await chain.blockHeight();
        if ((st && st.err) || (!st && height > Number(o.refund.lvbh || 0))) {
          o = transition(o, 'refund_due', clock.now(), { refund: { lamports: o.refund.lamports } });
          await save(o); // expired or failed: sent again below
        } else {
          out.waiting.push({ id, sig: o.refund.sig });
          continue;
        }
      }
      if (o.state === 'refund_due') {
        const lamports = BigInt(o.refund.lamports);
        const bal = await chain.getBalance(wallet.publicKey.toBase58());
        if (bal < lamports + MIN_PAY_LAMPORTS) {
          out.notes.push(`${id}: treasury balance too low for this refund`);
          continue;
        }
        const bh = await chain.latestBlockhash();
        const built = buildRefundTx({ payer: wallet, to: o.payer, lamports, memo: `registry:refund:${o.id}`, blockhash: bh.blockhash });
        if (!built) throw new Error('refund transaction could not be built');
        o = transition(o, 'refunding', clock.now(), { refund: { lamports: lamports.toString(), sig: built.sig, lvbh: bh.lastValidBlockHeight } });
        await save(o); // written before sending: a crash never sends twice without a record
        try {
          await chain.sendRaw(built.raw);
          out.sent.push({ id, sig: built.sig, sol: solNumber(lamports) });
        } catch (err) {
          out.notes.push(`${id}: ${brief(err, secrets)}`);
        }
      }
    }
  } catch (err) {
    out.ok = false;
    out.error = brief(err, secrets);
  }
  if (!out.notes.length) delete out.notes;
  out.took_ms = clock.now() - started;
  return out;
}
