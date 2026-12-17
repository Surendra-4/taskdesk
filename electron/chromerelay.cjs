// Your Chrome over the Taskdesk network (docs/mesh.md, "Your Chrome and the other ways in"). The Taskdesk extension in
// the person's own Chrome connects to the server's /chromebridge. Chrome cannot resolve the server's name on the
// Taskdesk network, and the app's proxy (mesh.cjs) refuses every request without its per-start secret, which Chrome
// never has and must not get (with it, any page or program could act as the person on the whole API).
//
// So the app relays exactly the bridge, on a loopback port of its own (saved in server.json, `chromePort`, so the
// address the extension keeps stays the same): it takes only
//   - the WebSocket upgrade GET /chromebridge/v2 (forwarded as /chromebridge?v=2) and
//   - POST /chromebridge/v2/pair (forwarded as /chromebridge/pair; the confirm page trades its one-time code),
// each only with Origin chrome-extension://<id> (a web page cannot send that Origin, so no page can reach it), adds its
// own port (X-Taskdesk-Chrome-Relay-Port) and the proxy's secret, and forwards them to the proxy. Everything else, also
// the v1 address with ?token=…, answers 404. The secret never leaves the app.
//
// The port is fixed, so while the app is closed another program (also of another user of the computer) may take it and
// wait for the extension. So nothing secret travels to this port: v2 is a challenge (the server's nonce, the
// extension's HMAC with its token over the nonce and the port it connected to, server/chromebridge.ts bridgeProof), and
// a pairing code counts only through the relay port it was made for. A program on an old port that passes the
// challenge on to the real relay gets nowhere: the relay names its own port, and the proof was made for the other one.
// An extension before v2 refuses the /v2 address, so it never stores it and never sends its token here.
const http = require('node:http');
const net = require('node:net');
const { HEADER } = require('./mesh.cjs');

const EXT_ORIGIN = /^chrome-extension:\/\/[a-p]{32}$/;
/** The header the app adds to its own page's /api/chromebridge requests: the relay's address, for the extension's config. */
const RELAY_HEADER = 'X-Taskdesk-Chrome-Relay';

/** The extension's address of the relay on `port`. */
const relayUrl = (port) => `ws://127.0.0.1:${port}/chromebridge/v2`;
/** The header with the relay's own port, for the server's checks (never taken from the request). */
const PORT_HEADER = 'X-Taskdesk-Chrome-Relay-Port';
/** Where each kind goes on the server. */
const UPSTREAM = { ws: '/chromebridge?v=2', pair: '/chromebridge/pair' };

/** What the relay lets through (pure): 'ws' (the bridge's WebSocket), 'pair', or null. */
function kindOf({ method, url, headers }) {
  if (!EXT_ORIGIN.test(String(headers.origin || ''))) return null;
  // The exact request target only: no query (a token), no absolute form, no other spelling of the path.
  const target = String(url || '');
  if (method === 'GET' && target === '/chromebridge/v2' && String(headers.upgrade || '').toLowerCase() === 'websocket') return 'ws';
  if (method === 'POST' && target === '/chromebridge/v2/pair') return 'pair';
  return null;
}

/** The headers for the proxy (pure): the request's own, without Host, cookies, the secret, the relay headers or
 *  Tailscale-* (the mesh node's serve sets Tailscale-User-Login; a client must never send its own), plus the proxy's
 *  Host, the relay's own port and the secret. */
function forwardHeaders(rawHeaders, proxyHost, secret, relayPort) {
  const out = [];
  const drop = new Set(['host', 'cookie', HEADER.toLowerCase(), RELAY_HEADER.toLowerCase(), PORT_HEADER.toLowerCase()]);
  for (let i = 0; i + 1 < rawHeaders.length; i += 2) {
    const k = String(rawHeaders[i]).toLowerCase();
    if (drop.has(k) || k.startsWith('tailscale-')) continue;
    out.push([rawHeaders[i], rawHeaders[i + 1]]);
  }
  out.push(['Host', proxyHost], [PORT_HEADER, String(relayPort)], [HEADER, secret]);
  return out;
}

