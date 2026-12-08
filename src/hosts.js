// The only door out of the server. Every module fetches through this, so a URL outside the
// allowlist (Porkbun, Vercel, Helius, DexScreener, Jupiter, and the Upstash host from the env) is
// refused before any connection is made.

import { ALLOWED_HOSTS } from './constants.js';

const ALLOWED = new Set(ALLOWED_HOSTS);

/** The Upstash REST host from UPSTASH_REDIS_REST_URL (https only), or null. */
export function upstashHost(env = process.env) {
  try {
    const u = new URL(String(env.UPSTASH_REDIS_REST_URL || '').trim());
    return u.protocol === 'https:' && /\.upstash\.io$/i.test(u.hostname) ? u.hostname.toLowerCase() : null;
  } catch {
    return null;
  }
}

export function hostAllowed(url, env = process.env) {
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:' || !(u.port === '' || u.port === '443')) return false;
    return ALLOWED.has(u.hostname) || (u.hostname === upstashHost(env));
  } catch {
    return false;
  }
}

export function guard(fetchImpl, env = process.env) {
  return (url, init) => {
    if (!hostAllowed(String(url), env)) return Promise.reject(new Error('outbound host not allowed'));
    return fetchImpl(url, init);
  };
}

/** globalThis.fetch behind the allowlist (looked up on every call, so tests can swap it). */
export const safeFetch = (url, init) => guard((...a) => globalThis.fetch(...a))(url, init);
