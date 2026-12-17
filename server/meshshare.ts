// Network-only share links for the Taskdesk network (#1240):
// Publishes a local TCP port on the server (127.0.0.1:<port>) behind Taskdesk's authenticated network surface on its
// own per-share origin (`<id>.share.localhost:<port>` / `<id>.share.<meshname>`, with deep link
// `taskdesk://netshare/<id>`; the older `taskdesk://share/<id>` is still read, and never collides with the iPhone share
// extension's `taskdesk://share?id=…`, which has no id in its path). Giving each share its own origin keeps untrusted page scripts isolated from Taskdesk's
// `/api` and `/ws` and lets apps that expect to live at `/` (Vite, HMR, root redirects) work unchanged.
// Only devices on the server's network with an allowed person's identity can open it; unauthenticated or outside
// callers never reach it.
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { personHome } from './authz.ts';
import { getPerson } from './people.ts';
import { DATA_DIR } from './store.ts';
import { setAside } from './setaside.ts';

export const SHARE_PREFIX = '/s/';
const SHARE_ID_RE = /^[a-f0-9]{12,32}$/;
const FILE = () => path.join(DATA_DIR, 'mesh-shares.json');

export type MeshShare = {
  id: string;
  port: number;
  label: string;
  owner: string;
  /** Empty = owner only; otherwise the named people on this server who may also open the link. */
  people: string[];
  task?: string;
  createdAt: number;
};

const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

const STRIP_CREDENTIALS = new Set([
  // Never forward Taskdesk identity / auth credentials to an upstream local dev server.
  'authorization',
  'cookie',
]);

let cache: MeshShare[] | null = null;

export function resetShareCache() {
  cache = null;
}

function load(): MeshShare[] {
  if (cache) return cache;
  try {
    const raw = JSON.parse(fs.readFileSync(FILE(), 'utf8')) as unknown;
    if (!Array.isArray(raw)) throw new Error('not a list');
    cache = (raw as MeshShare[]).filter(
      (s) => s && typeof s.id === 'string' && Number.isInteger(s.port) && typeof s.owner === 'string' && Array.isArray(s.people),
    );
  } catch (e) {
    // Only a missing file is a first start; a file that does not read is kept aside, not saved over.
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') setAside(FILE(), e);
    cache = [];
  }
  return cache;
}

