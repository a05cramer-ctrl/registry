// Every sold domain is served by this same deploy. This module decides, from the Host header,
// whether a request is for a coin page, keeps the page record, checks the owner's signed edits
// (ed25519, the wallet that paid) and renders the page. Pure except for the store calls.

import { createHash, createPublicKey, verify as edVerify } from 'node:crypto';
import { b58decode } from './base58.js';
import { EDIT_WINDOW_MS } from './constants.js';
import { validDomain } from './names.js';

// the landing's own hosts: never treated as a sold domain
export const OWN_HOST_RE = /(^|\.)(useregistry\.fun|registry\.fun)$|\.vercel\.app$|^localhost$|^127\.0\.0\.1$/;

/** "WWW.Pepe.fun:443" -> "pepe.fun"; null for our own hosts and anything that is not a domain we could sell. */
export function hostToDomain(host) {
  const h = String(host || '').toLowerCase().trim().replace(/:\d+$/, '').replace(/\.$/, '');
  if (!h || OWN_HOST_RE.test(h)) return null;
  const d = h.startsWith('www.') ? h.slice(4) : h;
  return validDomain(d) ? d : null;
}

const httpsOrNull = (u) => {
  if (u === null || u === undefined || u === '') return null;
  try {
    const x = new URL(String(u).trim());
    return x.protocol === 'https:' && String(u).length <= 200 ? x.href : undefined;
  } catch {
    return undefined;
  }
};
const text = (v, n) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n) : '');

/** The editable part of a page, cleaned. -> { ok, fields } | { ok: false, error } */
export function cleanFields(f) {
  if (!f || typeof f !== 'object') return { ok: false, error: 'fields missing' };
  const links = {};
  for (const k of ['x', 'telegram', 'website']) {
    const v = httpsOrNull(f.links && f.links[k]);
    if (v === undefined) return { ok: false, error: `${k} must be an https link` };
    links[k] = v;
  }
  const description = typeof f.description === 'string' ? f.description.replace(/\r/g, '').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, 600) : '';
  const out = { headline: text(f.headline, 90), description, links };
  return { ok: true, fields: out };
}

export const contentHash = (fields) => createHash('sha256').update(JSON.stringify(fields)).digest('hex');

/** The exact text the owner signs in Phantom. */
export const editMessage = ({ domain, nonce, time, hash }) => `REGISTRY: edit ${domain}\nnonce: ${nonce}\ntime: ${time}\ncontent: ${hash}`;

const SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');
export function verifyEd25519(message, signatureB58, ownerB58) {
  const pub = b58decode(ownerB58);
  const sig = b58decode(signatureB58);
  if (!pub || pub.length !== 32 || !sig || sig.length !== 64) return false;
  try {
    const key = createPublicKey({ key: Buffer.concat([SPKI_PREFIX, Buffer.from(pub)]), format: 'der', type: 'spki' });
    return edVerify(null, Buffer.from(message, 'utf8'), key, Buffer.from(sig));
  } catch {
    return false;
  }
}

/**
 * Checks one edit request against the page record. body: { domain, nonce, time, fields, signature }.
 * -> { ok, fields } | { ok: false, status, error }. The nonce is claimed by the caller.
 */
export function checkEdit(record, body, now) {
  if (!record) return { ok: false, status: 404, error: 'no page for this domain' };
  if (!body || body.domain !== record.domain) return { ok: false, status: 400, error: 'domain mismatch' };
  if (typeof body.nonce !== 'string' || !/^[0-9a-f]{16,64}$/.test(body.nonce)) return { ok: false, status: 400, error: 'bad nonce' };
  const time = Number(body.time);
  if (!Number.isFinite(time) || Math.abs(now - time) > EDIT_WINDOW_MS) return { ok: false, status: 400, error: 'signature is too old: sign again' };
  const c = cleanFields(body.fields);
  if (!c.ok) return { ok: false, status: 400, error: c.error };
  // the owner signed the hash of exactly what was sent; it is cleaned after the check
  const msg = editMessage({ domain: record.domain, nonce: body.nonce, time, hash: contentHash(body.fields) });
  if (!verifyEd25519(msg, String(body.signature || ''), record.owner)) return { ok: false, status: 401, error: 'signature does not match the wallet that bought this domain' };
  return { ok: true, fields: c.fields };
}

