// The Mac side of "Send login to server" and of the shared Mac browser. The end-to-end test runs two throwaway headless
// Chromiums: one as the Mac's Taskdesk Chrome, one as the server browser (skipped when no Chrome/Chromium is installed).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'td-macbrowser-test-'));
process.env.TASKDESK_DATA = path.join(TMP, 'data');
process.env.TASKDESK_CHROME_PROFILE = path.join(TMP, 'mac-profile');
process.env.TASKDESK_MAC_CHROME_HEADLESS = '1';
process.env.TASKDESK_MAC_BROWSER_SOCKET = path.join(TMP, 'mac.sock');

const { findChrome, ServerBrowser, importLogin, macOnline } = await import('./browser.ts');
const mb = await import('./macbrowser.ts');
const BIN = findChrome();
if (BIN) process.env.TASKDESK_MAC_CHROME = BIN;
const skip = BIN ? false : 'no Chrome or Chromium on this machine';

/** Chrome processes still running on a folder under TMP (every Chrome helper has --user-data-dir on its command line). */
function chromesIn(dir: string): number[] {
  try {
    return execFileSync('pgrep', ['-f', dir], { encoding: 'utf8' })
      .split('\n')
      .map(Number)
      .filter((pid) => pid && pid !== process.pid);
  } catch {
    return []; // pgrep exits 1 when nothing matches
  }
}

