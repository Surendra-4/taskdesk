// The site reports Worker end to end against an in-memory D1 (node:sqlite).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeD1 } from './fake-d1.mjs';
import worker, { checkReport, LIMIT_PER_HOUR, SCHEMA } from './src/index.js';

const env = (DB, more = {}) => ({ DB, PAUSED: '0', TALLY_TOKEN: 'tally-secret', IP_SALT: 'salt', ...more });
const post = (e, body, ip = '192.0.2.1') =>
  worker.fetch(new Request('https://example.com/v1/report', { method: 'POST', headers: { 'content-type': 'application/json', 'cf-connecting-ip': ip }, body: typeof body === 'string' ? body : JSON.stringify(body) }), e);
const tally = (e, token = 'tally-secret') => worker.fetch(new Request('https://example.com/v1/tally', { headers: token ? { authorization: `Bearer ${token}` } : {} }), e);
const report = (more = {}) => ({ schema: SCHEMA, site: 'example.com', how: 'cloudflare', exit: 'server', listed: false, version: '0.9.0', server: 'a'.repeat(32), ...more });

test('reports count per site and different server; a residential IP block counts on its own', async () => {
  const e = env(fakeD1());
  assert.equal((await post(e, report())).status, 200);
  assert.equal((await post(e, report())).status, 200); // the same server again: still one server
  assert.equal((await post(e, report({ server: 'b'.repeat(32), how: 'akamai' }))).status, 200);
  assert.equal((await post(e, report({ server: 'c'.repeat(32), exit: 'home' }))).status, 200);
  assert.equal((await post(e, report({ site: 'other.org' }))).status, 200);
  const t = await (await tally(e)).json();
  const ex = t.sites.find((s) => s.site === 'example.com');
  assert.equal(ex.servers, 3);
  assert.equal(ex.homeServers, 1);
  assert.deepEqual(ex.hows, { cloudflare: 2, akamai: 1 });
  assert.equal(t.sites[0].site, 'example.com');
});

test('only known fields and values are taken', () => {
  assert.ok(!checkReport(report()).error);
  assert.equal(checkReport(report({ site: 'https://example.com/path' })).field, 'site');
  assert.equal(checkReport(report({ site: 'Example.com' })).field, 'site');
  assert.equal(checkReport(report({ how: 'other' })).field, 'how');
  assert.equal(checkReport(report({ exit: 'vpn' })).field, 'exit');
  assert.equal(checkReport(report({ server: 'not-hex' })).field, 'server');
  assert.equal(checkReport(report({ schema: 'x' })).field, 'schema');
  assert.equal(checkReport(report({ version: 'a b' })).field, 'version');
  assert.equal(checkReport(report({ listed: 'yes' })).field, 'listed');
  // Extra fields (a URL, an email) are never stored: only the checked ones go in.
  assert.deepEqual(Object.keys(checkReport(report({ url: 'https://example.com/me', email: 'a@example.com' }))).sort(), ['exit', 'how', 'listed', 'server', 'site', 'version']);
});

test('the tally needs the maintainers\' token; bad bodies and too many reports are refused', async () => {
  const e = env(fakeD1());
  assert.equal((await tally(e, null)).status, 401);
  assert.equal((await tally(e, 'wrong-secret')).status, 401);
  assert.equal((await post(e, 'not json')).status, 400);
  assert.equal((await post(e, 'x'.repeat(5000))).status, 413);
  for (let i = 0; i < LIMIT_PER_HOUR; i++) assert.equal((await post(e, report({ server: i.toString(16).padStart(32, '0') }), '192.0.2.9')).status, 200);
  assert.equal((await post(e, report(), '192.0.2.9')).status, 429);
  assert.equal((await post(e, report(), '192.0.2.10')).status, 200);
  assert.equal((await worker.fetch(new Request('https://example.com/v1/report'), e)).status, 405);
  assert.equal((await post(env(fakeD1(), { PAUSED: '1' }), report())).status, 503);
});

test('the daily run deletes reports older than 180 days', async () => {
  const D = fakeD1();
  const e = env(D);
  await post(e, report());
  D.db.prepare('UPDATE reports SET last = ?').run(Date.now() - 181 * 24 * 3600_000);
  await worker.scheduled({}, e);
  assert.equal(D.db.prepare('SELECT COUNT(*) AS n FROM reports').get().n, 0);
});

test('the server\'s sender sends what the Worker takes', async () => {
  const os = await import('node:os');
  const fs = await import('node:fs');
  const path = await import('node:path');
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'td-sitereport-'));
  const { buildSiteReport } = await import('../server/sitereport.ts');
  const r = buildSiteReport('f'.repeat(64), { site: 'linkedin.com', how: 'akamai', exit: 'proxy' }, '1.2.3');
  assert.ok(!checkReport(r).error);
  assert.equal(r.listed, true);
  const e = env(fakeD1());
  assert.equal((await post(e, r)).status, 200);
  fs.rmSync(data, { recursive: true, force: true });
});