/** The page record kept for a sold domain. */
export function siteRecord({ domain, coin, order, now }) {
  const c = coin || {};
  return {
    domain,
    ca: c.ca || order.ca || null,
    name: c.name || domain.split('.')[0],
    ticker: c.ticker || null,
    image: c.image || null,
    headline: '',
    description: c.description || '',
    links: { x: (c.links && c.links.x) || null, telegram: (c.links && c.links.telegram) || null, website: (c.links && c.links.website) || null },
    owner: order.payer,
    order: order.id,
    created: now,
    updated: now,
  };
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** The coin's one-page site. Everything user-supplied is escaped; links are https only. */
export function renderSite(r) {
  const title = r.ticker ? `${r.name} ($${r.ticker})` : r.name;
  const headline = r.headline || (r.ticker ? `$${r.ticker} on Solana` : `${r.name} on Solana`);
  const links = [
    r.ca ? [`https://pump.fun/coin/${encodeURIComponent(r.ca)}`, 'Buy on pump.fun', 'buy'] : null,
    r.ca ? [`https://dexscreener.com/solana/${encodeURIComponent(r.ca)}`, 'Chart', ''] : null,
    r.links.x ? [r.links.x, 'X', ''] : null,
    r.links.telegram ? [r.links.telegram, 'Telegram', ''] : null,
    r.links.website ? [r.links.website, 'Website', ''] : null,
  ].filter(Boolean);
  const img = r.image ? `<img class="pfp" src="${esc(r.image)}" alt="${esc(r.name)}" width="180" height="180" referrerpolicy="no-referrer">` : `<div class="pfp none">${esc((r.ticker || r.name).slice(0, 2).toUpperCase())}</div>`;
  const data = JSON.stringify({ domain: r.domain, ca: r.ca, owner: r.owner, headline: r.headline, description: r.description, links: r.links }).replace(/</g, '\\u003c');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><meta name="description" content="${esc(r.description || headline)}">
<meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(r.description || headline)}">${r.image ? `<meta property="og:image" content="${esc(r.image)}">` : ''}
${r.image ? `<link rel="icon" href="${esc(r.image)}">` : ''}
<style>
@font-face{font-family:G;font-weight:500;src:url(/fonts/space-grotesk-latin-500-normal.woff2) format('woff2');font-display:swap}
@font-face{font-family:G;font-weight:700;src:url(/fonts/space-grotesk-latin-700-normal.woff2) format('woff2');font-display:swap}
@font-face{font-family:M;font-weight:500;src:url(/fonts/geist-mono-latin-500-normal.woff2) format('woff2');font-display:swap}
:root{--bg:#07070A;--s:#111116;--l:#23232B;--t:#fff;--m:#8C8C99;--a:#FF3D8B}
*{box-sizing:border-box;margin:0}html{overflow-x:clip}body{background:var(--bg);color:var(--t);font:500 16px/1.5 G,system-ui,sans-serif;min-height:100vh;display:flex;flex-direction:column}
[hidden]{display:none!important}a{color:inherit}
main{width:min(880px,100% - 40px);margin:0 auto;padding:72px 0 40px;flex:1}
.top{display:flex;gap:32px;align-items:center}
.pfp{width:180px;height:180px;border-radius:28px;object-fit:cover;background:var(--s);border:1px solid var(--l);flex:none}
.pfp.none{display:grid;place-items:center;font-size:56px;font-weight:700;color:var(--a)}
h1{font-size:clamp(40px,7vw,72px);line-height:1;letter-spacing:-.03em;font-weight:700;overflow-wrap:anywhere}
.tk{font:500 15px M,monospace;color:var(--a);margin-top:10px}
.hl{font-size:20px;color:var(--m);margin-top:12px}
.desc{margin-top:40px;font-size:18px;max-width:62ch;color:#D8D8E0;white-space:pre-line}
.ca{margin-top:36px;display:flex;align-items:center;gap:12px;background:var(--s);border:1px solid var(--l);border-radius:14px;padding:14px 16px;font:500 14px M,monospace}
.ca span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;min-width:0}
.ca button,.btn{font:inherit;cursor:pointer;border-radius:10px;border:1px solid var(--l);background:#1A1A21;color:var(--t);padding:8px 14px;text-decoration:none;display:inline-block}
.links{display:flex;flex-wrap:wrap;gap:10px;margin-top:20px}
.links a{font:700 15px G,system-ui,sans-serif;padding:12px 18px}.links a.buy{background:var(--a);border-color:var(--a);color:#07070A}
.nums{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px;margin-top:36px}
.nums div{background:var(--s);border:1px solid var(--l);border-radius:14px;padding:16px}
.nums b{display:block;font:700 22px G}.nums small{color:var(--m);font:500 12px M,monospace;text-transform:uppercase;letter-spacing:.06em}
.chart{margin-top:36px;border:1px solid var(--l);border-radius:16px;overflow:hidden;height:440px;background:var(--s)}
.chart iframe{width:100%;height:100%;border:0}
footer{width:min(880px,100% - 40px);margin:0 auto;padding:28px 0 40px;display:flex;justify-content:space-between;gap:16px;color:var(--m);font:500 13px M,monospace;border-top:1px solid var(--l);flex-wrap:wrap}
footer a{color:var(--m)}footer i{color:var(--a);font-style:normal}
#ed{margin-top:28px;background:var(--s);border:1px solid var(--l);border-radius:16px;padding:20px;display:grid;gap:12px}
#ed label{font:500 12px M,monospace;color:var(--m);display:grid;gap:6px}
#ed input,#ed textarea{font:500 15px G,system-ui,sans-serif;background:#0B0B0F;color:var(--t);border:1px solid var(--l);border-radius:10px;padding:10px 12px;width:100%}
#ed textarea{min-height:110px;resize:vertical}#edmsg{font:500 13px M,monospace;color:var(--m)}
@media(max-width:640px){main{padding-top:40px}.top{flex-direction:column;align-items:flex-start;gap:20px}.pfp{width:120px;height:120px;border-radius:22px}.nums{grid-template-columns:1fr 1fr}.nums div:last-child{grid-column:1/-1}.chart{height:360px}}
</style></head><body>
<main>
<div class="top">${img}<div><h1>${esc(r.name)}</h1>${r.ticker ? `<div class="tk">$${esc(r.ticker)}</div>` : ''}<p class="hl" id="hl">${esc(headline)}</p></div></div>
<p class="desc" id="desc"${r.description ? '' : ' hidden'}>${esc(r.description)}</p>
${r.ca ? `<div class="ca"><span id="ca">${esc(r.ca)}</span><button id="cp" type="button">Copy CA</button></div>` : ''}
<div class="links">${links.map(([h, l, c]) => `<a class="btn ${c}" href="${esc(h)}" target="_blank" rel="noopener">${esc(l)}</a>`).join('')}</div>
${r.ca ? `<div class="nums" id="nums" hidden><div><small>Price</small><b id="np">–</b></div><div><small>Market cap</small><b id="nm">–</b></div><div><small>24h</small><b id="nc">–</b></div></div>
<div class="chart"><iframe title="Chart" loading="lazy" src="https://dexscreener.com/solana/${esc(encodeURIComponent(r.ca))}?embed=1&amp;theme=dark&amp;trades=0&amp;info=0"></iframe></div>` : ''}
<form id="ed" hidden><label>Headline<input name="headline" maxlength="90"></label><label>About<textarea name="description" maxlength="600"></textarea></label>
<label>X link<input name="x" inputmode="url"></label><label>Telegram link<input name="telegram" inputmode="url"></label><label>Website<input name="website" inputmode="url"></label>
<div><button class="btn" type="submit">Sign with Phantom and save</button></div><p id="edmsg"></p></form>
</main>
<footer><span>${esc(r.domain)}</span><span><button class="btn" id="own" type="button" style="font-size:12px;padding:6px 10px">Owner? Edit this page</button> &nbsp;Live via <a href="https://useregistry.fun" target="_blank" rel="noopener">R<i>.</i> REGISTRY</a></span></footer>
<script>window.SITE=${data};</script>
<script>${SITE_JS}</script>
</body></html>`;
}

// the coin page's own script: live numbers from DexScreener, copy CA, the owner's editor
const SITE_JS = `(()=>{const S=window.SITE,$=i=>document.getElementById(i);
const f=n=>{n=Number(n);if(!isFinite(n))return'–';if(n>=1e9)return'$'+(n/1e9).toFixed(2)+'B';if(n>=1e6)return'$'+(n/1e6).toFixed(2)+'M';if(n>=1e3)return'$'+(n/1e3).toFixed(1)+'k';return'$'+(n<1?n.toPrecision(3):n.toFixed(2))};
const cp=$('cp');if(cp)cp.onclick=()=>{navigator.clipboard.writeText(S.ca).then(()=>{cp.textContent='Copied';setTimeout(()=>cp.textContent='Copy CA',1400)})};
async function live(){if(!S.ca)return;try{const r=await fetch('https://api.dexscreener.com/tokens/v1/solana/'+S.ca);const a=await r.json();const p=(a||[]).filter(x=>x.baseToken&&x.baseToken.address===S.ca).sort((x,y)=>((y.liquidity||{}).usd||0)-((x.liquidity||{}).usd||0))[0];if(!p)return;$('np').textContent=f(p.priceUsd);$('nm').textContent=f(p.marketCap||p.fdv);const c=p.priceChange&&p.priceChange.h24;$('nc').textContent=c==null?'–':(c>0?'+':'')+Number(c).toFixed(1)+'%';$('nums').hidden=false}catch(e){}}
live();setInterval(live,30000);
const ed=$('ed');$('own').onclick=()=>{ed.hidden=!ed.hidden;if(!ed.hidden){ed.headline.value=S.headline||'';ed.description.value=S.description||'';ed.x.value=S.links.x||'';ed.telegram.value=S.links.telegram||'';ed.website.value=S.links.website||'';ed.scrollIntoView({behavior:'smooth'})}};
const hex=b=>[...new Uint8Array(b)].map(x=>x.toString(16).padStart(2,'0')).join('');
const A='123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';const b58=u=>{let z=0;while(z<u.length&&u[z]===0)z++;let n=0n;for(const b of u)n=(n<<8n)|BigInt(b);let o='';while(n>0n){o=A[Number(n%58n)]+o;n/=58n}return'1'.repeat(z)+o};
ed.onsubmit=async e=>{e.preventDefault();const m=$('edmsg');const v=k=>ed[k].value.trim()||null;
const fields={headline:ed.headline.value.trim(),description:ed.description.value.trim(),links:{x:v('x'),telegram:v('telegram'),website:v('website')}};
try{const p=(window.phantom&&window.phantom.solana)||window.solana;if(!p||!p.isPhantom)throw new Error('Open this page in a browser with Phantom.');
const r=await p.connect();const who=(r&&r.publicKey||p.publicKey).toBase58();if(who!==S.owner)throw new Error('Connect the wallet that bought this domain.');
const clean={headline:fields.headline.slice(0,90),description:fields.description.slice(0,600),links:fields.links};
const hash=hex(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(clean))));
const nonce=hex(crypto.getRandomValues(new Uint8Array(12))),time=Date.now();
const msg='REGISTRY: edit '+S.domain+'\\nnonce: '+nonce+'\\ntime: '+time+'\\ncontent: '+hash;
m.textContent='Sign in Phantom…';const s=await p.signMessage(new TextEncoder().encode(msg),'utf8');
const res=await fetch('/api/site/edit',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({domain:S.domain,nonce,time,fields:clean,signature:b58(new Uint8Array(s.signature||s))})});
const j=await res.json();if(!j.ok)throw new Error(j.error||'Not saved');m.textContent='Saved. Reloading…';setTimeout(()=>location.reload(),600)}catch(err){m.textContent=err.message||String(err)}}})();`;
