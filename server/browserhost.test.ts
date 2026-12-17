// The browser host with a real Chrome/Chromium (skipped when none is installed): Chrome started through the host keeps
// running when the service's connection ends (a service restart), the next connection adopts it with its tabs and
// page state, a late answer to the old connection never reaches the new one, and "stop" ends Chrome.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { until } from './testuntil.ts';
import type { ServerBrowser as ServerBrowserT } from './browser.ts';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'td-browserhost-test-'));
process.env.TASKDESK_DATA = path.join(TMP, 'data');
const SOCK = path.join(TMP, 'host.sock');
process.env.TASKDESK_BROWSER_HOST_SOCKET = SOCK;
const { ServerBrowser, findChrome, hostUp } = await import('./browser.ts');
const { Browser, startHost } = await import('./browserhost.ts');

const BIN = findChrome();
const skip = BIN ? false : 'no Chrome or Chromium on this machine';
const site = http.createServer((_req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><title>Kept page</title><p>kept</p>'));
let pageUrl = '';
let host: ReturnType<typeof startHost> | null = null;
const open: ServerBrowserT[] = [];

after(async () => {
  for (const b of open) await b.stop().catch(() => {});
  if (host) await Promise.all([...host.browsers.values()].map((b) => b.stop()));
  host?.server.close();
  site.close();
  fs.rmSync(TMP, { recursive: true, force: true });
});

const make = () => {
  const b = new ServerBrowser({ name: 'kept', bin: BIN!, dir: path.join(TMP, 'profile'), sandbox: false, headless: true, host: SOCK, xvfb: null });
  open.push(b);
  return b;
};

test('a service restart keeps Chrome, its tab and the page state', { skip, timeout: 90_000 }, async () => {
  await new Promise<void>((r) => site.listen(0, '127.0.0.1', () => r()));
  pageUrl = `http://127.0.0.1:${(site.address() as { port: number }).port}/`;
  host = startHost(SOCK);
  if (!host.server.listening) await new Promise<void>((r) => host!.server.once('listening', r));
  assert.equal(await hostUp(SOCK), true);

  // First "service": opens a page and leaves state in it (session storage is lost when Chrome restarts).
  const a = make();
  const m1 = await a.start();
  assert.ok(m1, `first start failed: ${a.error}`);
  assert.equal(a.adopted, false);
  const c1 = await m1.caller();
  const { targetId } = await c1.cdp.call<{ targetId: string }>('Target.createTarget', { url: pageUrl });
  const { sessionId } = await c1.cdp.call<{ sessionId: string }>('Target.attachToTarget', { targetId, flatten: true });
  // Wait until the navigation to pageUrl has committed and finished loading: a fixed sleep flakes on busy CI when
  // Chrome is still on about:blank (sessionStorage throws or is wiped once pageUrl commits).
  let lastState: unknown;
  await until(
    'page to finish loading',
    async () => {
      const ready = await c1.cdp
        .call<{ result?: { value?: unknown } }>('Runtime.evaluate', { expression: 'location.href + "|" + document.readyState', returnByValue: true }, sessionId)
        .catch(() => null);
      lastState = ready?.result?.value;
      return lastState === `${pageUrl}|complete`;
    },
    30_000,
    { poll: 50, detail: () => `last state: ${String(lastState)}` },
  );
  const written = await c1.cdp.call<{ result?: { value?: string }; exceptionDetails?: unknown }>(
    'Runtime.evaluate',
    { expression: 'sessionStorage.setItem("code", "481516"); sessionStorage.getItem("code")', returnByValue: true },
    sessionId,
  );
  assert.equal(written.exceptionDetails, undefined, 'setting sessionStorage must succeed');
  assert.equal(written.result?.value, '481516', 'page state written before restart');
  const pid = host.browsers.get('kept')!.proc!.pid;
  // An answer still on its way when the service goes: it must not reach the next connection.
  void c1.cdp.call('Runtime.evaluate', { expression: 'new Promise(r => setTimeout(() => r(1), 1500))', awaitPromise: true }, sessionId).catch(() => {});
  await a.stop(); // the service restarts: only its connection ends

  assert.equal(host.browsers.get('kept')!.alive(), true, 'Chrome must keep running');

  // Second "service": adopts the same Chrome.
  const b = make();
  const m2 = await b.start();
  assert.ok(m2, `second start failed: ${b.error}`);
  assert.equal(b.adopted, true);
  assert.equal(host.browsers.get('kept')!.proc!.pid, pid, 'same Chrome process');
  const c2 = await m2.caller();
  const { targetInfos } = await c2.cdp.call<{ targetInfos: { targetId: string; url: string; type: string }[] }>('Target.getTargets');
  assert.ok(targetInfos.some((t) => t.targetId === targetId && t.url === pageUrl), 'the tab is still open');
  const s2 = await c2.cdp.call<{ sessionId: string }>('Target.attachToTarget', { targetId, flatten: true });
  const r = await c2.cdp.call<{ result: { value: string } }>('Runtime.evaluate', { expression: 'sessionStorage.getItem("code")', returnByValue: true }, s2.sessionId);
  assert.equal(r.result.value, '481516', 'page state survives');
  // The old connection's late answer (1.5 s) comes and goes without confusing this one.
  // allow: let the deliberately delayed CDP reply arrive after the service connection has closed
  await new Promise((r2) => setTimeout(r2, 1_800));
  const v = await c2.cdp.call<{ product: string }>('Browser.getVersion');
  assert.match(v.product, /Chrome|Chromium/);
  c2.client.close();
  await b.stop();
});

test('stop through the host ends Chrome; the next start is a fresh one', { skip, timeout: 60_000 }, async () => {
  assert.ok(host);
  await host.browsers.get('kept')!.stop();
  assert.equal(host.browsers.get('kept')!.alive(), false);
  const c = make();
  const m = await c.start();
  assert.ok(m, `start after stop failed: ${c.error}`);
  assert.equal(c.adopted, false);
  await c.stop();
});

// Two overlapping starts of one profile launch one process (a Node process stands in for Chrome, no Xvfb needed).
test('overlapping starts for one profile launch once and adopt once', async (t) => {
  const browser = new Browser('overlap');
  t.after(() => browser.proc?.kill('SIGKILL'));
  const req = { op: 'ensure' as const, name: 'overlap', dir: path.join(TMP, 'overlap'), xvfb: path.join(TMP, 'missing-xvfb'), bin: process.execPath, args: ['-e', 'setTimeout(() => {}, 30000)'] };
  const [first, second] = await Promise.all([browser.ensure(req), browser.ensure(req)]);
  assert.deepEqual([first.adopted, second.adopted], [false, true]);
});

// Host and service as processes of their own. A script stands in for Chrome: it writes its flags down and ends with the host.
test('a host that started again by itself: Chrome gets the port of its new local proxy', async (t) => {
  const bin = path.join(TMP, 'chrome'), flags = path.join(TMP, 'flags'), sock = path.join(TMP, 'again.sock');
  fs.writeFileSync(bin, `#!/bin/sh\n[ "$1" = --version ] || echo "$@" > '${flags}'\nexec cat <&3\n`, { mode: 0o755 });
  const env = { ...process.env, TASKDESK_BROWSER_HOST_SOCKET: sock, TASKDESK_BROWSER_BIN: bin, TASKDESK_BROWSER_HEADLESS: '1', TASKDESK_BROWSER_PROXY: 'http://127.0.0.1:9' };
  const run = (...args: string[]) => {
    const p = spawn(process.execPath, args, { cwd: import.meta.dirname, env, stdio: 'ignore' });
    t.after(() => p.kill('SIGKILL'));
    return p;
  };
  const started = () => until('Chrome', () => fs.existsSync(flags) && fs.readFileSync(flags, 'utf8'), 60_000);
  const host = run('browserhost.ts');
  await until('the host', () => hostUp(sock));
  run('-e', "import('./browser.ts').then((b) => b.startBrowsers())");
  await started();
  host.kill('SIGKILL');
  fs.rmSync(flags);
  run('browserhost.ts');
  const port = Number(/--proxy-server=http:\/\/127\.0\.0\.1:(\d+)/.exec(await started())![1]);
  await new Promise((resolve, reject) => net.connect(port, '127.0.0.1').once('connect', resolve).once('error', reject));
});
