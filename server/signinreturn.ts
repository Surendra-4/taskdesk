// The server's own sign-in address: where a connector's OAuth sign-in (and a Google account's "Sign in again", and
// OpenRouter's browser sign-in) comes back to, from every device, without the Taskdesk network on that
// device. A small public HTTPS listener on the Taskdesk network's public name (TASKDESK_MESH_CONTROL, the name
// Headscale has a Let's Encrypt certificate for), on its own port (TASKDESK_SIGNIN_PORT, 8444 by default; 8443 is
// published pages'), bound like Headscale to the public address (TASKDESK_SIGNIN_ADDR). scripts/server/mesh.sh sets it
// up: the port in ufw, the env, and a root unit that copies Headscale's certificate for that name to
// TASKDESK_SIGNIN_CERT (default /var/lib/taskdesk-signin/cert.pem, root:taskdesk 0640) whenever Headscale renews it.
// Nothing goes through a central service.
//
// It serves only:
//   GET /oauth/cb/<person>/<connector>?code|error&state   a connector's sign-in (takeSignin: started for that person
//                                                         and connector in the last 15 min, single use; then the kit
//                                                         checks the state and its PKCE verifier again)
//   GET /oauth/google/<connector>?t=<ticket>[ /status]     a Google account's sign-in again (the ticket is the proof)
//   GET /oauth/cb/openrouter?state&code                    OpenRouter (its flow found by its state, single use)
//   GET /oauth/start/<nonce>                               the start of each of them (below)
//   GET /pair/<code>                                       a phone code typed by hand (paircodes.ts): the invite
//                                                          link behind it as JSON, once; wrong tries are limited
// Everything else is 404: no web UI, no API, and no identity header counts (Tailscale-* headers are dropped).
// Bound to the browser that started it: Taskdesk hands out https://<name>:<port>/oauth/start/<nonce> instead of the
// provider's address. That link (single use, 15 min) sets an HttpOnly, Secure, SameSite=Lax cookie for /oauth/ with a
// secret for this one sign-in and sends the browser on to the provider (or to the Google page). The way back counts
// only with that cookie: someone else's browser with the provider's link (and their own account) cannot finish it.
// Lax cookies go along on the provider's top-level redirect back (a GET), in a browser, the phone app's in-app sign-in
// (ASWebAuthenticationSession, Android Custom Tab), the desktop app's system browser and the server browser alike.
// At the end: back into the phone app (APP_RETURN) when it started there, to the web app's public name it was started
// on, else a small page that says how it went.
import { X509Certificate, createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import type { AddressInfo } from 'node:net';
import tls from 'node:tls';
import { splitPem } from './pagesd.ts';
import { gatewayCallback, gatewayRedirect, takeSignin } from './oauthcallback.ts';
import { takeOpenRouterByState } from './openrouterlogin.ts';
import { takePairCode } from './paircodes.ts';

export const DEFAULT_SIGNIN_PORT = 8444;
export const DEFAULT_SIGNIN_CERT = '/var/lib/taskdesk-signin/cert.pem';
const NOT_YOURS = 'This sign-in is not yours or has expired. Start it again in Taskdesk.';

export type SigninConfig = { host: string; port: number; addr: string; cert: string };

/** The listener's settings, or why there is none (null: not a server with the Taskdesk network, nothing to say). */
export function signinConfig(env: NodeJS.ProcessEnv = process.env, server = env.TASKDESK_MODE === 'server'): { config: SigninConfig | null; problem: string | null } {
  const none = { config: null, problem: null };
  if (!server) return none;
  let host: string;
  try {
    const u = new URL(env.TASKDESK_MESH_CONTROL?.trim() ?? '');
    if (u.protocol !== 'https:' || (u.pathname !== '/' && u.pathname !== '') || u.search || u.port) return none;
    host = u.hostname.toLowerCase();
  } catch {
    return none;
  }
  if (!/^[a-z0-9.-]+$/.test(host)) return none;
  const raw = env.TASKDESK_SIGNIN_PORT?.trim();
  if (!raw) return { config: null, problem: `The Taskdesk network has no sign-in address yet: run sudo scripts/server/mesh.sh on the server again (it opens port ${DEFAULT_SIGNIN_PORT}/tcp for sign-ins).` };
  if (raw === 'off') return { config: null, problem: "The server's own sign-in address is off (TASKDESK_SIGNIN_PORT=off)." };
  const port = Number(raw);
  const own = new Set([443, Number(env.TASKDESK_PORT ?? 5270), Number(env.TASKDESK_MOBILE_PORT ?? 5272)]);
  if (!/^\d+$/.test(raw) || port < 1024 || port > 65535 || own.has(port)) return { config: null, problem: `TASKDESK_SIGNIN_PORT must be a free port from 1024 to 65535 (not ${raw}).` };
  const addr = env.TASKDESK_SIGNIN_ADDR?.trim() || '0.0.0.0';
  if (!net.isIP(addr)) return { config: null, problem: `TASKDESK_SIGNIN_ADDR must be an IP address (not ${addr}).` };
  return { config: { host, port, addr, cert: env.TASKDESK_SIGNIN_CERT?.trim() || DEFAULT_SIGNIN_CERT }, problem: null };
}

// ---- The certificate ----

export type LoadedCert = { key: string; cert: string; mtimeMs: number; validTo: number };

/** The certificate and key for `host` from Headscale's autocert file (copied by mesh.sh), or why not. */
export function readCert(file: string, host: string, now = Date.now()): LoadedCert | { problem: string } {
  let pem: string;
  let mtimeMs: number;
  try {
    mtimeMs = fs.statSync(file).mtimeMs;
    pem = fs.readFileSync(file, 'utf8');
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return { problem: `no certificate at ${file} yet (mesh.sh copies the Taskdesk network's certificate there once Headscale has one; run sudo scripts/server/mesh.sh again).` };
    if (code === 'EACCES') return { problem: `Taskdesk may not read ${file} (it must be readable by the group taskdesk; run sudo scripts/server/mesh.sh again).` };
    return { problem: `cannot read ${file} (${code ?? 'error'}).` };
  }
  const parts = splitPem(pem);
  if (!parts) return { problem: `${file} holds no private key and certificate.` };
  let x: X509Certificate;
  try {
    x = new X509Certificate(parts.cert);
    tls.createSecureContext(parts);
  } catch {
    return { problem: `${file} is not a usable certificate and key.` };
  }
  if (!x.checkHost(host)) return { problem: `the certificate in ${file} is not for ${host}.` };
  const validTo = Date.parse(x.validTo);
  if (!(validTo > now)) return { problem: `the certificate in ${file} expired (${x.validTo}).` };
  return { ...parts, mtimeMs, validTo };
}

// ---- Limits ----

/** At most `limit` requests per address in a window (a Google sign-in's page asks every 1.5 s for about a minute). */
export class RateLimit {
  private hits = new Map<string, { start: number; n: number }>();
  private limit: number;
  private windowMs: number;
  constructor(limit = 120, windowMs = 60_000) {
    this.limit = limit;
    this.windowMs = windowMs;
  }
  hit(ip: string, now = Date.now()): boolean {
    if (this.hits.size > 20_000) for (const [k, v] of this.hits) if (now - v.start >= this.windowMs) this.hits.delete(k);
    if (this.hits.size > 50_000) this.hits.clear();
    const h = this.hits.get(ip);
    if (!h || now - h.start >= this.windowMs) {
      this.hits.set(ip, { start: now, n: 1 });
      return true;
    }
    h.n++;
    return h.n <= this.limit;
  }
}
const MAX_URL = 8192;

// ---- Where a sign-in started from the web app goes back to ----

const WEB_MS = 15 * 60_000;
const webReturns = new Map<string, { host: string; until: number }>();
const webKey = (person: string, connector: string) => `${person}/${connector}`;

/** A sign-in started on the web app at this public name: the end goes back there (it closes its window itself). */
export function markWebReturn(person: string, connector: string, host: string, now = Date.now()): void {
  for (const [k, v] of webReturns) if (v.until <= now) webReturns.delete(k);
  if (/^[a-z0-9.-]+$/.test(host)) webReturns.set(webKey(person, connector), { host, until: now + WEB_MS });
}
/** The web app's public name of this sign-in, once. */
export function takeWebReturn(person: string, connector: string, now = Date.now()): string | null {
  const k = webKey(person, connector);
  const w = webReturns.get(k);
  webReturns.delete(k);
  return w && w.until > now ? w.host : null;
}
export function forgetWebReturn(person: string, connector: string): void {
  webReturns.delete(webKey(person, connector));
}

// ---- The browser that started a sign-in ----

const START_MS = 15 * 60_000;
type Start = { key: string; target: string; secret: string; until: number };
const starts = new Map<string, Start>();
const owners = new Map<string, { secret: string; until: number }>();

/** The cookie of one sign-in (`key`: cb:<state>, g:<ticket>, or:<state>), for /oauth/ only. */
export const cookieName = (key: string) => `tds_${createHash('sha256').update(key).digest('hex').slice(0, 16)}`;

/**
 * The address to hand out for a sign-in on the own address: https://<name>:<port>/oauth/start/<nonce>, which binds it
 * to the browser that opens it and goes on to `target` (the provider's address, or the Google page's path). Null when
 * the own address does not listen.
 */
export function startLink(key: string, target: string, origin: string | null = signinReturnOrigin(), now = Date.now()): string | null {
  if (!origin) return null;
  for (const [k, v] of starts) if (v.until <= now) starts.delete(k);
  for (const [k, v] of owners) if (v.until <= now) owners.delete(k);
  if (starts.size > 10_000) return null;
  const nonce = randomBytes(24).toString('base64url');
  starts.set(nonce, { key, target, secret: randomBytes(24).toString('base64url'), until: now + START_MS });
  return `${origin}/oauth/start/${nonce}`;
}

function cookies(req: http.IncomingMessage): Map<string, string> {
  const out = new Map<string, string>();
  const raw = req.headers.cookie;
  if (typeof raw !== 'string' || raw.length > 8192) return out;
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out.set(part.slice(0, i).trim(), part.slice(i + 1).trim());
  }
  return out;
}