function save(list: MeshShare[]) {
  cache = list;
  fs.mkdirSync(path.dirname(FILE()), { recursive: true });
  const tmp = `${FILE()}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(list, null, 2), { mode: 0o600 });
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, FILE());
}

/** Ports allowed to be shared: non-privileged TCP ports (1024..65535), never Taskdesk's own ports. */
export function validSharePort(port: unknown, blocked: number[] = []): port is number {
  const n = typeof port === 'number' ? port : Number(port);
  if (!Number.isInteger(n) || n < 1024 || n > 65535) return false;
  return !blocked.includes(n);
}

/** Whether `person` may open `share`. In multiplayer mode, only the owner or explicitly named people may access it. */
export function canAccessShare(share: MeshShare, person: string | null | undefined, multi: boolean): boolean {
  if (!multi) return true;
  if (!person) return false;
  return share.owner === person || share.people.includes(person);
}

/** Whether `person` may stop/delete `share`. */
export function canManageShare(share: MeshShare, person: string | null | undefined, multi: boolean, admin = false): boolean {
  if (!multi || admin) return true;
  return !!person && share.owner === person;
}

export const sharePath = (id: string) => `${SHARE_PREFIX}${id}/`;
/** The share's link in every app (web/netlinks.ts `shareLink`): the desktop and phone apps open it in their preview. */
export const shareDeepLink = (id: string) => `taskdesk://netshare/${id}`;

/** Parses `/s/<id>` or `/s/<id>/rest...` into `{ id, rest }`, or null. */
export function parseSharePath(pathname: string): { id: string; rest: string } | null {
  if (!pathname.startsWith(SHARE_PREFIX)) return null;
  const after = pathname.slice(SHARE_PREFIX.length);
  const slash = after.indexOf('/');
  const id = slash === -1 ? after : after.slice(0, slash);
  if (!SHARE_ID_RE.test(id)) return null;
  const rest = slash === -1 ? '/' : after.slice(slash) || '/';
  return { id, rest };
}

/**
 * Extracts the share id from a per-share Host header (`<id>.share.localhost` or `<id>.share.<meshName>`).
 * Returns null for Taskdesk's own hosts or any other hostname.
 */
export function parseShareHost(rawHost: string, mesh: string | null = null): string | null {
  const host = String(rawHost || '').trim().toLowerCase().replace(/:\d+$/, '');
  const local = /^([a-f0-9]{12,32})\.share\.localhost$/.exec(host);
  if (local) return local[1];
  if (mesh) {
    const suffix = `.share.${mesh.toLowerCase()}`;
    if (host.endsWith(suffix)) {
      const id = host.slice(0, -suffix.length);
      if (SHARE_ID_RE.test(id)) return id;
    }
  }
  return null;
}

/** The header the desktop app's network proxy names a share's own origin with (mesh/meshclient `ShareHeader`). */
export const SHARE_HEADER = 'x-taskdesk-share';

/**
 * The share a request of a per-share origin is for: its Host (`<id>.share.localhost`, `<id>.share.<meshName>`), or
 * SHARE_HEADER from the desktop app's network proxy. The server's network node answers only its own names
 * (its `serve` has no wildcard), so the proxy sends such a request to the server's own name with the header;
 * it is routed exactly like the Host form, and the share's access check is the same.
 */
export function shareIdOf(rawHost: string, header: string | string[] | undefined, mesh: string | null = null): string | null {
  const byHost = parseShareHost(rawHost, mesh);
  if (byHost) return byHost;
  const id = typeof header === 'string' ? header.trim().toLowerCase() : '';
  return SHARE_ID_RE.test(id) ? id : null;
}

/**
 * Builds the isolated per-share origin URL (`http://<id>.share.localhost:<port>` or `http://<id>.share.<mesh>`)
 * for a request arriving on `rawHost`, or null when the host does not support share subdomains (any other name).
 */
export function shareOriginUrl(id: string, rawHost: string | undefined, mesh: string | null = null): string | null {
  if (!SHARE_ID_RE.test(id) || !rawHost) return null;
  const trimmed = rawHost.trim().toLowerCase();
  const m = /^([^:]+)(?::(\d+))?$/.exec(trimmed);
  if (!m) return null;
  const [, host, port] = m;
  if (host === '127.0.0.1' || host === 'localhost' || host === 'taskdesk.localhost') {
    return `http://${id}.share.localhost${port ? `:${port}` : ''}`;
  }
  if (mesh && host === mesh.toLowerCase()) {
    return `http://${id}.share.${mesh.toLowerCase()}`;
  }
  return null;
}

/** Parses `taskdesk://netshare/<id>` (or the older `taskdesk://share/<id>`) and returns the share id, or null. */
export function parseShareDeepLink(raw: string): string | null {
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== 'taskdesk:' || (u.hostname !== 'netshare' && u.hostname !== 'share')) return null;
    const id = u.pathname.replace(/^\/+/, '').split('/')[0] || '';
    return SHARE_ID_RE.test(id) ? id : null;
  } catch {
    return null;
  }
}

// Loopback / wildcard addresses in /proc/net/tcp and /proc/net/tcp6 that accept connections to 127.0.0.1:<port>.
const LOOPBACK_V4 = new Set(['0100007F', '00000000']);
const LOOPBACK_V6 = new Set([
  '00000000000000000000000000000000', // ::
  '00000000000000000000000001000000', // ::1
  '0000000000000000FFFF00000100007F', // ::ffff:127.0.0.1
]);

/** Parses Linux `/proc/net/tcp` or `/proc/net/tcp6` and returns unique UIDs listening on `port` for loopback. */
export function parseProcNetListeners(text: string, port: number, ipv6 = false): number[] {
  const wantHex = port.toString(16).toUpperCase().padStart(4, '0');
  const addrs = ipv6 ? LOOPBACK_V6 : LOOPBACK_V4;
  const uids = new Set<number>();
  for (const line of text.split('\n').slice(1)) {
    const cols = line.trim().split(/\s+/);
    if (cols.length < 8) continue;
    if (cols[3] !== '0A') continue; // 0A = TCP_LISTEN
    const [addrHex, portHex] = cols[1].split(':');
    if (!addrHex || portHex?.toUpperCase() !== wantHex) continue;
    if (!addrs.has(addrHex.toUpperCase())) continue;
    const uid = Number(cols[7]);
    if (Number.isInteger(uid) && uid >= 0) uids.add(uid);
  }
  return [...uids];
}