/** For session.webRequest.onBeforeSendHeaders: the relay's address on the app's own /api/chromebridge calls to the proxy, nothing else. */
function withRelay(requestHeaders, reqUrl, origin, port) {
  if (!port) return requestHeaders;
  try {
    const u = new URL(reqUrl);
    if (`${u.protocol}//${u.host}` !== origin || !u.pathname.startsWith('/api/chromebridge')) return requestHeaders;
  } catch {
    return requestHeaders;
  }
  return { ...requestHeaders, [RELAY_HEADER]: relayUrl(port) };
}

/**
 * The relay's own answer to the confirm page's pair call (pure): JSON with the reason and, for an extension origin,
 * CORS, so the page can read it. Without CORS Chrome hands the page only "Failed to fetch", the same as when Local
 * network access blocks it, and the person cannot tell the two apart.
 */
function ownReply(origin, status, error) {
  const body = JSON.stringify({ error });
  const headers = { 'content-type': 'application/json', 'cache-control': 'no-store', 'content-length': String(Buffer.byteLength(body)) };
  if (EXT_ORIGIN.test(String(origin || ''))) Object.assign(headers, { 'access-control-allow-origin': String(origin), vary: 'Origin' });
  return { status, headers, body };
}
/** What the person reads when the desktop app cannot reach the server for them. */
const NO_SERVER = 'The Taskdesk desktop app is not connected to your Taskdesk server right now. Check that it shows your server, then click Connect again.';

const refuse = (socket, status) => socket.end(`HTTP/1.1 ${status}\r\nconnection: close\r\ncontent-length: 0\r\n\r\n`);

/**
 * The relay. `upstream()` names the proxy now ({port, secret}, or null while the network helper is down: 503).
 * Call listen(port) to start; resolves the port it listens on.
 */
function createRelay({ upstream, log = () => {} }) {
  const own = () => server.address()?.port ?? 0;
  const server = http.createServer((req, res) => {
    const reply = (status, error) => {
      const r = ownReply(req.headers.origin, status, error);
      res.writeHead(r.status, r.headers).end(r.body);
    };
    if (kindOf(req) !== 'pair') return void res.writeHead(404, { 'content-length': '0' }).end();
    const up = upstream();
    if (!up) return void reply(503, NO_SERVER);
    const headers = {};
    for (const [k, v] of forwardHeaders(req.rawHeaders, `127.0.0.1:${up.port}`, up.secret, own())) headers[k] = v;
    const fwd = http.request({ host: '127.0.0.1', port: up.port, method: 'POST', path: UPSTREAM.pair, headers }, (r) => {
      res.writeHead(r.statusCode || 502, r.headers);
      r.pipe(res);
    });
    fwd.on('error', (e) => {
      log(`pair: ${e.message}`);
      if (!res.headersSent) return void reply(502, NO_SERVER);
      res.end();
    });
    req.pipe(fwd);
  });
  const open = new Set();
  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => {});
    open.add(socket);
    socket.on('close', () => open.delete(socket));
    if (kindOf(req) !== 'ws') return refuse(socket, '404 Not Found');
    const up = upstream();
    if (!up) return refuse(socket, '503 Service Unavailable');
    const to = net.connect(up.port, '127.0.0.1', () => {
      const lines = [`GET ${UPSTREAM.ws} HTTP/1.1`, ...forwardHeaders(req.rawHeaders, `127.0.0.1:${up.port}`, up.secret, own()).map(([k, v]) => `${k}: ${v}`)];
      to.write(`${lines.join('\r\n')}\r\n\r\n`);
      if (head?.length) to.write(head);
      to.pipe(socket);
      socket.pipe(to);
    });
    const end = () => {
      to.destroy();
      socket.destroy();
    };
    to.on('error', (e) => {
      log(`bridge: ${e.message}`);
      end();
    });
    to.on('close', end);
    socket.on('close', end);
  });
  return {
    server,
    listen: (port) =>
      new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', () => {
          server.off('error', reject);
          resolve(server.address().port);
        });
      }),
    close: () =>
      new Promise((r) => {
        server.close(() => r());
        server.closeAllConnections();
        for (const s of open) s.destroy();
      }),
  };
}

module.exports = { EXT_ORIGIN, RELAY_HEADER, PORT_HEADER, UPSTREAM, relayUrl, kindOf, forwardHeaders, withRelay, ownReply, createRelay };