/** Whether this request comes from the browser that opened the sign-in's start link. */
export function browserOwns(req: http.IncomingMessage, key: string, now = Date.now()): boolean {
  const o = owners.get(key);
  const got = cookies(req).get(cookieName(key));
  if (!o || o.until <= now || !got) return false;
  const a = Buffer.from(got);
  const b = Buffer.from(o.secret);
  return a.length === b.length && timingSafeEqual(a, b);
}
const release = (key: string) => owners.delete(key);
const clearCookie = (key: string) => `${cookieName(key)}=; Path=/oauth/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`;
const OTHER_BROWSER = 'This sign-in was started in another browser, or its start link was not opened here. Start it again in Taskdesk and finish it in the same browser.';

// ---- The requests ----

type Person = { id: string; name?: string };
type Io = {
  getPerson: (id: string) => Promise<Person | null>;
  loginFinish: (p: Person, connector: string, url: string) => Promise<{ ok: boolean; error?: string }>;
  afterLogin: (p: Person) => void;
  /** The phone app's return address when this sign-in started there (used once), else null. */
  appReturn: (person: string, connector: string) => Promise<string | null>;
  googleOwner: (ticket: string) => Promise<{ person: string; connector: string } | null>;
  googleRoute: (p: Person, res: http.ServerResponse, url: URL, own: { nonce: string; head: Record<string, string> }) => Promise<void>;
  openRouterFinish: (person: string | null, flow: { provider: string; verifier: string }, code: string) => Promise<[number, string]>;
  resultPage: (connector: string, ok: boolean, error?: string) => Promise<string>;
  /** A typed phone code's network key was used already (mesh.ts). */
  keyUsed: (keyId: string) => Promise<boolean>;
};
const defaultIo: Io = {
  getPerson: async (id) => (await import('./people.ts')).getPerson(id) ?? null,
  loginFinish: async (p, c, u) => (await import('./kit.ts')).loginFinish(p as never, c, u),
  afterLogin: (p) => {
    void import('./mcp.ts').then((m) => m.forgetPersonServers(p.id)).catch(() => {});
    void import('./logins.ts').then((m) => m.refreshLogins(p as never, { notify: false })).catch(() => {});
  },
  appReturn: async (person, connector) => {
    const m = await import('./logins.ts');
    return m.takeAppLogin(person, connector) ? m.APP_RETURN : null;
  },
  googleOwner: async (t) => (await import('./googlesignin.ts')).ticketOwner(t),
  googleRoute: async (p, res, url, own) => (await import('./googlesignin.ts')).googleRoute(p as never, res, url, own),
  openRouterFinish: async (person, flow, code) => (await import('./routes/accounts.ts')).finishOpenRouter(person, flow, code),
  resultPage: async (c, ok, e) => (await import('./routes/connectors.ts')).signinResultPage(c, ok, e),
  keyUsed: async (k) => (await import('./mesh.ts')).keyUsed(k),
};
let io: Io = defaultIo;
/** For tests. */
export function setSigninIo(next: Partial<Io> | null) {
  io = next ? { ...defaultIo, ...next } : defaultIo;
}

