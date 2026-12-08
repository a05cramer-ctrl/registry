// POST /api/order { token, signature } : the payment was sent; verify it, register, point, go live.
// GET  /api/order?id=<id>             : where the order is (moves it on if it is waiting).

import { loadConfig, shopReady } from '../config.js';
import { makeDeps } from '../deps.js';
import { allow, notConfigured, query, readBody, send } from '../http.js';
import { b58decode } from '../base58.js';
import { K, TERMINAL, advance, newOrder, publicView } from '../orders.js';
import { verifyQuote } from '../quote.js';

const QUOTE_GRACE_MS = 90_000; // signed in time, landed a little later
const ORDER_TTL_S = 400 * 24 * 3600;

export function create({ cfg = loadConfig, deps = makeDeps, budgetMs = 45_000 } = {}) {
  return async function order(req, res) {
    if (!allow(req, res, ['GET', 'POST'])) return;
    let c;
    let d;
    try {
      c = cfg();
      if (!shopReady(c)) return notConfigured(res);
      d = deps(c);
    } catch {
      return notConfigured(res);
    }
    const ctx = { ...d, treasury: d.keys.treasury().publicKey.toBase58() };
    try {
      if (String(req.method).toUpperCase() === 'GET') {
        const id = query(req, 'id');
        if (!/^[0-9a-f]{16}$/.test(id)) return send(res, 400, { ok: false, error: 'bad order id' });
        let o = await d.store.getJson(K.order(id));
        if (!o) return send(res, 404, { ok: false, error: 'order not found' });
        if (!TERMINAL.has(o.state) && o.state !== 'refund_due' && o.state !== 'refunding') o = (await advance(ctx, id, { budgetMs: Math.min(budgetMs, 20_000) })) || o;
        return send(res, 200, { ok: true, order: publicView(o) });
      }
      const b = readBody(req, 6000);
      const v = verifyQuote(c.quoteSecret, b.token, d.clock.now(), QUOTE_GRACE_MS);
      if (!v.ok) return send(res, 400, { ok: false, error: v.error === 'expired' ? 'The quote expired before the payment. If SOL left your wallet, contact us with the signature.' : 'Bad quote.' });
      const sig = String(b.signature || '');
      const raw = b58decode(sig);
      if (!raw || raw.length !== 64) return send(res, 400, { ok: false, error: 'bad signature' });
      const q = v.quote;
      if (!(await d.store.claim(K.sig(sig), q.id))) {
        const owner = await d.store.get(K.sig(sig));
        if (owner !== q.id) return send(res, 409, { ok: false, error: 'This payment was already used for another order.' });
      }
      const fresh = newOrder(q, sig, d.clock.now());
      if (!(await d.store.claim(K.order(q.id), JSON.stringify(fresh), ORDER_TTL_S))) {
        const existing = await d.store.getJson(K.order(q.id));
        if (!existing || existing.sig !== sig) {
          if ((await d.store.get(K.sig(sig))) === q.id) await d.store.del(K.sig(sig));
          return send(res, 409, { ok: false, error: 'This quote was already used.' });
        }
      }
      const o = (await advance(ctx, q.id, { budgetMs })) || (await d.store.getJson(K.order(q.id)));
      return send(res, 200, { ok: true, order: publicView(o) });
    } catch {
      return send(res, 500, { ok: false, error: 'The order could not be processed right now. It continues on the next check.' });
    }
  };
}

export default create();
