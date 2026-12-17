// Taskdesk site reports (Cloudflare Worker). A Taskdesk server reports a site that refused its browser when a person
// ticked "Report to Taskdesk" on the blocked-site card (server/siteblock.ts, server/sitereport.ts). The maintainers read
// the counts per site and decide by PR which sites go on Taskdesk's list (server/hardsites.json, docs/hard-sites.md).
// Nothing is approved here: the Worker only counts.
//
// It keeps per (site, server, how, exit): counts and two times, 180 days. `server` is an HMAC of the site with the
// install's own key, so a server's reports of different sites cannot be linked. Request addresses are only used,
// hashed with IP_SALT, for the limits, and deleted within two hours.
// API:
//   POST /v1/report {schema, site, how, exit, listed, version, server}  → {ok}; 400 invalid; 429 too many
//   GET  /v1/tally   Authorization: Bearer <TALLY_TOKEN>                 → {sites: [{site, servers, homeServers, hows, listed, first, last}]}
// Spec and deploy: site-reports/README.md.

export const SCHEMA = 'taskdesk.site-report/1';
export const MAX_BODY = 2048;
export const KEEP_MS = 180 * 24 * 3600_000;
export const LIMIT_PER_HOUR = 60;
export const HOWS = ['cloudflare', 'akamai', 'human', 'imperva', 'datadome', 'kasada', 'denied', 'agent'];
export const EXITS = ['server', 'proxy', 'home'];
const SITE_RE = /^(?=.{3,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,62}$/;
const SERVER_RE = /^[0-9a-f]{32}$/;
const VERSION_RE = /^[0-9A-Za-z.+_-]{1,40}$/;

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

/** A report's body, checked field by field (nothing else is kept). */
export function checkReport(b) {
  if (!b || typeof b !== 'object') return { error: 'invalid' };
  if (b.schema !== SCHEMA) return { error: 'invalid', field: 'schema' };
  if (typeof b.site !== 'string' || !SITE_RE.test(b.site)) return { error: 'invalid', field: 'site' };
  if (!HOWS.includes(b.how)) return { error: 'invalid', field: 'how' };
  if (!EXITS.includes(b.exit)) return { error: 'invalid', field: 'exit' };
  if (typeof b.listed !== 'boolean') return { error: 'invalid', field: 'listed' };
  if (typeof b.version !== 'string' || !VERSION_RE.test(b.version)) return { error: 'invalid', field: 'version' };
  if (typeof b.server !== 'string' || !SERVER_RE.test(b.server)) return { error: 'invalid', field: 'server' };
  return { site: b.site, how: b.how, exit: b.exit, listed: b.listed ? 1 : 0, version: b.version, server: b.server };
}

async function ipKey(req, env) {
  const ip = req.headers.get('cf-connecting-ip') ?? 'unknown';
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(env.IP_SALT || 'taskdesk-site-reports'), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(ip)));
  return [...mac.slice(0, 16)].map((x) => x.toString(16).padStart(2, '0')).join('');
}

/** Counts one report of an address in this hour and says whether it is over the limit. */
async function over(db, key) {
  const now = Math.floor(Date.now() / 1000);
  const bucket = Math.floor(now / 3600);
  const k = `${key}:${bucket}`;
  await db.prepare('INSERT INTO counts (k, n, until) VALUES (?, 1, ?) ON CONFLICT(k) DO UPDATE SET n = n + 1').bind(k, (bucket + 2) * 3600).run();
  const row = await db.prepare('SELECT n FROM counts WHERE k = ?').bind(k).first();
  return (row?.n ?? 0) > LIMIT_PER_HOUR;
}

function sameText(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** The counts per site, newest first: different servers, those that were blocked through a residential IP, and by whom. */
export async function tally(db, now = Date.now()) {
  const { results } = await db.prepare('SELECT site, server, how, exit, listed, first, last FROM reports WHERE last > ?').bind(now - KEEP_MS).all();
  const by = new Map();
  for (const r of results) {
    const s = by.get(r.site) ?? { site: r.site, servers: new Set(), homeServers: new Set(), hows: {}, listed: false, first: r.first, last: r.last };
    s.servers.add(r.server);
    if (r.exit === 'home') s.homeServers.add(r.server);
    s.hows[r.how] = (s.hows[r.how] ?? 0) + 1;
    s.listed ||= !!r.listed;
    s.first = Math.min(s.first, r.first);
    s.last = Math.max(s.last, r.last);
    by.set(r.site, s);
  }
  return [...by.values()].map((s) => ({ ...s, servers: s.servers.size, homeServers: s.homeServers.size })).sort((a, b) => b.servers - a.servers || b.last - a.last);
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (env.PAUSED === '1') return json(503, { ok: false, error: 'paused' });
    if (url.pathname === '/v1/report') {
      if (req.method !== 'POST') return json(405, { ok: false, error: 'method' });
      const text = await req.text();
      if (text.length > MAX_BODY) return json(413, { ok: false, error: 'too-large' });
      let body;
      try {
        body = JSON.parse(text);
      } catch {
        return json(400, { ok: false, error: 'invalid' });
      }
      const r = checkReport(body);
      if (r.error) return json(400, { ok: false, ...r });
      if (await over(env.DB, await ipKey(req, env))) return json(429, { ok: false, error: 'too-many' });
      const now = Date.now();
      await env.DB.prepare(
        'INSERT INTO reports (site, server, how, exit, listed, version, n, first, last) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?) ON CONFLICT(site, server, how, exit) DO UPDATE SET n = n + 1, last = excluded.last, version = excluded.version, listed = excluded.listed',
      )
        .bind(r.site, r.server, r.how, r.exit, r.listed, r.version, now, now)
        .run();
      return json(200, { ok: true });
    }
    if (url.pathname === '/v1/tally') {
      if (req.method !== 'GET') return json(405, { ok: false, error: 'method' });
      const m = /^Bearer (\S+)$/.exec(req.headers.get('authorization') || '');
      if (!env.TALLY_TOKEN || !m || !sameText(m[1], env.TALLY_TOKEN)) return json(401, { ok: false, error: 'unauthorized' });
      return json(200, { ok: true, sites: await tally(env.DB) });
    }
    return json(404, { ok: false, error: 'not-found' });
  },

  async scheduled(_event, env) {
    await env.DB.prepare('DELETE FROM reports WHERE last < ?').bind(Date.now() - KEEP_MS).run();
    await env.DB.prepare('DELETE FROM counts WHERE until < ?').bind(Math.floor(Date.now() / 1000)).run();
  },
};
