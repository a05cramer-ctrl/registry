// POST /api/crank (Authorization: Bearer CRON_SECRET) : the service margin buys $REGISTRY, burned.
// GET  /api/crank : the treasury address and the reserve rule (no secrets).

import { loadConfig } from '../config.js';
import { FIXED_RESERVE_LAMPORTS, MARGIN_BURN_BPS } from '../constants.js';
import { runCrank } from '../crank.js';
import { makeDeps } from '../deps.js';
import { allow, authorized, notConfigured, send } from '../http.js';
import { solNumber } from '../util.js';

export function create({ cfg = loadConfig, deps = makeDeps } = {}) {
  return async function crank(req, res) {
    if (!allow(req, res, ['GET', 'POST'])) return;
    let c;
    try {
      c = cfg();
    } catch {
      return notConfigured(res);
    }
    const get = String(req.method).toUpperCase() === 'GET';
    if (!get && !authorized(req, c.cronSecret)) return send(res, 401, { ok: false, error: 'unauthorized' });
    try {
      const d = deps(c);
      if (!d.keys) return notConfigured(res);
      if (get) return send(res, 200, { ok: true, treasury: d.keys.treasury().publicKey.toBase58(), registry_mint: c.mint, fixed_reserve_sol: solNumber(FIXED_RESERVE_LAMPORTS), margin_burn_bps: MARGIN_BURN_BPS }, 'public, s-maxage=300');
      if (!c.redis || !c.rpcConfigured) return notConfigured(res);
      const s = await runCrank(d);
      return send(res, s.ok ? 200 : 500, s);
    } catch {
      return send(res, 500, { ok: false, error: 'the crank could not start' });
    }
  };
}

export default create();