const PAGE_CSP = "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const SECURITY = {
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'x-robots-tag': 'noindex, nofollow',
  'cross-origin-resource-policy': 'same-origin',
};

function send(res: http.ServerResponse, status: number, body: string, type = 'text/plain; charset=utf-8', extra: Record<string, string> = {}) {
  res.writeHead(status, { ...SECURITY, 'content-security-policy': PAGE_CSP, 'content-type': type, 'content-length': String(Buffer.byteLength(body)), ...extra });
  res.end(body);
}
const notFound = (res: http.ServerResponse) => send(res, 404, 'Not found.\n');

/** The listener's requests: only the sign-in returns above, for `host` (and its port). */
export function signinHandler(cfg: { host: string; port: number }, limit = new RateLimit()): http.RequestListener {
  const ownHost = cfg.port === 443 ? cfg.host : `${cfg.host}:${cfg.port}`;
  return (req, res) => {
    // No identity on this address: whatever a client sends as one is dropped before anything reads the request.
    for (const h of Object.keys(req.headers)) if (h.startsWith('tailscale-')) delete req.headers[h];
    if (!limit.hit(req.socket.remoteAddress ?? '')) return send(res, 429, 'Too many requests. Wait a minute.\n', undefined, { 'retry-after': '60' });
    if ((req.url ?? '').length > MAX_URL) return send(res, 414, 'Address too long.\n', undefined, { connection: 'close' });
    if ((req.headers['content-length'] && req.headers['content-length'] !== '0') || req.headers['transfer-encoding'])
      return send(res, 413, 'No request body here.\n', undefined, { connection: 'close' });
    const hostname = String(req.headers.host ?? '').toLowerCase().replace(/:\d+$/, '');
    if (req.method !== 'GET' || hostname !== cfg.host) return notFound(res);
    let url: URL;
    try {
      url = new URL(req.url ?? '/', `https://${ownHost}`);
    } catch {
      return notFound(res);
    }
    void route(cfg, ownHost, url, req, res).catch((e) => {
      console.error('[signin-return]', e instanceof Error ? e.message : e);
      if (!res.headersSent) send(res, 500, 'The sign-in could not finish. Start it again in Taskdesk.\n');
      else res.end();
    });
  };
}

