// POST /api/quote { domain, payer, ca? } -> a signed 2-minute quote: the exact lamports to send to
// the treasury for this domain, and the memo the payment must carry.

import { loadConfig, shopReady } from '../config.js';
import { SOL_MINT } from '../constants.js';
import { makeDeps } from '../deps.js';
import { allow, notConfigured, readBody, send } from '../http.js';
import { isMint, validDomain } from '../names.js';
import { memoFor, signQuote } from '../quote.js';
import { checkCached } from './search.js';

export function create({ cfg = loadConfig, deps = makeDeps } = {}) {
  return async function quote(req, res) {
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
    const b = readBody(req);
    const domain = String(b.domain || '').toLowerCase();
    if (b.bad || !validDomain(domain)) return send(res, 400, { ok: false, error: 'Pick a domain from the list.' });
    if (!isMint(String(b.payer || ''))) return send(res, 400, { ok: false, error: 'Connect Phantom first.' });
    const ca = b.ca && isMint(String(b.ca)) ? String(b.ca) : null;
    try {
      const r = (await checkCached(d, [domain])).get(domain);
      if (!r || r.status !== 'available') return send(res, 409, { ok: false, error: `${domain} is not available any more.` });
      const solUsd = (await d.jup.prices([SOL_MINT])).get(SOL_MINT);
      if (!solUsd) return send(res, 502, { ok: false, error: 'No SOL price right now. Try again.' });
      const { token, quote: q } = signQuote(c.quoteSecret, { domain, cost_cents: r.cost_cents, sol_usd: solUsd, payer: b.payer, ca, now: d.clock.now() });
      return send(res, 200, { ok: true, token, quote: q, memo: memoFor(q), treasury: d.keys.treasury().publicKey.toBase58() });
    } catch {
      return send(res, 502, { ok: false, error: 'Could not price this domain right now. Try again.' });
    }
  };
}

export default create();
