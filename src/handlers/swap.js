// POST /api/swap { token, inputMint } -> Jupiter ExactOut swap instructions that turn the buyer's
// bag into exactly the quoted lamports in the buyer's own wallet, for the browser to put in front of
// the treasury transfer (one transaction, one signature).

import { loadConfig, shopReady } from '../config.js';
import { SOL_MINT, SWAP_SLIPPAGE_BPS } from '../constants.js';
import { makeDeps } from '../deps.js';
import { allow, notConfigured, readBody, send } from '../http.js';
import { isMint } from '../names.js';
import { verifyQuote } from '../quote.js';

export function create({ cfg = loadConfig, deps = makeDeps } = {}) {
  return async function swap(req, res) {
    if (!allow(req, res, ['POST'])) return;
    let c;
    let d;
    try {
      c = cfg();
      if (!shopReady(c)) return notConfigured(res);
      d = deps(c);
    } catch {
      return notConfigured(res);
    }
    const b = readBody(req, 6000);
    const v = verifyQuote(c.quoteSecret, b.token, d.clock.now());
    if (!v.ok) return send(res, 400, { ok: false, error: v.error === 'expired' ? 'The quote expired. Pick the domain again.' : 'Bad quote.' });
    const inputMint = String(b.inputMint || '');
    if (!isMint(inputMint) || inputMint === SOL_MINT) return send(res, 400, { ok: false, error: 'Pick a token to pay with.' });
    try {
      const q = await d.jup.quoteExactOut({ inputMint, outputMint: SOL_MINT, amount: BigInt(v.quote.lamports), slippageBps: SWAP_SLIPPAGE_BPS });
      if (!q) return send(res, 404, { ok: false, error: 'No route from this token to SOL. Pay with SOL or another bag.' });
      const ix = await d.jup.swapInstructions({ quote: q, user: v.quote.payer });
      return send(res, 200, { ok: true, in_amount: String(q.inAmount), in_max: String(q.otherAmountThreshold || q.inAmount), price_impact: q.priceImpactPct || null, swap: ix });
    } catch {
      return send(res, 502, { ok: false, error: 'Jupiter is not answering right now. Try again or pay with SOL.' });
    }
  };
}

export default create();
