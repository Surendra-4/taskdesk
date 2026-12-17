// The Chrome relay over the Taskdesk network (chromerelay.cjs): only the bridge, only from an extension, with the secret.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const net = require('node:net');
const r = require('./chromerelay.cjs');

const EXT = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop';
const SECRET = 'a'.repeat(64);

test('kindOf lets through only the v2 bridge WebSocket and the v2 pair call, only from an extension', () => {
  const ws = { method: 'GET', url: '/chromebridge/v2', headers: { origin: EXT, upgrade: 'websocket' } };
  assert.equal(r.kindOf(ws), 'ws');
  assert.equal(r.kindOf({ method: 'POST', url: '/chromebridge/v2/pair', headers: { origin: EXT } }), 'pair');
  assert.equal(r.kindOf({ ...ws, headers: { origin: 'https://evil.example', upgrade: 'websocket' } }), null, 'a web page');
  assert.equal(r.kindOf({ ...ws, headers: { upgrade: 'websocket' } }), null, 'no Origin');
  assert.equal(r.kindOf({ ...ws, headers: { origin: EXT } }), null, 'no upgrade');
  // Odd paths: never through.
  for (const url of ['/chromebridge?token=x', '/chromebridge', '/chromebridge/v2?token=x', '/chromebridge/v2/', '/chromebridge/v2/../../api/tasks', '//chromebridge/v2', '/CHROMEBRIDGE/v2', '/chromebridge/v2#x', '/chromebridge/v2%2f..', '/ws', '/api/tasks', 'http://evil.example/chromebridge/v2']) {
    assert.equal(r.kindOf({ ...ws, url }), null, url);
  }
  assert.equal(r.kindOf({ method: 'POST', url: '/chromebridge/pair', headers: { origin: EXT } }), null, 'the v1 pair path');
  assert.equal(r.kindOf({ method: 'POST', url: '/chromebridge/v2/pair?x=1', headers: { origin: EXT } }), null);
  assert.equal(r.kindOf({ method: 'GET', url: '/chromebridge/v2/pair', headers: { origin: EXT } }), null);
});

test('forwardHeaders: the proxy\'s Host, the relay\'s own port and the secret; never a cookie, a forged secret or port, or Tailscale-*', () => {
  const h = r.forwardHeaders(['Host', '127.0.0.1:9', 'Origin', EXT, 'Cookie', 'c=1', 'X-Taskdesk-Net', 'forged', 'X-Taskdesk-Chrome-Relay-Port', '1', 'Tailscale-User-Login', 'x@y', 'Upgrade', 'websocket'], '127.0.0.1:31000', SECRET, 41000);
  assert.deepEqual(h, [['Origin', EXT], ['Upgrade', 'websocket'], ['Host', '127.0.0.1:31000'], ['X-Taskdesk-Chrome-Relay-Port', '41000'], ['X-Taskdesk-Net', SECRET]]);
});

test('withRelay names the relay only on the app\'s own /api/chromebridge calls', () => {
  const o = 'http://127.0.0.1:31000';
  assert.deepEqual(r.withRelay({}, `${o}/api/chromebridge/code`, o, 41000), { 'X-Taskdesk-Chrome-Relay': 'ws://127.0.0.1:41000/chromebridge/v2' });
  assert.deepEqual(r.withRelay({}, `${o}/api/tasks`, o, 41000), {});
  assert.deepEqual(r.withRelay({}, 'http://127.0.0.1:5270/api/chromebridge', o, 41000), {});
  assert.deepEqual(r.withRelay({}, `${o}/api/chromebridge`, o, 0), {});
});

/** A fake proxy: 403 without the secret, else echoes; upgrades echo bytes back. */
function fakeProxy() {
  const seen = [];
  const s = http.createServer((req, res) => {
    seen.push({ url: req.url, headers: req.headers });
    if (req.headers['x-taskdesk-net'] !== SECRET) return void res.writeHead(403).end();
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => res.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': req.headers.origin }).end(JSON.stringify({ body, host: req.headers.host })));
  });
  s.on('upgrade', (req, sock) => {
    seen.push({ url: req.url, headers: req.headers });
    if (req.headers['x-taskdesk-net'] !== SECRET) return sock.end('HTTP/1.1 403 Forbidden\r\n\r\n');
    sock.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n');
    sock.on('data', (d) => sock.write(d));
  });
  return new Promise((res) => s.listen(0, '127.0.0.1', () => res({ s, port: s.address().port, seen })));
}

const raw = (port, text) =>
  new Promise((resolve) => {
    const c = net.connect(port, '127.0.0.1', () => c.write(text));
    let out = '';
    c.on('data', (d) => {
      out += d;
      if (out.includes('\r\n\r\n') && (!out.startsWith('HTTP/1.1 101') || out.endsWith('ping'))) c.destroy();
    });
    c.on('close', () => resolve(out));
    c.on('error', () => resolve(out));
    if (!text.includes('Upgrade')) return;
    setTimeout(() => c.write('ping'), 100);
  });