async function route(cfg: { host: string; port: number }, ownHost: string, url: URL, req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  const p = url.pathname;
  const pair = /^\/pair\/([A-Za-z0-9-]{12,20})$/.exec(p);
  if (pair) {
    const r = await takePairCode(pair[1], req.socket.remoteAddress ?? '', io.keyUsed);
    const body = JSON.stringify(r.ok ? { link: r.link } : { error: r.error });
    return send(res, r.ok ? 200 : r.status, body, 'application/json; charset=utf-8', !r.ok && r.retryAfter ? { 'retry-after': String(r.retryAfter) } : {});
  }
  const start = /^\/oauth\/start\/([A-Za-z0-9_-]{32})$/.exec(p);
  if (start) {
    const s = starts.get(start[1]);
    starts.delete(start[1]);
    if (!s || s.until <= Date.now()) return send(res, 403, 'This sign-in link was used already or has expired. Start it again in Taskdesk.');
    owners.set(s.key, { secret: s.secret, until: s.until });
    const maxAge = Math.max(1, Math.round((s.until - Date.now()) / 1000));
    res.writeHead(302, {
      ...SECURITY,
      location: s.target,
      'set-cookie': `${cookieName(s.key)}=${s.secret}; Path=/oauth/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`,
      'content-length': '0',
    });
    return void res.end();
  }
  // Client metadata document (CIMD): the server's own https address is the document's address, one per person and
  // connector so its redirect_uris never change (docs/connectors.md, docs/mesh.md "Sign-ins").
  const meta = /^\/oauth\/client-metadata\/([^/]+)\/([^/]+)\.json$/.exec(p);
  if (meta) {
    let person: string;
    let connector: string;
    try {
      person = decodeURIComponent(meta[1]);
      connector = decodeURIComponent(meta[2]);
    } catch {
      return notFound(res);
    }
    const callback = gatewayRedirect(cfg.host, person, connector, cfg.port);
    if (!callback) return notFound(res);
    const doc = {
      client_id: `https://${ownHost}/oauth/client-metadata/${encodeURIComponent(person)}/${encodeURIComponent(connector)}.json`,
      client_name: 'Taskdesk',
      redirect_uris: [callback],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    };
    return send(res, 200, JSON.stringify(doc), 'application/json; charset=utf-8');
  }
  if (p === '/oauth/cb/openrouter') {
    const code = url.searchParams.get('code');
    if (!code || code.length > 4096) return send(res, 400, 'OpenRouter sign-in did not finish. Return to Taskdesk to try again.');
    const key = `or:${url.searchParams.get('state') ?? ''}`;
    if (!browserOwns(req, key)) return send(res, 403, OTHER_BROWSER);
    const hit = takeOpenRouterByState(ownHost, url.searchParams.get('state'));
    release(key);
    if (!hit) return send(res, 403, 'This sign-in has expired or belongs to another device or account. Start again in Taskdesk.', undefined, { 'set-cookie': clearCookie(key) });
    const [status, message] = await io.openRouterFinish(hit.person, hit.flow, code);
    return send(res, status, message, undefined, { 'set-cookie': clearCookie(key) });
  }
  if (p.startsWith('/oauth/cb/')) {
    const cb = gatewayCallback(cfg.host, p, url.search, cfg.port);
    if (!cb) return send(res, 400, 'This is not a sign-in coming back. Start it again in Taskdesk.');
    const key = `cb:${url.searchParams.get('state') ?? ''}`;
    if (!browserOwns(req, key)) return send(res, 403, OTHER_BROWSER);
    release(key);
    if (!takeSignin(cb.url, cb.person, cb.connector)) return send(res, 403, NOT_YOURS, undefined, { 'set-cookie': clearCookie(key) });
    const person = await io.getPerson(cb.person);
    if (!person) return send(res, 403, NOT_YOURS);
    const r = await io.loginFinish(person, cb.connector, cb.url);
    io.afterLogin(person);
    const back = new URLSearchParams({ connectorLogin: cb.connector, ...(r.ok ? { ok: '1' } : { error: (r.error ?? 'The sign-in did not finish.').slice(0, 200) }) });
    const app = await io.appReturn(person.id, cb.connector);
    const web = app ? (forgetWebReturn(person.id, cb.connector), null) : takeWebReturn(person.id, cb.connector);
    const to = app ? `${app}?${back}` : web ? `https://${web}/?${back}` : null;
    if (to) {
      res.writeHead(302, { ...SECURITY, location: to, 'content-length': '0', 'set-cookie': clearCookie(key) });
      return void res.end();
    }
    return send(res, r.ok ? 200 : 400, await io.resultPage(cb.connector, r.ok, r.error), 'text/html; charset=utf-8', { 'set-cookie': clearCookie(key) });
  }
  const g = /^\/oauth\/google\/([^/]+)(\/status)?\/?$/.exec(p);
  if (g) {
    let connector: string;
    try {
      connector = decodeURIComponent(g[1]);
    } catch {
      return notFound(res);
    }
    const ticket = url.searchParams.get('t') ?? '';
    if (!browserOwns(req, `g:${ticket}`)) return send(res, 403, OTHER_BROWSER);
    const owner = await io.googleOwner(ticket);
    const person = owner && owner.connector === connector ? await io.getPerson(owner.person) : null;
    if (!person) return send(res, 403, NOT_YOURS);
    const nonce = randomBytes(16).toString('base64');
    const csp = `default-src 'none'; script-src 'nonce-${nonce}'; connect-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;
    return io.googleRoute(person, res, url, { nonce, head: { ...SECURITY, 'content-security-policy': csp } });
  }
  return notFound(res);
}

// ---- The listener and its certificate ----

export type SigninListener = { tick: (now?: number) => Promise<void>; stop: () => Promise<void>; port: () => number | null; problem: () => string | null };
export type ListenerOpts = {
  /** A TLS handshake must finish in this time, also on a socket that sends nothing (default 5 s). */
  handshakeMs?: number;
  /** Open connections per address at most (default 20); more are closed at once. */
  perIp?: number;
  /** A finished TLS handshake from an address that is not this machine's: the port is reachable from outside. */
  onReached?: (ip: string) => void;
};

/** This machine's own addresses (a hairpin from the server browser is no sign that the port is open outside). */
export function isLocalAddress(ip: string, own: () => string[] = ownAddresses): boolean {
  const a = ip.replace(/^::ffff:/, '');
  return a === '' || a === '::1' || a.startsWith('127.') || own().includes(a);
}
function ownAddresses(): string[] {
  return Object.values(os.networkInterfaces()).flatMap((l) => (l ?? []).map((i) => i.address.replace(/^::ffff:/, '')));
}

/** Listens once the certificate loads, takes a renewed one without a restart, stops when it expires. */
export function signinListener(cfg: SigninConfig, log: (s: string) => void = (s) => console.log(`[signin-return] ${s}`), opts: ListenerOpts = {}): SigninListener {
  let server: https.Server | null = null;
  let loaded: LoadedCert | null = null;
  let problem: string | null = null;
  let said = '';
  const say = (s: string) => {
    if (s !== said) log(s);
    said = s;
  };
  const close = () =>
    new Promise<void>((resolve) => {
      const s = server;
      server = null;
      loaded = null;
      if (!s) return resolve();
      s.close(() => resolve());
      s.closeAllConnections();
    });
  const listen = (c: LoadedCert) =>
    new Promise<https.Server>((resolve, reject) => {
      const s = https.createServer({ key: c.key, cert: c.cert, minVersion: 'TLSv1.2', maxHeaderSize: 16 * 1024, handshakeTimeout: opts.handshakeMs ?? 5_000 }, signinHandler(cfg));
      // Raw sockets count before TLS: a cap per address, and the handshake timeout above drops the silent ones.
      const perIp = new Map<string, number>();
      const cap = opts.perIp ?? 20;
      s.on('connection', (sock: net.Socket) => {
        const ip = sock.remoteAddress ?? '';
        const n = (perIp.get(ip) ?? 0) + 1;
        if (n > cap) return void sock.destroy();
        perIp.set(ip, n);
        sock.once('close', () => {
          const m = (perIp.get(ip) ?? 1) - 1;
          if (m > 0) perIp.set(ip, m);
          else perIp.delete(ip);
        });
      });
      s.on('tlsClientError', (_e, sock) => sock.destroy());
      if (opts.onReached) {
        const reached = opts.onReached;
        s.on('secureConnection', (sock) => {
          const ip = sock.remoteAddress ?? '';
          if (!isLocalAddress(ip)) reached(ip);
        });
      }
      s.headersTimeout = 10_000;
      s.requestTimeout = 15_000;
      s.keepAliveTimeout = 5_000;
      s.maxRequestsPerSocket = 100;
      s.maxConnections = 256;
      s.once('error', reject);
      s.listen(cfg.port, cfg.addr, () => {
        s.off('error', reject);
        s.on('error', (e) => log(`listener error: ${e.message}`));
        resolve(s);
      });
    });
  const tick = async (now = Date.now()) => {
    let mtime: number | null = null;
    try {
      mtime = fs.statSync(cfg.cert).mtimeMs;
    } catch {
      mtime = null;
    }
    if (server && loaded && mtime === loaded.mtimeMs && loaded.validTo > now) return;
    const c = readCert(cfg.cert, cfg.host, now);
    if ('problem' in c) {
      if (server && loaded && loaded.validTo > now) return say(`keeps the current certificate: ${c.problem}`);
      if (server) await close();
      problem = `The server's own sign-in address is not listening: ${c.problem}`;
      return say(problem);
    }
    if (server) {
      server.setSecureContext({ key: c.key, cert: c.cert });
      loaded = c;
      return say(`took the renewed certificate (valid until ${new Date(c.validTo).toISOString()})`);
    }
    try {
      server = await listen(c);
      loaded = c;
      problem = null;
      say(`listening on ${cfg.addr}:${(server.address() as AddressInfo).port} for https://${cfg.host}:${cfg.port}`);
    } catch (e) {
      server = null;
      loaded = null;
      problem = `The server's own sign-in address is not listening: port ${cfg.port} on ${cfg.addr}: ${(e as NodeJS.ErrnoException).code ?? (e as Error).message}.`;
      say(problem);
    }
  };
  return {
    tick,
    stop: close,
    port: () => (server ? (server.address() as AddressInfo).port : null),
    problem: () => problem,
  };
}

