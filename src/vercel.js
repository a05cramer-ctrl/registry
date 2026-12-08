// Adding a sold domain (and its www) to our own Vercel project, so the same deploy serves it.

import { safeFetch } from './hosts.js';
import { VERCEL_BASE } from './constants.js';

/** The exact request for one domain. `redirect`: www -> apex. */
export function addDomainRequest({ token, teamId, project }, name, redirect = null) {
  const q = teamId ? `?teamId=${encodeURIComponent(teamId)}` : '';
  const body = redirect ? { name, redirect, redirectStatusCode: 308 } : { name };
  return {
    url: `${VERCEL_BASE}/v10/projects/${encodeURIComponent(project)}/domains${q}`,
    init: { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) },
  };
}

/** Already on this project counts as done. */
export function addedOk(status, json) {
  if (status >= 200 && status < 300) return true;
  const code = json && json.error && json.error.code;
  return status === 409 && (code === 'domain_already_in_use_by_this_project' || code === 'domain_already_exists');
}

export function makeVercel(v, { fetchImpl = safeFetch } = {}) {
  async function add(name, redirect) {
    const { url, init } = addDomainRequest(v, name, redirect);
    let res;
    try {
      res = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(15_000) });
    } catch {
      throw new Error('vercel unreachable');
    }
    let j = null;
    try {
      j = await res.json();
    } catch {
      /* not json */
    }
    if (!addedOk(res.status, j)) throw new Error(`vercel domain add: ${(j && j.error && j.error.code) || res.status}`);
    return true;
  }
  return {
    async addDomain(domain) {
      await add(domain);
      await add(`www.${domain}`, domain);
      return true;
    },
  };
}