test('the relay forwards the v2 pair call and bridge WebSocket to the server\'s paths with its port and the secret, and nothing else', async () => {
  const p = await fakeProxy();
  let up = { port: p.port, secret: SECRET };
  const relay = r.createRelay({ upstream: () => up });
  const port = await relay.listen(0);
  try {
    const pair = await fetch(`http://127.0.0.1:${port}/chromebridge/v2/pair`, { method: 'POST', headers: { origin: EXT, 'content-type': 'text/plain', 'x-taskdesk-chrome-relay-port': '1' }, body: '{"code":"c"}' });
    assert.equal(pair.status, 200);
    const j = await pair.json();
    assert.equal(j.body, '{"code":"c"}');
    assert.equal(j.host, `127.0.0.1:${p.port}`);
    assert.equal(pair.headers.get('access-control-allow-origin'), EXT);
    const pairSeen = p.seen.find((x) => x.url === '/chromebridge/pair');
    assert.equal(pairSeen.headers['x-taskdesk-chrome-relay-port'], String(port), 'the relay names its own port, never the request\'s');

    assert.equal((await fetch(`http://127.0.0.1:${port}/api/tasks`, { headers: { origin: EXT } })).status, 404);
    assert.equal((await fetch(`http://127.0.0.1:${port}/chromebridge/v2/pair`, { method: 'POST', body: '{}' })).status, 404, 'no extension Origin');
    assert.equal((await fetch(`http://127.0.0.1:${port}/chromebridge/pair`, { method: 'POST', headers: { origin: EXT }, body: '{}' })).status, 404, 'the v1 path');

    const v1 = await raw(port, `GET /chromebridge?token=t HTTP/1.1\r\nHost: x\r\nOrigin: ${EXT}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n`);
    assert.match(v1, /^HTTP\/1\.1 404/, 'a token in the address never goes through');
    const ok = await raw(port, `GET /chromebridge/v2 HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nOrigin: ${EXT}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: x\r\nSec-WebSocket-Version: 13\r\n\r\n`);
    assert.match(ok, /^HTTP\/1\.1 101/);
    assert.ok(ok.endsWith('ping'), 'bytes go both ways');
    const wsSeen = p.seen.find((x) => x.url === '/chromebridge?v=2');
    assert.equal(wsSeen.headers.origin, EXT);
    assert.equal(wsSeen.headers['x-taskdesk-chrome-relay-port'], String(port));
    const bad = await raw(port, `GET /ws HTTP/1.1\r\nHost: x\r\nOrigin: ${EXT}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n`);
    assert.match(bad, /^HTTP\/1\.1 404/);
    const page = await raw(port, `GET /chromebridge/v2 HTTP/1.1\r\nHost: x\r\nOrigin: https://evil.example\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n`);
    assert.match(page, /^HTTP\/1\.1 404/);
    assert.equal(p.seen.filter((x) => x.url !== '/chromebridge?v=2' && x.url !== '/chromebridge/pair').length, 0, 'nothing else reached the proxy');

    up = null;
    const down = await fetch(`http://127.0.0.1:${port}/chromebridge/v2/pair`, { method: 'POST', headers: { origin: EXT }, body: '{}' });
    assert.equal(down.status, 503, 'network down');
    // The confirm page reads why (CORS for the extension), instead of a bare "Failed to fetch".
    assert.equal(down.headers.get('access-control-allow-origin'), EXT);
    assert.match((await down.json()).error, /desktop app is not connected to your Taskdesk server/);
  } finally {
    await relay.close();
    p.s.close();
  }
});

test('both official store items (stable and beta) pass the relay; their pair errors are readable', () => {
  // server/chromestore.ts CHROME_STORE_ID, CHROME_BETA_ID: the relay is not tied to one of them (issue #4672).
  for (const id of ['ljjadddbmdjmcoiiekinpfhlcpadgmeh', 'dfeojnioajkkdadpppibnlepejjamhia']) {
    const origin = `chrome-extension://${id}`;
    assert.equal(r.kindOf({ method: 'POST', url: '/chromebridge/v2/pair', headers: { origin } }), 'pair', id);
    assert.equal(r.kindOf({ method: 'GET', url: '/chromebridge/v2', headers: { origin, upgrade: 'websocket' } }), 'ws', id);
    assert.equal(r.ownReply(origin, 503, 'x').headers['access-control-allow-origin'], origin);
  }
  const page = r.ownReply('https://evil.example', 503, 'x');
  assert.equal(page.headers['access-control-allow-origin'], undefined, 'never CORS for a web page');
  assert.deepEqual(JSON.parse(page.body), { error: 'x' });
});