// ---- The state the routes read ----

let active: { cfg: SigninConfig; l: SigninListener } | null = null;
let configProblem: string | null = null;
/** When something outside this machine first reached the address (kept in <data>/signin-return.json per address). */
let reachedAt: number | null = null;
const reachFile = () => path.join(process.env.TASKDESK_DATA || path.join(os.homedir(), '.taskdesk'), 'signin-return.json');

/** Starts the listener when this server has the Taskdesk network and mesh.sh set up its sign-in address. */
export function startSigninReturn(env: NodeJS.ProcessEnv = process.env): void {
  const { config, problem } = signinConfig(env);
  configProblem = problem;
  if (problem) console.log(`[signin-return] ${problem}`);
  if (!config) return;
  const origin = `https://${config.host}:${config.port}`;
  try {
    const saved = JSON.parse(fs.readFileSync(reachFile(), 'utf8')) as { origin?: string; reachedAt?: number };
    reachedAt = saved.origin === origin && typeof saved.reachedAt === 'number' ? saved.reachedAt : null;
  } catch {
    reachedAt = null;
  }
  const l = signinListener(config, undefined, {
    onReached: () => {
      if (reachedAt) return;
      reachedAt = Date.now();
      console.log('[signin-return] reached from outside this server: the firewall lets the port in');
      try {
        fs.writeFileSync(reachFile(), JSON.stringify({ origin, reachedAt }));
      } catch (e) {
        console.error('[signin-return] could not note it', e instanceof Error ? e.message : e);
      }
    },
  });
  active = { cfg: config, l };
  void l.tick();
  // The certificate copy changes when Headscale renews it (mesh.sh's path unit); a minute is soon enough.
  setInterval(() => void l.tick(), 60_000).unref();
}

/** The listener's public name and port while it listens, else null. */
export function signinReturnBase(): { host: string; port: number } | null {
  return active && active.l.port() !== null ? { host: active.cfg.host, port: active.cfg.port } : null;
}
/** https://<name>:<port> of the listener while it listens. */
export function signinReturnOrigin(): string | null {
  const b = signinReturnBase();
  return b ? `https://${b.host}${b.port === 443 ? '' : `:${b.port}`}` : null;
}
/** Why there is no such address on a server that has the Taskdesk network (for the sign-in's error), or null. */
export function signinReturnProblem(): string | null {
  return active ? active.l.problem() : configProblem;
}
/** For the Connectors page: the address, whether anything outside this server reached it yet, and why not. */
export function signinReturnStatus(): { url: string | null; reachedAt: number | null; problem: string | null } {
  const url = signinReturnOrigin();
  return { url, reachedAt: url ? reachedAt : null, problem: signinReturnProblem() };
}

/** For tests: as if started with this listener (or none), reached from outside at `reached`. */
export function setSigninReturn(next: { cfg: SigninConfig; l: SigninListener } | null, problem: string | null = null, reached: number | null = null): void {
  active = next;
  configProblem = problem;
  reachedAt = reached;
}
