const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { runInNewContext } = require('node:vm');
const c = require('./connect.cjs');

test('backoff doubles from 1 s and stops at 15 s', () => {
  const mid = () => 0.5; // no jitter
  assert.deepEqual([0, 1, 2, 3, 4, 5, 9].map((a) => c.backoff(a, mid)), [1000, 2000, 4000, 8000, 15000, 15000, 15000]);
  assert.equal(c.backoff(0, () => 0), 800);
  assert.equal(c.backoff(0, () => 1), 1200);
});

test('reason: local service starting, remote offline or unreachable, server error', () => {
  assert.deepEqual(c.reasonOf({ url: 'http://127.0.0.1:5270', online: false }), { kind: 'starting' });
  assert.deepEqual(c.reasonOf({ url: 'https://taskdesk.example.com', online: false }), { kind: 'offline' });
  assert.deepEqual(c.reasonOf({ url: 'https://taskdesk.example.com', online: true }), { kind: 'unreachable' });
  assert.deepEqual(c.reasonOf({ url: 'https://taskdesk.example.com', online: true, status: 502 }), { kind: 'error', status: 502 });
});

test('page state names the host for a remote server only', () => {
  const remote = c.pageState({ url: 'https://taskdesk.example.com', reason: { kind: 'offline' }, nextAt: 5, attempt: 2 });
  assert.equal(remote.title, 'You are offline');
  assert.equal(remote.host, 'taskdesk.example.com');
  assert.equal(remote.local, false);
  assert.equal(remote.attempt, 2);
  const local = c.pageState({ url: 'http://127.0.0.1:5270', reason: { kind: 'starting' } });
  assert.equal(local.local, true);
  assert.match(c.pageState({ url: 'http://x', reason: { kind: 'error', status: 503 } }).body, /HTTP 503/);
});

test('offline page is a data URL with a Retry button that goes to the retry address', () => {
  const page = decodeURIComponent(c.offlinePage(c.pageState({ url: 'http://127.0.0.1:5270', reason: { kind: 'starting' } })).split(',')[1]);
  assert.match(page, /Retry now/);
  assert.ok(page.includes(JSON.stringify(c.RETRY_URL)));
  assert.match(page, /window\.tdState/);
});

// Electron keeps the start page's drag region after the window loads the app until the app's page reports its own
// (reproduced on Electron 45: after a page that is one drag region, a page without one gets no clicks at all). So the
// start page drags by its top strip only: whatever stays of it can never cover the app's buttons (#1438).
test('the start page moves the window by its top strip only, never by the whole page', () => {
  for (const kind of ['connecting', 'starting', 'offline', 'noservice']) {
    const page = decodeURIComponent(c.offlinePage(c.pageState({ url: 'http://127.0.0.1:5270', reason: { kind }, mac: true })).split(',')[1]);
    const css = /<style>([\s\S]*?)<\/style>/.exec(page)[1].replace(/\/\*[\s\S]*?\*\//g, '');
    const drags = [...css.matchAll(/([^{}]+)\{([^}]*-webkit-app-region:\s*drag[^}]*)\}/g)].map((m) => [m[1].trim(), m[2]]);
    assert.deepEqual(drags.map((d) => d[0]), ['.drag'], `${kind}: one drag rule, on the strip`);
    assert.match(drags[0][1], /position:\s*fixed/);
    assert.match(drags[0][1], /height:\s*44px/);
    assert.ok(page.includes('<div class="drag"></div>'));
  }
});

test('offline page state cannot break out of the script', () => {
  const page = decodeURIComponent(c.offlinePage({ kind: 'x', title: '</script><b>', body: '', host: '', local: false, nextAt: null, attempt: 0 }).split(',')[1]);
  assert.ok(!page.includes('</script><b>'));
});

