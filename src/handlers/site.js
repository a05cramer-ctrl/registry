// GET  /            on a sold domain (vercel.json rewrites it here): the coin's page
// POST /api/site/edit  the owner's signed edit (the wallet that paid for the domain)
// Any host that is not a sold domain goes to the REGISTRY landing.

import { loadConfig } from '../config.js';
import { makeDeps } from '../deps.js';
import { allow, readBody, send } from '../http.js';
import { K } from '../orders.js';
import { checkEdit, hostToDomain, renderSite } from '../sites.js';

const hostOf = (req) => {
  const h = (req.headers && (req.headers['x-forwarded-host'] || req.headers.host)) || '';
  return String(Array.isArray(h) ? h[0] : h).split(',')[0];
};

function landing(res) {
  res.statusCode = 302;
  res.setHeader('Location', '/index.html');
  res.setHeader('Cache-Control', 'no-store');
  res.end();
}

export function create({ cfg = loadConfig, deps = makeDeps } = {}) {
  return async function site(req, res) {
    if (!allow(req, res, ['GET', 'HEAD', 'POST'])) return;
    let d;
    try {
      d = deps(cfg());
    } catch {
      return String(req.method).toUpperCase() === 'POST' ? send(res, 503, { ok: false, error: 'not configured' }) : landing(res);
    }
    const domain = hostToDomain(hostOf(req));
    if (String(req.method).toUpperCase() === 'POST') {
      try {
        const b = readBody(req, 8000);
        if (b.bad) return send(res, 400, { ok: false, error: 'bad request' });
        const target = (b.domain && String(b.domain).toLowerCase()) || domain;
        if (!target || (domain && target !== domain)) return send(res, 400, { ok: false, error: 'domain mismatch' });
        const record = await d.store.getJson(K.site(target));
        const v = checkEdit(record, { ...b, domain: target }, d.clock.now());
        if (!v.ok) return send(res, v.status, { ok: false, error: v.error });
        if (!(await d.store.claim(`nonce:${b.nonce}`, '1', 900))) return send(res, 409, { ok: false, error: 'this signature was already used: sign again' });
        const next = { ...record, ...v.fields, updated: d.clock.now() };
        await d.store.set(K.site(target), next);
        return send(res, 200, { ok: true });
      } catch {
        return send(res, 500, { ok: false, error: 'not saved: try again' });
      }
    }
    if (!domain) return landing(res);
    let record = null;
    try {
      record = await d.store.getJson(K.site(domain));
    } catch {
      record = null;
    }
    if (!record) return landing(res);
    res.statusCode = 200;
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'public, s-maxage=30, stale-while-revalidate=300');
    res.end(String(req.method).toUpperCase() === 'HEAD' ? '' : renderSite(record));
  };
}

export default create();