// closeChrome() and ServerBrowser.stop() wait for Chrome's main process only. Its helpers (network service, storage,
// GPU) can outlive it by a moment and still write into the profile (Default/Cookies-journal, Local Storage, ...);
// removing the folder meanwhile fails with ENOTEMPTY. So: wait until no Chrome uses TMP any more (SIGKILL after 5 s),
// then remove it, with retries for a file system that is still settling.
after(async () => {
  await mb.closeChrome();
  const end = Date.now() + 15_000;
  let killed = false;
  for (let pids = chromesIn(TMP); pids.length && Date.now() < end; pids = chromesIn(TMP)) {
    if (!killed && Date.now() > end - 10_000) {
      killed = true;
      for (const pid of pids) {
        try {
          process.kill(pid, 'SIGKILL');
        } catch {}
      }
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

test('never the person’s own Chrome profile folder', () => {
  const home = '/Users/someone';
  assert.equal(mb.safeProfileDir(`${home}/Library/Application Support/Google/Chrome`, home), false);
  assert.equal(mb.safeProfileDir(`${home}/Library/Application Support/Google/Chrome/Profile 1`, home), false);
  assert.equal(mb.safeProfileDir(`${home}/.config/google-chrome`, home), false);
  assert.equal(mb.safeProfileDir(`${home}/Library/Application Support/Taskdesk/chrome-profile`, home), true);
  assert.match(mb.profileDir(), /mac-profile$/);
});

test('settings: an https server address and a plain ssh target only', () => {
  assert.equal(mb.serverUrl('td.example.com'), 'https://td.example.com');
  assert.equal(mb.serverUrl('https://td.example.com/some/path'), 'https://td.example.com');
  assert.equal(mb.serverUrl('http://td.example.com'), null);
  assert.equal(mb.sshTarget('taskdesk@myserver'), 'taskdesk@myserver');
  assert.equal(mb.sshTarget('myserver'), 'myserver');
  assert.equal(mb.sshTarget('-oProxyCommand=evil'), null);
  assert.equal(mb.sshTarget('a@b; rm -rf /'), null);
  assert.throws(() => mb.saveConf({ server: 'http://x.example' }), /https/);
  assert.equal(mb.saveConf({ server: 'td.example.com', ssh: 'taskdesk@myserver' }).server, 'https://td.example.com');
});

test('the tunnel: a reverse forward to a Unix socket, to 127.0.0.1 on the Mac, that fails when the forward fails', () => {
  const a = mb.tunnelArgs('taskdesk@myserver', 41234);
  assert.deepEqual(a.slice(-3), ['-R', '/srv/taskdesk/run/mac-chrome.sock:127.0.0.1:41234', 'taskdesk@myserver']);
  assert.ok(a.includes('ExitOnForwardFailure=yes'));
  assert.ok(a.includes('-N'));
  assert.equal(mb.SHARE_MS, 2 * 3600_000);
});

test('server side: a socket left over from an ended tunnel is removed, so the next share can bind; other files stay', async () => {
  const sock = process.env.TASKDESK_MAC_BROWSER_SOCKET!;
  // A process that listens on the socket and dies without cleaning up (like sshd after a dropped tunnel).
  const child = spawn(process.execPath, ['-e', `require('net').createServer().listen(${JSON.stringify(sock)}, () => console.log('up'))`]);
  await new Promise<void>((r) => child.stdout.once('data', () => r()));
  child.kill('SIGKILL');
  await new Promise((r) => child.once('exit', r));
  assert.ok(fs.lstatSync(sock).isSocket());
  assert.equal((await macOnline()).online, false);
  assert.equal(fs.existsSync(sock), false);
  fs.writeFileSync(sock, 'not a socket');
  await new Promise((r) => setTimeout(r, 5_100)); // past the 5 s cache
  assert.equal((await macOnline()).online, false);
  assert.equal(fs.readFileSync(sock, 'utf8'), 'not a socket');
  fs.rmSync(sock);
});

test('send login to server: the Taskdesk Chrome’s cookies for one site arrive in the server browser, nothing else', { skip }, async () => {
  // "Mac": the Taskdesk Chrome with a few test cookies (as if signed in), on 127.0.0.1 only.
  const port = await mb.openChrome();
  await mb.withBrowser(port, (cdp) =>
    cdp.call('Storage.setCookies', {
      cookies: [
        { name: 'session', value: 'test-session-1', domain: '.td-test.example', path: '/', secure: true, httpOnly: true, expires: Date.now() / 1000 + 3600 },
        { name: 'other', value: 'must-stay', domain: '.other.example', path: '/', secure: true, expires: Date.now() / 1000 + 3600 },
        { name: 'gsid', value: 'must-stay', domain: '.google.com', path: '/', secure: true, expires: Date.now() / 1000 + 3600 },
      ],
    }),
  );
  const sites = await mb.listSites();
  assert.deepEqual(sites.sites.map((s) => s.site).sort(), ['google.com', 'other.example', 'td-test.example']);
  const pv = await mb.preview('td-test.example');
  assert.deepEqual(pv.cookies.map((c) => c.name), ['session']);
  assert.ok(!JSON.stringify(pv).includes('test-session-1'), 'the preview shows names only');
  await assert.rejects(mb.sendToServer('google.com'), /never by handoff/);

  // "Server": the server browser; the request goes to importLogin as the server's API would.
  const server = new ServerBrowser({ name: 'default', bin: BIN!, dir: path.join(TMP, 'server-profile'), sandbox: process.env.CI ? false : undefined });
  const mux = await server.start();
  assert.ok(mux);
  let sentBody = '';
  let sentTo = '';
  const fakeFetch = (async (url: string, init: { body: string }) => {
    sentTo = url;
    sentBody = init.body;
    const r = await importLogin(mux, { ...JSON.parse(init.body), check: false });
    return new Response(JSON.stringify(r), { status: 200 });
  }) as unknown as typeof fetch;
  try {
    const r = await mb.sendToServer('https://app.td-test.example/home', 'default', fakeFetch);
    assert.equal(r.cookies, 1);
    assert.equal(sentTo, 'https://td.example.com/api/browser/default/import');
    assert.ok(!sentBody.includes('must-stay'), 'another site’s cookie left the Mac');
    const c = await mux.caller();
    const { cookies } = await c.cdp.call<{ cookies: { name: string; value: string }[] }>('Storage.getCookies');
    c.client.close();
    assert.deepEqual(cookies.map((x) => x.name), ['session']);
  } finally {
    await server.stop();
  }
});

test('passkeys in the person’s own Chrome: only a named profile, only the listed sites and their subdomains', () => {
  assert.equal(mb.chromeProfileName('Profile 2'), 'Profile 2');
  assert.equal(mb.chromeProfileName('Default'), 'Default');
  assert.equal(mb.chromeProfileName('../Chrome'), null);
  assert.equal(mb.chromeProfileName('Profile 2 --remote-debugging-port=1'), null);
  assert.throws(() => mb.saveConf({ passkeyProfile: 'x --y' }), /Chrome profile/);
  assert.throws(() => mb.saveConf({ passkeyRelayPort: 80 }), /Relay port/);
  const c = mb.saveConf({ passkeyProfile: 'Profile 2', passkeySites: ['Acme.de', 'https://app.acmeapp.de/x'] });
  assert.deepEqual(c.passkeySites, ['acme.de', 'acmeapp.de']);
  assert.equal(c.passkeyRelayPort, mb.DEFAULT_RELAY_PORT);
  assert.equal(mb.ownPasskeyProfile('login.acme.de'), 'Profile 2');
  assert.equal(mb.ownPasskeyProfile('acme.de'), 'Profile 2');
  assert.equal(mb.ownPasskeyProfile('notacme.de'), null);
  assert.equal(mb.ownPasskeyProfile('acme.de.evil.example'), null);
  assert.equal(mb.ownPasskeyProfile('acmeapp.de'), 'Profile 2');
  assert.equal(mb.ownPasskeyProfile('example.com'), null);
  assert.equal(mb.ownPasskeyProfile('app.acmeapp.de'), 'Profile 2');
  mb.saveConf({ passkeyProfile: '', passkeySites: [] });
  assert.equal(mb.ownPasskeyProfile('login.acme.de'), null);
});

test('Send login goes to the server set here, else the one the desktop app shows (on the Taskdesk network with the proxy secret)', async () => {
  const conf = { server: '', ssh: '', passkeyProfile: '', passkeySites: [], passkeyRelayPort: 5711 };
  const secret = (s: string): Record<string, string> => (s === 'http://127.0.0.1:31000' ? { 'X-Taskdesk-Net': 'ab'.repeat(16) } : {});
  assert.deepEqual(mb.sendTarget(conf, 'http://127.0.0.1:31000', secret), { server: 'http://127.0.0.1:31000', headers: { 'X-Taskdesk-Net': 'ab'.repeat(16) } });
  assert.deepEqual(mb.sendTarget(conf, 'https://td.example.com', secret), { server: 'https://td.example.com', headers: {} });
  assert.deepEqual(mb.sendTarget({ ...conf, server: 'https://td.example.com' }, 'http://127.0.0.1:31000', secret), { server: 'https://td.example.com', headers: {} }, 'the address set here wins');
  assert.equal(mb.sendTarget(conf, null, secret), null);
  await assert.rejects(mb.sendToServer('td-test.example', 'default', fetch, null), /Connect the desktop app/);
  assert.equal(mb.serverUrl('https://td.example.com/x'), 'https://td.example.com');
  assert.equal(mb.serverUrl('http://td.example.com'), null, 'never plain http over the internet');
});
