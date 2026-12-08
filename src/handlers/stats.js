// GET /api/stats : domains sold, SOL paid in, $REGISTRY burned, the last 12 domains. Cached 30 s.

import { loadConfig } from '../config.js';
import { makeDeps } from '../deps.js';
import { allow, notConfigured, send } from '../http.js';
import { cachedStats } from '../stats.js';

export function create({ cfg = loadConfig, deps = makeDeps } = {}) {
  return async function stats(req, res) {
    if (!allow(req, res, ['GET'])) return;
    let c;
    let d;
    try {
      c = cfg();
      if (!c.redis) return notConfigured(res);
      d = deps(c);
    } catch {
      return notConfigured(res);
    }
    try {
      const value = await cachedStats(d);
      if (!value.ok) return send(res, 502, { ok: false, error: 'stats are not available right now' });
      return send(res, 200, value, 'public, s-maxage=30, stale-while-revalidate=60');
    } catch {
      return send(res, 500, { ok: false, error: 'stats are not available right now' });
    }
  };
}

export default create();