test('outside the Mac: no local service to wait for, the page asks for the server address', () => {
  const s = c.pageState({ url: 'http://127.0.0.1:5270', reason: { kind: 'starting' }, mac: false });
  assert.equal(s.kind, 'noservice');
  assert.equal(s.ask, true);
  assert.match(s.title, /server/);
  // The invite link the server's setup gave is the only way in (docs/deploy.md); no address as the example.
  assert.match(s.body, /invite link/);
  assert.doesNotMatch(s.body, /ts\.net|Tailscale|https:\/\//);
  const page = decodeURIComponent(c.offlinePage(s).split(',')[1]);
  assert.ok(page.includes(JSON.stringify(c.SERVER_URL)));
  // A server address saved before (no Taskdesk network entry) that does not answer keeps the field too: paste an invite link.
  const remote = c.pageState({ url: 'https://taskdesk.example.com', reason: { kind: 'unreachable' }, mac: false });
  assert.equal(remote.kind, 'unreachable');
  assert.equal(remote.ask, true);
  assert.equal(remote.server, 'https://taskdesk.example.com');
  // The Mac never asks (install.sh sets the address).
  assert.equal(c.pageState({ url: 'http://127.0.0.1:5270', reason: { kind: 'starting' } }).ask, false);
});

test('Add Server…: every computer, the Mac too, gets the address field and a Cancel', () => {
  for (const mac of [true, false]) {
    const s = c.pageState({ url: 'https://taskdesk.example.com', reason: { kind: 'starting' }, mac, changing: true });
    assert.equal(s.kind, 'noservice');
    assert.equal(s.ask, true);
    assert.equal(s.cancel, true);
    assert.equal(s.server, 'https://taskdesk.example.com');
    const page = decodeURIComponent(c.offlinePage(s).split(',')[1]);
    assert.ok(page.includes('id="c"') && page.includes('Cancel'));
  }
  // The normal start page has no Cancel.
  assert.equal(c.pageState({ url: 'http://127.0.0.1:5270', reason: { kind: 'starting' }, mac: false }).cancel, false);
});

test('a server on the Taskdesk network: never "starting", names the server, not the proxy', () => {
  const mesh = { control: 'https://mesh.example.com', target: 'taskdesk.mesh.internal:80', port: 31234 };
  const url = 'http://127.0.0.1:31234';
  assert.deepEqual(c.reasonOf({ url, online: true, mesh: true }), { kind: 'unreachable' });
  assert.deepEqual(c.reasonOf({ url, online: false, mesh: true }), { kind: 'offline' });
  const s = c.pageState({ url, reason: { kind: 'unreachable' }, mac: false, mesh });
  assert.equal(s.kind, 'meshdown');
  assert.doesNotMatch(s.body, /Tailscale/);
  assert.equal(s.host, 'taskdesk.mesh.internal');
  assert.equal(s.local, false);
  assert.equal(s.mesh, true);
  // The Mac shows the field only when asked (Add Server…, an invite link).
  assert.equal(c.pageState({ url, reason: { kind: 'starting' }, mac: true }).ask, false);
  assert.equal(c.pageState({ url, reason: { kind: 'starting' }, mac: true, ask: true }).ask, true);
  assert.match(c.offlinePage(s), /join%20code|taskdesk%3A%2F%2Fjoin/);
});

test('a server that cannot be reached offers Change server on the page itself', () => {
  const server = 'https://taskdesk.example.com';
  for (const kind of ['unreachable', 'offline', 'error']) assert.equal(c.pageState({ url: server, reason: { kind } }).change, true, kind);
  // The Taskdesk network: the proxy is on this computer, the server is not.
  const mesh = { control: 'https://192-0-2-1.sslip.io', target: 'taskdesk.mesh.internal:80', port: 40000 };
  assert.equal(c.pageState({ url: 'http://127.0.0.1:40000', reason: { kind: 'unreachable' }, mesh }).change, true);
  // Not while it connects or joins, not for this Mac's own service, and not where the address field already shows.
  assert.equal(c.pageState({ url: server, reason: { kind: 'connecting' } }).change, false);
  assert.equal(c.pageState({ url: server, reason: { kind: 'joining' } }).change, false);
  assert.equal(c.pageState({ url: 'http://127.0.0.1:5270', reason: { kind: 'starting' } }).change, false);
  assert.equal(c.pageState({ url: server, reason: { kind: 'unreachable' }, mac: false }).change, false);
  assert.equal(c.pageState({ url: server, reason: { kind: 'starting' }, changing: true }).change, false);
  // The page has the button and its key, and it leads to the address field.
  const html = decodeURIComponent(c.offlinePage(c.pageState({ url: server, reason: { kind: 'unreachable' } })));
  assert.match(html, /Change server<kbd>S<\/kbd>/);
  assert.ok(html.includes(c.CHANGE_URL));
});

test('the network check turns a Wi-Fi without internet into offline, and names the checks', () => {
  const net = require('./netcheck.cjs').reportOf({ network: true, dns: false, internet: false, ping: false, server: false });
  const s = c.pageState({ url: 'https://taskdesk.example.com', reason: { kind: 'unreachable', net } });
  assert.equal(s.kind, 'offline');
  assert.equal(s.title, 'No internet');
  assert.equal(s.checks.length, 5);
  const up = require('./netcheck.cjs').reportOf({ network: true, dns: true, internet: true, ping: true, server: false });
  assert.equal(c.pageState({ url: 'https://x.example.com', reason: { kind: 'offline', net: up } }).kind, 'unreachable');
});

test('Add Server…: Cancel loads the server again although no retry waits', () => {
  assert.equal(c.mayRetry({ loading: false, waiting: false, changing: true }), true);
  assert.equal(c.mayRetry({ loading: false, waiting: true, changing: false }), true);
  assert.equal(c.mayRetry({ loading: false, waiting: false, changing: false }), false);
  assert.equal(c.mayRetry({ loading: true, waiting: true, changing: true }), false);
});

test('the app’s own service: Linux waits for it and offers a server as the second choice', () => {
  const linux = c.pageState({ url: 'http://127.0.0.1:5270', reason: { kind: 'starting' }, mac: false, selfService: true, attempt: 5 });
  assert.equal(linux.kind, 'starting');
  assert.equal(linux.ask, false);
  assert.equal(linux.server2, true);
  // Without a service of its own the Linux app asks for the address, as before.
  const client = c.pageState({ url: 'http://127.0.0.1:5270', reason: { kind: 'starting' }, mac: false });
  assert.equal(client.kind, 'noservice');
  assert.equal(client.ask, true);
  assert.equal(client.server2, false);
  // Add Server… still asks, with its Cancel.
  const changing = c.pageState({ url: 'http://127.0.0.1:5270', reason: { kind: 'starting' }, mac: true, selfService: true, changing: true });
  assert.equal(changing.kind, 'noservice');
  assert.equal(changing.server2, false);
  assert.match(decodeURIComponent(c.offlinePage(linux)), /Connect to a server instead/);
});

test('the app\'s own service starting: a calm start screen first, help and the server offer only after about 30 s', () => {
  const early = c.pageState({ url: 'http://127.0.0.1:5270', reason: { kind: 'starting' }, selfService: true, attempt: 1 });
  assert.equal(early.calm, true);
  assert.equal(early.server2, false);
  assert.equal(early.body, 'The Taskdesk service on this computer is starting. The first start can take up to a minute.');
  const late = c.pageState({ url: 'http://127.0.0.1:5270', reason: { kind: 'starting' }, selfService: true, attempt: 5 });
  assert.equal(late.calm, false);
  assert.equal(late.server2, true);
  assert.match(late.body, /not up yet/);
  // Add Server… and a Mac's install.sh service (no selfService) keep the old page.
  assert.equal(c.pageState({ url: 'http://127.0.0.1:5270', reason: { kind: 'starting' }, selfService: true, changing: true, attempt: 1 }).calm, false);
  assert.equal(c.pageState({ url: 'http://127.0.0.1:5270', reason: { kind: 'starting' }, attempt: 1 }).calm, false);
  const page = decodeURIComponent(c.offlinePage(early).split(',')[1]);
  assert.match(page, /Starting…/);
});

test('a load that hangs gives the start page back after 10 s, later tries wait longer, at most 30 s', () => {
  assert.deepEqual([0, 1, 2, 3, 5, 9].map(c.loadTimeout), [10_000, 10_000, 15_000, 20_000, 30_000, 30_000]);
  assert.equal(c.MESH_WAIT_MS, 10_000);
});

test('the start page recovers after a service swap, even after a manual retry (#1423)', async (t) => {
  // Exercise the main-process retry loop without launching Electron or touching launchd.
  const main = fs.readFileSync(path.join(__dirname, 'main.cjs'), 'utf8');
  const retryLoop = ['scheduleRetry', 'stopWatchStart', 'withTimeout', 'load', 'retryNow'].map((name) => {
    const fn = main.match(new RegExp(`^(?:async )?function ${name}\\([\\s\\S]*?^}`, 'm'));
    assert.ok(fn, `main.cjs defines ${name}`);
    return fn[0];
  }).join('\n');

  for (const manual of [false, true]) {
    await t.test(manual ? 'manual retry while the service is down' : 'automatic recovery', async () => {
      const url = 'http://127.0.0.1:5270';
      const pages = [];
      const timers = new Set();
      const watchers = new Set();
      let up = false;
      let requests = 0;
      const loop = runInNewContext(`
        let attempt = 0, retryTimer = null, startWatch = null, lastKickstart = 0;
        let loading = false, changingServer = false, showingOffline = false;
        ${retryLoop}
        ({ load, retryNow, waiting: () => Boolean(retryTimer) })
      `, {
        connect: c, URL: url, MAC: true, SELF_SERVICE: true, MESH: null,
        PROBE_MS: 6000, setupOpen: false, demoOpen: false, joining: false, meshNode: null, local: null,
        process: { platform: 'darwin' }, AbortSignal, net: { isOnline: () => true },
        win: { loadURL: async (address) => pages.push(address) }, showOffline: (page) => pages.push(page.title),
        ensureMesh: async () => {}, verifyLocalOwner: () => true, meshHeaders: () => ({}),
        takeOpen: () => null, watch: { withTask: (address) => address },
        fetch: async () => {
          requests++;
          if (!up) throw new Error('service is down');
          return { ok: true };
        },
        checkServiceVersion: async () => {},
        setTimeout: (fn) => (timers.add(fn), fn), clearTimeout: (fn) => timers.delete(fn),
        setInterval: (fn) => (watchers.add(fn), fn), clearInterval: (fn) => watchers.delete(fn),
      });
      const settle = () => new Promise((resolve) => setImmediate(resolve));
      await loop.load();
      assert.deepEqual(pages, ['Starting Taskdesk…']);
      assert.equal(watchers.size, 1);
      await [...watchers][0]();
      assert.deepEqual(pages, ['Starting Taskdesk…'], 'a failed background probe keeps the start page');
      if (manual) {
        const before = requests;
        loop.retryNow();
        await settle();
        assert.equal(requests, before + 1);
        assert.deepEqual(pages, ['Starting Taskdesk…', 'Starting Taskdesk…']);
        assert.equal(watchers.size, 1, 'manual retry re-arms the background probe');
      }
      up = true;
      await [...watchers][0]();
      await settle();
      assert.equal(pages.at(-1), url, 'the background probe opens the service page');
      assert.equal(watchers.size, 0);
      assert.equal(timers.size, 0);
      assert.equal(loop.waiting(), false);
    });
  }
});

test('after the page loaded: blank → load again, never reached the server → start page, live → done', () => {
  // Still starting: wait.
  assert.equal(c.afterLoad({ drawn: 0, live: false, elapsed: 2000 }), 'wait');
  assert.equal(c.afterLoad({ drawn: 1, live: false, elapsed: 5000 }), 'wait');
  // Drew nothing for 10 s (a script that failed to load): load again.
  assert.equal(c.afterLoad({ drawn: 0, live: false, elapsed: c.DRAW_MS }), 'reload');
  // Drew its frame but the live connection never opened (no internet at start): the start page full screen.
  assert.equal(c.afterLoad({ drawn: 1, live: false, elapsed: c.LIVE_MS }), 'offline');
  // Reached the server once: a later outage is the bottom bar's, never the full-screen page.
  assert.equal(c.afterLoad({ drawn: 1, live: true, elapsed: 30_000 }), 'done');
  assert.equal(c.afterLoad({ drawn: 0, live: true, elapsed: 30_000 }), 'done');
  // The watch ends after a minute.
  assert.equal(c.afterLoad({ drawn: 1, live: false, elapsed: c.WATCH_MS }), 'done');
  // The page did not answer at all (executeJavaScript failed): treat as not drawn.
  assert.equal(c.afterLoad({ elapsed: c.DRAW_MS }), 'reload');
});

test('the network check runs for a server elsewhere, and for the Taskdesk network proxy’s gateway errors', () => {
  assert.equal(c.wantsNetCheck({ kind: 'offline' }), true);
  assert.equal(c.wantsNetCheck({ kind: 'unreachable' }), true);
  assert.equal(c.wantsNetCheck({ kind: 'starting' }), false);
  assert.equal(c.wantsNetCheck({ kind: 'error', status: 502 }), false);
  assert.equal(c.wantsNetCheck({ kind: 'error', status: 502 }, true), true);
  assert.equal(c.wantsNetCheck({ kind: 'error', status: 500 }, true), false);
});

test('a 502 of the Taskdesk network proxy with no internet says offline, not "the server has a problem"', () => {
  const mesh = { target: 'taskdesk.mesh.internal:80' };
  const url = 'http://127.0.0.1:41234';
  const offline = { verdict: 'nointernet', title: 'No internet', hint: 'You are on a network, but it does not reach the internet.', checks: [] };
  const s = c.pageState({ url, reason: { kind: 'error', status: 502, net: offline }, mesh });
  assert.equal(s.kind, 'offline');
  assert.equal(s.title, 'No internet');
  assert.match(s.body, /connects again by itself/);
  const server = { verdict: 'server', title: 'The server does not answer', hint: 'There is no route to it.', checks: [] };
  const down = c.pageState({ url, reason: { kind: 'error', status: 502, net: server }, mesh });
  assert.equal(down.kind, 'meshdown');
  assert.equal(down.title, 'The server does not answer');
  // A real server error (not the proxy's gateway error) stays one.
  assert.equal(c.pageState({ url: 'https://taskdesk.example.com', reason: { kind: 'error', status: 500 } }).kind, 'error');
});

test('a join does not warn about a macOS local network alert: nothing in the join asks for it any more (#1307)', () => {
  for (const mac of [true, false]) {
    const s = c.pageState({ url: 'http://127.0.0.1:5270', reason: { kind: 'joining' }, mac });
    assert.match(s.body, /^This computer is connecting/);
    assert.ok(!s.body.includes('local network'));
  }
  assert.equal(c.LAN_NOTE, undefined);
});

test('the start page and the install page draw their text in the first frame (the window shows on it, #1284)', () => {
  const pages = [
    decodeURIComponent(c.offlinePage(c.pageState({ url: 'http://127.0.0.1:5270', reason: { kind: 'starting' }, selfService: true })).split(',')[1]),
    decodeURIComponent(require('./install.cjs').installPage(require('./install.cjs').installState()).split(',')[1]),
  ];
  for (const page of pages) {
    const card = /\.card \{([^}]*)\}/.exec(page)[1];
    assert.doesNotMatch(card, /opacity:\s*0/);
    const kf = /@keyframes in \{(.*)\}\s*\}/.exec(page)?.[1] || '';
    assert.doesNotMatch(kf, /opacity/);
  }
});

