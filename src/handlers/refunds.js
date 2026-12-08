// POST /api/refunds (Authorization: Bearer CRON_SECRET) : sends owed refunds, settles sent ones.
// GET  /api/refunds : how many refunds are open (no details).

import { loadConfig } from '../config.js';
import { runRefunds } from '../crank.js';
import { makeDeps } from '../deps.js';
import { allow, authorized, notConfigured, send } from '../http.js';
import { K } from '../orders.js';

export function create({ cfg = loadConfig, deps = makeDeps } = {}) {
  return async function refunds(req, res) {
    if (!allow(req, res, ['GET', 'POST'])) return;
    let c;
    try {
      c = cfg();
    } catch {
      return notConfigured(res);
    }
    const get = String(req.method).toUpperCase() === 'GET';
    if (!get && !authorized(req, c.cronSecret)) return send(res, 401, { ok: false, error: 'unauthorized' });
    if (!c.redis || !c.seed || !c.rpcConfigured) return notConfigured(res);
    try {
      const d = deps(c);
      if (!d.keys) return notConfigured(res);
      if (get) return send(res, 200, { ok: true, open: (await d.store.smembers(K.refunds)).length });
      const r = await runRefunds(d);
      return send(res, r.ok ? 200 : 500, r);
    } catch {
      return send(res, 500, { ok: false, error: 'refunds could not run' });
    }
  };
}

export default create();
