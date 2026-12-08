// The deployable files. Vercel loads api/<name>.js with require(); with
// --no-experimental-require-module a bundle that still pulls an ES module in fails exactly the
// way it would fail there. Also: the bundles match src/, vercel.json and the Action agree with the
// code, and the shipped files carry no unfinished copy.

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildAll, names, root } from '../scripts/build.mjs';

const vercel = JSON.parse(fs.readFileSync(path.join(root, 'vercel.json'), 'utf8'));
const ALL = ['crank', 'order', 'quote', 'refunds', 'rpc', 'search', 'site', 'stats', 'swap'];

test('nine functions, each with a duration in vercel.json', () => {
  assert.deepEqual([...names].sort(), ALL);
  assert.deepEqual(fs.readdirSync(path.join(root, 'src', 'handlers')).sort(), ALL.map((n) => `${n}.js`));
  assert.deepEqual(Object.keys(vercel.functions).sort(), ALL.map((n) => `api/${n}.js`));
});

for (const name of ALL) {
  test(`api/${name}.js loads with require() and exports a (req, res) handler`, () => {
    assert.ok(fs.existsSync(path.join(root, 'api', `${name}.js`)), 'run `npm run build` first');
    const r = spawnSync(process.execPath, ['--no-experimental-require-module', '-e', `const h = require('./api/${name}.js'); process.stdout.write(typeof h + ':' + h.length)`], { cwd: root, encoding: 'utf8', timeout: 60_000, env: { PATH: process.env.PATH } });
    assert.equal(r.status, 0, r.stderr.slice(-800));
    assert.equal(r.stdout, 'function:2');
  });
}

test('the committed bundles are built from the current src/', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'registry-build-'));
  const built = await buildAll(dir);
  for (const b of built) assert.equal(fs.readFileSync(b.file, 'utf8'), fs.readFileSync(path.join(root, 'api', `${b.name}.js`), 'utf8'), `api/${b.name}.js is stale: npm run build`);
});

test('the bundles with no environment: "not configured", no network, no secret needed', () => {
  const requests = {
    'search:q': { method: 'GET', url: '/api/search?q=pepe', query: { q: 'pepe' } },
    quote: { method: 'POST', body: { domain: 'pepe.fun' } },
    swap: { method: 'POST', body: {} },
    order: { method: 'POST', body: {} },
    stats: { method: 'GET' },
    refunds: { method: 'POST', headers: {} },
    crank: { method: 'POST', headers: {} },
    'site:edit': { method: 'POST', headers: { host: 'pepe.fun' }, body: {} },
    'site:get': { method: 'GET', headers: { host: 'pepe.fun' } },
  };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'registry-root-'));
  const script = `
    const reqs = ${JSON.stringify(requests)};
    const out = {};
    (async () => {
      for (const [key, req] of Object.entries(reqs)) {
        const h = require(${JSON.stringify(path.join(root, 'api'))} + '/' + key.split(':')[0] + '.js');
        const res = { headers: {}, setHeader(k, v) { this.headers[k.toLowerCase()] = v; }, end(b) { this.body = b; } };
        await h({ headers: {}, ...req }, res);
        let body = null; try { body = JSON.parse(res.body); } catch {}
        out[key] = [res.statusCode, body, res.headers.location || null, globalThis.__net || 0];
      }
      process.stdout.write(JSON.stringify(out));
    })();`;
  const guard = `globalThis.fetch = () => { globalThis.__net = (globalThis.__net || 0) + 1; throw new Error('network used'); };`;
  const r = spawnSync(process.execPath, ['--no-experimental-require-module', '-e', guard + script], { cwd: dir, env: { PATH: process.env.PATH }, encoding: 'utf8', timeout: 60_000 });
  assert.equal(r.status, 0, r.stderr.slice(-800));
  const out = JSON.parse(r.stdout);
  for (const k of ['search:q', 'quote', 'swap', 'order', 'stats']) assert.deepEqual(out[k].slice(0, 2), [503, { ok: false, error: 'not configured' }], k);
  assert.equal(out.refunds[0], 401);
  assert.equal(out.crank[0], 401);
  assert.equal(out['site:get'][0], 302);
  assert.equal(out['site:get'][2], '/index.html');
  assert.equal(out['site:get'][3], 0, 'no network without Redis');
});

test('vercel.json: sold domains rewrite to /api/site, the landing hosts do not', () => {
  const rw = vercel.rewrites.find((r) => r.source === '/');
  assert.equal(rw.destination, '/api/site');
  const re = new RegExp(`^(?:${rw.missing[0].value})$`);
  for (const own of ['useregistry.fun', 'www.useregistry.fun', 'registry.fun', 'registry-abc.vercel.app', 'localhost']) assert.ok(re.test(own), own);
  for (const sold of ['pepe.fun', 'getpepe.com', 'www.pepe.xyz']) assert.ok(!re.test(sold), sold);
  assert.ok(vercel.rewrites.some((r) => r.source === '/api/site/edit' && r.destination === '/api/site'));
});

test('the Action calls both cron endpoints; .gitignore keeps .env files out', () => {
  const yml = fs.readFileSync(path.join(root, '.github', 'workflows', 'crank.yml'), 'utf8');
  assert.ok(yml.includes('/api/refunds') && yml.includes('/api/crank') && yml.includes('Bearer $CRON_SECRET'));
  assert.ok(fs.readFileSync(path.join(root, '.gitignore'), 'utf8').includes('.env*'));
});

test('shipped files: no unfinished copy, no secrets', () => {
  const shipped = ['index.html', 'config.js', 'registry.js', ...fs.readdirSync(path.join(root, 'api')).map((f) => `api/${f}`)].filter((f) => fs.existsSync(path.join(root, f)));
  assert.ok(shipped.includes('index.html') && shipped.includes('registry.js'), 'run python3 web/build.py first');
  const bad = /sample|demonstr|placeholder|coming soon|connects at launch/i;
  for (const f of shipped) {
    const text = fs.readFileSync(path.join(root, f), 'utf8');
    const m = text.match(bad);
    assert.equal(m, null, `${f}: "${m && text.slice(Math.max(0, m.index - 40), m.index + 40)}"`);
  }
});
