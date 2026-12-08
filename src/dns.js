// Pointing a fresh domain at Vercel through Porkbun DNS. Pure planning: which records to delete
// (Porkbun's default parking records at the root, www and the wildcard) and which to create
// (A @ -> Vercel, CNAME www -> Vercel). NS, SOA, MX and TXT are never touched.

import { DNS_TTL, VERCEL_A, VERCEL_CNAME } from './constants.js';

const WEB_TYPES = new Set(['A', 'AAAA', 'ALIAS', 'CNAME']);
const trimDot = (s) => String(s || '').toLowerCase().replace(/\.$/, '');

/** Porkbun record names are full ("www.pepe.fun"); -> '' | 'www' | '*' | other subdomain. */
export function relName(name, domain) {
  const n = trimDot(name);
  if (n === '' || n === '@' || n === domain) return '';
  return n.endsWith(`.${domain}`) ? n.slice(0, -domain.length - 1) : n;
}

export const wantedRecords = () => [
  { name: '', type: 'A', content: VERCEL_A, ttl: String(DNS_TTL) },
  { name: 'www', type: 'CNAME', content: VERCEL_CNAME, ttl: String(DNS_TTL) },
];

/** -> { deletes: [id], creates: [record] } */
export function planDns(domain, existing = []) {
  const want = wantedRecords();
  const deletes = [];
  const have = new Set();
  for (const r of existing) {
    const type = String(r.type || '').toUpperCase();
    if (!WEB_TYPES.has(type)) continue;
    const name = relName(r.name, domain);
    if (name !== '' && name !== 'www' && name !== '*') continue;
    const match = want.find((w) => w.name === name && w.type === type && trimDot(w.content) === trimDot(r.content));
    if (match && !have.has(`${name}|${type}`)) have.add(`${name}|${type}`);
    else deletes.push(String(r.id));
  }
  const creates = want.filter((w) => !have.has(`${w.name}|${w.type}`));
  return { deletes, creates };
}