/** Reads `/proc/net/tcp` and `/proc/net/tcp6` on Linux to find UIDs listening on `127.0.0.1:<port>`. */
export function portListenerUids(port: number): number[] | null {
  if (process.platform !== 'linux') return null;
  try {
    const uids = new Set<number>();
    for (const [file, v6] of [
      ['/proc/net/tcp', false],
      ['/proc/net/tcp6', true],
    ] as const) {
      if (!fs.existsSync(file)) continue;
      for (const u of parseProcNetListeners(fs.readFileSync(file, 'utf8'), port, v6)) uids.add(u);
    }
    return [...uids];
  } catch {
    return null;
  }
}

function ownerUidOf(owner: string): number | null {
  const p = owner ? getPerson(owner) : undefined;
  if (!p) return null;
  try {
    return fs.statSync(personHome(p)).uid;
  } catch {
    return null;
  }
}

/**
 * Multiplayer Linux check: verifies that a listening socket on `127.0.0.1:<port>` belongs to `owner`'s Linux user
 * (same idea as `ownedByOwner` in preview.ts), so one person cannot share another person's or root's local port.
 */
export function checkPortOwnership(
  port: number,
  owner: string,
  multi: boolean,
  opts: { requireListening?: boolean; uids?: number[] | null; ownerUid?: number | null } = {},
): 'ok' | 'not_listening' | 'forbidden' {
  if (!multi) return 'ok';
  if (process.platform !== 'linux' && opts.uids === undefined) return 'ok';
  if (!owner) return 'forbidden';
  const ownerUid = opts.ownerUid !== undefined ? opts.ownerUid : ownerUidOf(owner);
  if (ownerUid === null) return 'forbidden';
  const uids = opts.uids !== undefined ? opts.uids : portListenerUids(port);
  if (uids === null) return 'forbidden';
  if (uids.length === 0) return opts.requireListening ? 'not_listening' : 'ok';
  return uids.every((u) => u === ownerUid) ? 'ok' : 'forbidden';
}

export function listShares(person: string | null | undefined, multi: boolean): MeshShare[] {
  return load().filter((s) => canAccessShare(s, person, multi));
}

export function getShare(id: string): MeshShare | undefined {
  return load().find((s) => s.id === id);
}

export function createShare(opts: {
  port: number;
  label?: string;
  owner: string;
  people?: string[];
  task?: string;
  blockedPorts?: number[];
  multi?: boolean;
  now?: number;
}): MeshShare {
  if (!validSharePort(opts.port, opts.blockedPorts ?? [])) {
    throw new Error(`Invalid share port: ${opts.port} (must be 1024–65535 and not a Taskdesk service port).`);
  }
  if (opts.multi) {
    if (!opts.owner) throw new Error('Forbidden: sign in to share a port.');
    if (checkPortOwnership(opts.port, opts.owner, true) === 'forbidden') {
      throw new Error(`Port ${opts.port} is owned by another user and cannot be shared.`);
    }
  }
  const cleanPeople = [...new Set((opts.people ?? []).map((p) => String(p).trim()).filter((p) => p && p !== opts.owner))];
  const label = String(opts.label ?? '').trim().slice(0, 120) || `Port ${opts.port}`;
  const list = load();
  // Reuse an existing share by the same owner on the same port (updating label/people) to avoid duplicate links.
  const existing = list.find((s) => s.owner === opts.owner && s.port === opts.port);
  if (existing) {
    const updated: MeshShare = {
      ...existing,
      label,
      people: cleanPeople,
      ...(opts.task ? { task: opts.task } : {}),
    };
    save(list.map((s) => (s.id === existing.id ? updated : s)));
    return updated;
  }
  const share: MeshShare = {
    id: crypto.randomBytes(8).toString('hex'),
    port: opts.port,
    label,
    owner: opts.owner,
    people: cleanPeople,
    ...(opts.task ? { task: opts.task } : {}),
    createdAt: opts.now ?? Date.now(),
  };
  save([...list, share]);
  return share;
}

