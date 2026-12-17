// The server browser from the phone (mobile.ts): the phone may read the status, get a live view ticket and open the
// live view WebSocket for its person's own profile; nothing else of the server browser (no login import: the app's
// "Sign in for the server" is gone, sign-ins happen in the live view).
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'td-phonelogin-'));
process.env.TASKDESK_DATA = path.join(TMP, 'data');
process.env.TASKDESK_MODE = 'server';
process.env.TASKDESK_BROWSER = 'off';
process.env.TASKDESK_MAC_BROWSER_SOCKET = path.join(TMP, 'mac-chrome.sock');
fs.mkdirSync(process.env.TASKDESK_DATA, { recursive: true });

const person = (id: string, name: string) => ({
  id,
  name,
 
  linuxUser: `td-${id}`,
  admin: id === 'ann',
  git: { name, email: `${id}@example.com` },
  gateway: { port: 7400 },
  accountOrder: [],
  allowAgentWake: 'no',
});
fs.writeFileSync(path.join(process.env.TASKDESK_DATA, 'people.json'), JSON.stringify({ people: [person('ann', 'Ann'), person('bob', 'Bob')] }));

const { reloadPeople } = await import('./people.ts');
const { mobileHandler, mobileTokenFor, mobileUpgrade } = await import('./mobile.ts');
const { WebSocket } = await import('ws');
const { Router } = await import('./routes/router.ts');
const browserRoutes = await import('./routes/browser.ts');

let server: http.Server;
let base = '';
let bobToken = '';
let annToken = '';
/** What reached the live view hand-off: the path and who the phone acted as. */
const liveViews: { path: string; person: string | null }[] = [];

before(async () => {
  const orig = console.error;
  console.error = () => {};
  try {
    reloadPeople();
  } finally {
    console.error = orig;
  }
  bobToken = mobileTokenFor('bob');
  annToken = mobileTokenFor('ann');
  const router = new Router();
  browserRoutes.register(router);
  server = http.createServer(mobileHandler((ctx, req, res, url) => router.handle(ctx, req, res, url), (_req, res) => res.end()));
  server.on(
    'upgrade',
    mobileUpgrade((_req, socket, _head, url, ctx) => {
      liveViews.push({ path: url.pathname + url.search, person: ctx.person });
      socket.end('HTTP/1.1 418 Teapot\r\ncontent-length: 0\r\n\r\n');
    }),
  );
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`;
});

after(() => {
  server?.close();
  fs.rmSync(TMP, { recursive: true, force: true });
});

const call = async (p: string, method = 'GET', body?: unknown, token: string | null = bobToken) => {
  const r = await fetch(`${base}${p}`, {
    method,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
  });
  return { status: r.status, body: (await r.json().catch(() => ({}))) as Record<string, unknown> };
};

const LOGIN = { site: 'example.com', cookies: [{ name: 'sid', value: 'v', domain: '.example.com', path: '/', secure: true, httpOnly: true }], storage: [] };

test('the phone reads the server browser status (its own profiles only)', async () => {
  const r = await call('/api/browser');
  assert.equal(r.status, 200);
  assert.equal(r.body.enabled, false, 'TASKDESK_BROWSER=off');
  assert.deepEqual(r.body.profiles, []);
});

test('the phone cannot import a login (only the Mac can)', async () => {
  assert.equal((await call('/api/browser/default/import', 'POST', LOGIN)).status, 404);
  assert.equal((await call('/api/browser/ann/import', 'POST', LOGIN)).status, 404);
});

test('the phone gets a live view ticket for its own profile only', async () => {
  const other = await call('/api/browser/ticket', 'POST', { profile: 'ann' });
  assert.equal(other.status, 403);
  assert.match(String(other.body.error), /owner/);
  // Its own profile: through the allowlist to the route (which answers 404 only because the browser is off here).
  const own = await call('/api/browser/ticket', 'POST', { profile: 'default', url: 'https://admin.google.com' });
  assert.equal(own.status, 404);
  assert.match(String(own.body.error), /server browser is off/);
  assert.equal((await call('/api/browser/ticket', 'POST', { profile: 'default' }, null)).status, 401);
});

/** Opens a WebSocket to the phone listener; resolves with the HTTP status of the refused (or handed-on) upgrade. */
const upgrade = (p: string, headers: Record<string, string>) =>
  new Promise<number>((resolve) => {
    const ws = new WebSocket(`${base.replace('http', 'ws')}${p}`, { headers });
    ws.on('unexpected-response', (_req, res) => {
      resolve(res.statusCode ?? 0);
      ws.terminate();
    });
    ws.on('error', () => resolve(0));
    ws.on('open', () => (ws.close(), resolve(101)));
  });

test("the live view WebSocket: the person's token and own profile, then the ticket check", async () => {
  liveViews.length = 0;
  const bob = { authorization: `Bearer ${bobToken}` };
  assert.equal(await upgrade('/browser/bob?ticket=t1', bob), 418, 'handed on to the live view');
  assert.deepEqual(liveViews, [{ path: '/browser/bob?ticket=t1', person: 'bob' }]);
  assert.equal(await upgrade('/browser/ann?ticket=t2', bob), 403, "another person's browser");
  assert.equal(await upgrade('/browser/ann?ticket=t3', { authorization: `Bearer ${annToken}` }), 418, 'ann may watch her own');
  assert.equal(await upgrade('/browser/bob?ticket=t4', {}), 401, 'no token');
  assert.equal(await upgrade('/browser/bob?ticket=t5', { authorization: `Bearer ${'x'.repeat(43)}` }), 401, 'wrong token');
  assert.equal(await upgrade('/browser/bob?ticket=t6', { ...bob, origin: 'https://evil.example' }), 404, 'a web page');
  assert.equal(await upgrade('/ws', bob), 404, "the app's live updates stay off the phone");
  assert.equal(await upgrade('/pty/x', bob), 404, 'terminals stay off the phone');
  assert.equal(await upgrade('/browser/bob/x?ticket=t7', bob), 404);
  assert.equal(liveViews.length, 2);
});

test('the rest of the server browser stays off the phone', async () => {
  assert.equal((await call('/api/browser/default/ticket', 'POST', {})).status, 404, 'no other ticket path');
  assert.equal((await call('/api/browser/default/import')).status, 404, 'import is POST only');
  assert.equal((await call('/api/browser/default/import/x', 'POST', LOGIN)).status, 404);
  // Taskdesk Chrome from the phone reaches the route (409 here: Bob has no connected Mac); its settings stay on the computer.
  assert.equal((await call('/api/macbrowser')).status, 409);
  assert.equal((await call('/api/macbrowser/settings', 'POST', { server: 'https://evil.example' })).status, 404);
});