test('the app\'s own starting service is looked at every second, a server never (#1284)', () => {
  assert.equal(c.START_WATCH_MS, 1000);
  assert.equal(c.watchesStart(c.reasonOf({ url: 'http://127.0.0.1:5270', online: true })), true);
  assert.equal(c.watchesStart(c.reasonOf({ url: 'http://127.0.0.1:41234', online: true, mesh: true })), false);
  assert.equal(c.watchesStart(c.reasonOf({ url: 'https://taskdesk.example.com', online: true })), false);
  assert.equal(c.watchesStart({ kind: 'error', status: 502 }), false);
  assert.equal(c.watchesStart(null), false);
});

test('start page actions: setting, changing the server and the local window only from the app’s own page', () => {
  const set = `${c.SERVER_URL}?url=${encodeURIComponent('https://other.example')}`;
  const join = `${c.SERVER_URL}?url=${encodeURIComponent('taskdesk://join?c=x')}`;
  assert.equal(c.pageAction(set, true), 'server');
  assert.equal(c.pageAction(c.CHANGE_URL, true), 'change');
  assert.equal(c.pageAction(c.SETUP_URL, true), 'setup');
  // A server's page (or a script on it) navigating the main window there does nothing.
  for (const url of [set, join, c.CHANGE_URL, c.SETUP_URL, 'taskdesk-setup://other']) assert.equal(c.pageAction(url, false), 'ignore', url);
  // Retry is harmless from any page; other links are not these actions.
  assert.equal(c.pageAction(c.RETRY_URL, false), 'retry');
  assert.equal(c.pageAction('https://example.com/', false), null);
  assert.equal(c.pageAction('https://example.com/', true), null);
});

