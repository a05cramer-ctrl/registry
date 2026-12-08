// From a coin (or a plain name) to the domains worth checking. Pure: no network.

import { MAX_CANDIDATES, TLDS } from './constants.js';

export const isMint = (s) => typeof s === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s.trim());

/** A label safe for a domain: a-z, 0-9 and inner hyphens, at most 63 characters. '' when nothing is left. */
export function slug(text, { hyphens = false } = {}) {
  let s = String(text || '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\$/g, '');
  s = hyphens ? s.replace(/[^a-z0-9]+/g, '-') : s.replace(/[^a-z0-9]+/g, '');
  s = s.replace(/^-+|-+$/g, '').replace(/-{2,}/g, '-');
  if (s.length > 63) s = s.slice(0, 63).replace(/-+$/g, '');
  return s;
}

/** A full domain we would accept: label(s) of a-z0-9 and inner hyphens, a known TLD. */
export function validDomain(d) {
  if (typeof d !== 'string' || d.length > 253) return false;
  const parts = d.split('.');
  if (parts.length !== 2) return false; // second level only: no subdomains are sold
  const [label, tld] = parts;
  return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label) && !label.includes('--') && /^[a-z]{2,24}$/.test(tld);
}

/** "pepe.fun" typed in full: returns the domain itself as the first candidate. */
function typedDomain(input) {
  const s = String(input || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').split('/')[0];
  return validDomain(s) ? s : null;
}

/**
 * Candidates for a coin { name, ticker } or a plain name. Ordered by how good they read,
 * de-duplicated, at most MAX_CANDIDATES.
 */
export function candidates({ name = '', ticker = '', typed = '' } = {}) {
  const out = [];
  const add = (label, tld) => {
    if (!label || label.length < 2) return;
    const d = `${label}.${tld}`;
    if (validDomain(d) && !out.includes(d)) out.push(d);
  };
  const direct = typedDomain(typed);
  if (direct) {
    out.push(direct);
    const [label] = direct.split('.');
    name = name || label;
  }
  const t = slug(ticker);
  const n = slug(name) || t;
  const nh = slug(name, { hyphens: true });
  if (!n && !t) return out;
  add(t || n, 'fun');
  add(`use${n}`, 'fun');
  add(`${n}coin`, 'fun');
  add(`${t || n}sol`, 'fun');
  add(n, 'xyz');
  add(n, 'lol');
  add(n, 'wtf');
  add(`get${n}`, 'com');
  add(n, 'fun');
  add(`${n}onsol`, 'com');
  add(`${t || n}token`, 'xyz');
  add(nh !== n ? nh : `the${n}`, 'fun');
  add(n, 'meme');
  add(`${n}`, 'gg');
  add(`${n}hq`, 'xyz');
  return out.slice(0, MAX_CANDIDATES);
}

export const tldOf = (d) => d.slice(d.lastIndexOf('.') + 1);
export const KNOWN_TLDS = TLDS;