export function deleteShare(id: string, person: string | null | undefined, multi: boolean, admin = false): 'deleted' | 'forbidden' | 'not_found' {
  const list = load();
  const found = list.find((s) => s.id === id);
  if (!found) return 'not_found';
  if (!canManageShare(found, person, multi, admin)) return 'forbidden';
  save(list.filter((s) => s.id !== id));
  return 'deleted';
}

/** Builds clean upstream headers, stripping hop-by-hop and Taskdesk credential/identity headers. */
export function forwardHeaders(
  inHeaders: http.IncomingHttpHeaders,
  port: number,
  opts: { upgrade?: boolean } = {},
): Record<string, string | string[]> {
  const connNamed = new Set(
    String(inHeaders.connection ?? '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  );
  const out: Record<string, string | string[]> = {};
  for (const [k, v] of Object.entries(inHeaders)) {
    if (v === undefined) continue;
    const low = k.toLowerCase();
    if (STRIP_CREDENTIALS.has(low)) continue;
    if (low.startsWith('x-taskdesk') || low.startsWith('tailscale-') || low.startsWith('x-forwarded-')) continue;
    if (!opts.upgrade && (HOP_BY_HOP.has(low) || connNamed.has(low))) continue;
    if (opts.upgrade && HOP_BY_HOP.has(low) && low !== 'connection' && low !== 'upgrade') continue;
    out[low] = v;
  }
  out.host = `127.0.0.1:${port}`;
  return out;
}

/** Classifies an upstream error in `proxyShare` so a running server that breaks or sends invalid HTTP is never
 *  misreported as "Nothing is listening on port <port>". */
export function shareUpstreamError(port: number, err: unknown): { status: number; kind: 'not_listening' | 'timeout' | 'upstream'; message: string } {
  const code = typeof (err as NodeJS.ErrnoException | null)?.code === 'string' ? (err as NodeJS.ErrnoException).code! : '';
  const detail = (err instanceof Error ? err.message : typeof err === 'string' ? err : '').trim();
  if (code === 'ECONNREFUSED' || code === 'EHOSTUNREACH' || code === 'ENETUNREACH' || code === 'EADDRNOTAVAIL') {
    return { status: 502, kind: 'not_listening', message: `Nothing is listening on port ${port}.` };
  }
  if (code === 'ETIMEDOUT' || detail === 'Upstream timed out') {
    return { status: 504, kind: 'timeout', message: `Port ${port} did not answer in time.` };
  }
  const why = code && !detail.includes(code) ? `${code}${detail ? `: ${detail}` : ''}` : detail || code || 'upstream error';
  return { status: 502, kind: 'upstream', message: `The server on port ${port} returned an invalid or broken response (${why}).` };
}

/**
 * Proxies an authenticated HTTP request to `127.0.0.1:<share.port>`.
 * - `prefix: false` (default on `<id>.share.*` origins): forwards paths directly at `/`.
 * - `prefix: true` (fallback `/s/<id>/`): rewrites root-relative redirects under `/s/<id>/`.
 * - `sandbox: true` (same-origin fallback on hosts without share subdomains): applies a strict CSP sandbox without
 *   `allow-same-origin` so scripts run in an opaque origin and cannot access Taskdesk's API or WebSocket.
 */
export function proxyShare(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  share: MeshShare,
  rest: string,
  search = '',
  opts: { prefix?: boolean; sandbox?: boolean; multi?: boolean } = {},
) {
  if (opts.multi) {
    const owned = checkPortOwnership(share.port, share.owner, true, { requireListening: true });
    if (owned === 'forbidden') {
      res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' }).end('Forbidden: port is not owned by the share owner.');
      return;
    }
    if (owned === 'not_listening') {
      res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'x-taskdesk-share-error': 'not_listening' }).end(`Nothing is listening on port ${share.port}.`);
      return;
    }
  }
  const upstreamPath = `${rest.startsWith('/') ? rest : `/${rest}`}${search}`;
  const up = http.request(
    {
      hostname: '127.0.0.1',
      port: share.port,
      method: req.method,
      path: upstreamPath,
      headers: forwardHeaders(req.headers, share.port),
      timeout: 30_000,
    },
    (upRes) => {
      const headers: http.OutgoingHttpHeaders = { ...upRes.headers };
      for (const h of HOP_BY_HOP) delete headers[h];
      // Rewrite root-relative redirects back under /s/<id>/ when serving on the prefixed fallback path.
      if (opts.prefix && typeof headers.location === 'string' && headers.location.startsWith('/') && !headers.location.startsWith('//')) {
        headers.location = `${SHARE_PREFIX}${share.id}${headers.location}`;
      }
      if (opts.sandbox) {
        // Same-origin fallback: isolate in an opaque origin so the page can never reach Taskdesk's /api or /ws.
        headers['content-security-policy'] = 'sandbox allow-forms allow-scripts';
      }
      headers['cache-control'] = headers['cache-control'] ?? 'no-store';
      res.writeHead(upRes.statusCode ?? 502, headers);
      upRes.on('error', () => {
        if (!res.destroyed) res.destroy();
      });
      upRes.on('close', () => {
        if (!upRes.complete && !res.writableEnded && !res.destroyed) res.destroy();
      });
      upRes.pipe(res);
    },
  );
  req.on('error', () => {
    up.destroy();
    if (!res.destroyed) res.destroy();
  });
  req.on('close', () => {
    if (!req.complete) up.destroy();
  });
  res.on('close', () => {
    if (!res.writableEnded) up.destroy();
  });
  up.on('timeout', () => up.destroy(new Error('Upstream timed out')));
  up.on('error', (err) => {
    if (res.destroyed) return;
    if (!res.headersSent) {
      const info = shareUpstreamError(share.port, err);
      res.writeHead(info.status, {
        'content-type': 'text/plain; charset=utf-8',
        'cache-control': 'no-store',
        'x-taskdesk-share-error': info.kind,
      });
      res.end(info.message);
    } else {
      res.destroy();
    }
  });
  req.pipe(up);
}