test('the demo: Try the demo (D) and Leave the demo are the app’s own actions, never a server page’s', () => {
  assert.equal(c.pageAction(c.DEMO_URL, true), 'demo');
  assert.equal(c.pageAction(c.DEMO_LEAVE_URL, true), 'leave-demo');
  for (const url of [c.DEMO_URL, c.DEMO_LEAVE_URL, 'taskdesk-demo://other']) assert.equal(c.pageAction(url, false), 'ignore', url);
  // The same two addresses as the web's demo page and the welcome tour's first screen (web/demolink.ts).
  const web = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'web', 'demolink.ts'), 'utf8');
  assert.ok(web.includes(`'${c.DEMO_URL}'`) && web.includes(`'${c.DEMO_LEAVE_URL}'`));
  // The start page offers it only where the app has the demo page (main.cjs sets `demo`), and names its key.
  const state = { ...c.pageState({ url: 'http://127.0.0.1:9', reason: { kind: 'noservice' }, mac: false }), demo: true };
  const page = decodeURIComponent(c.offlinePage(state).split(',')[1]);
  assert.match(page, /Try the demo<kbd>D<\/kbd>/);
  assert.match(page, /s\.ask && s\.demo && e\.key === 'd'/);
  assert.match(page, /\$\('dm'\)\.hidden = !\(s\.ask && s\.demo\)/);
});

test('no start page text sends the person to Tailscale or another way in (the Taskdesk network is the one way)', () => {
  for (const kind of ['connecting', 'starting', 'noservice', 'meshdown', 'joining', 'offline', 'unreachable', 'error']) {
    const s = c.pageState({ url: 'https://taskdesk.example.com', reason: { kind }, mac: false });
    assert.doesNotMatch(`${s.title} ${s.body}`, /Tailscale|tailnet/i, kind);
  }
});