/** Proxies a WebSocket upgrade on a per-share origin (`<id>.share.*`) to `127.0.0.1:<share.port>` (e.g. Vite HMR). */
export function proxyShareUpgrade(
  req: http.IncomingMessage,
  socket: import('node:stream').Duplex,
  head: Buffer,
  share: MeshShare,
  opts: { multi?: boolean } = {},
) {
  if (opts.multi) {
    const owned = checkPortOwnership(share.port, share.owner, true, { requireListening: true });
    if (owned === 'forbidden') {
      socket.end('HTTP/1.1 403 Forbidden\r\nconnection: close\r\ncontent-length: 0\r\n\r\n');
      return;
    }
    if (owned === 'not_listening') {
      socket.end('HTTP/1.1 502 Bad Gateway\r\nconnection: close\r\ncontent-length: 0\r\n\r\n');
      return;
    }
  }
  const headers = forwardHeaders(req.headers, share.port, { upgrade: true });
  const lines = [`${req.method || 'GET'} ${req.url || '/'} HTTP/1.1`];
  for (const [k, v] of Object.entries(headers)) {
    if (Array.isArray(v)) for (const item of v) lines.push(`${k}: ${item}`);
    else lines.push(`${k}: ${v}`);
  }
  const up = net.connect(share.port, '127.0.0.1', () => {
    up.write(`${lines.join('\r\n')}\r\n\r\n`);
    if (head.length) up.write(head);
    up.pipe(socket);
    socket.pipe(up);
  });
  up.on('error', () => {
    if (!socket.destroyed) socket.end('HTTP/1.1 502 Bad Gateway\r\nconnection: close\r\ncontent-length: 0\r\n\r\n');
  });
  socket.on('error', () => up.destroy());
  socket.on('close', () => up.destroy());
  up.on('close', () => socket.destroy());
}

/**
 * A share in the phone app's preview, through the phone listener (mobile.ts): the app's loader (iOS `taskdesk-share://`,
 * Android `https://<id>.share.taskdesk.invalid`) gives each share an origin of its own and asks for `/s/<id>/<page>`
 * with the phone's bearer token. The page is served at its root (no prefix, no sandbox: it never runs on Taskdesk's
 * origin), only to the people who may open the share.
 */
export function servePhoneShare(req: http.IncomingMessage, res: http.ServerResponse, url: URL, person: string | null, multi: boolean) {
  const parsed = parseSharePath(url.pathname);
  const share = parsed ? getShare(parsed.id) : undefined;
  if (!parsed || !share) {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('Share link not found.');
    return;
  }
  if (!canAccessShare(share, person, multi)) {
    res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' }).end('Forbidden');
    return;
  }
  proxyShare(req, res, share, parsed.rest, url.search, { prefix: false, multi });
}
