import { checkPortOwnership } from './meshshare.ts';
import { isMultiplayer, listPeople } from './people.ts';

// Finish a browser sign-in for a program on this machine when the browser runs elsewhere (server mode: the person's
// Mac or iPhone). Claude Code's /mcp logins, Codex and other CLIs wait for the browser on http://localhost:<port>/…;
// on a server that address does not load in the person's browser. The person pastes the address the browser ended
// on, and Taskdesk opens it here, where the waiting program gets it. Only http://localhost / 127.0.0.1 / [::1]
// with a port the program opened, never Taskdesk's own or internal service ports, and only an address with the
// sign-in's code (or error); in multiplayer mode on Linux the listening socket must belong to the caller's Linux user;
// GET only, no redirects followed, and only for the person (routes/connectors.ts), never an agent.
const OWN_PORTS = () => new Set([Number(process.env.TASKDESK_PORT ?? 5270), Number(process.env.TASKDESK_MOBILE_PORT ?? 5272)]);
const BLOCKED_CALLBACK_PORTS = () =>
  new Set([
    ...OWN_PORTS(),
    Number(process.env.BRIDGE_EXT_PORT ?? 5710),
    Number(process.env.BRIDGE_CLIENT_PORT ?? 9333),
    Number(process.env.CHROME_DEBUG_PORT ?? 9222),
    Number(process.env.TASKDESK_GATEWAY_PORT ?? 7400),
    50443,
    ...listPeople().map((p) => p.gateway.port),
  ]);

/** The callback URL to open here, or an error for the person. */
export function callbackUrl(input: string): { url: URL } | { error: string } {
  let u: URL;
  try {
    u = new URL(input.trim());
  } catch {
    return { error: 'That is not an address. Copy the whole address from the browser’s address bar.' };
  }
  if (u.protocol !== 'http:') return { error: 'Only http://localhost addresses: the page the browser could not open after the sign-in.' };
  if (!['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)) return { error: 'Only localhost addresses: the page the browser could not open after the sign-in.' };
  const port = Number(u.port);
  if (!port || port < 1024 || BLOCKED_CALLBACK_PORTS().has(port)) return { error: 'That port is not a sign-in waiting here.' };
  if (u.username || u.password) return { error: 'The address must not contain a user or password.' };
  // A sign-in comes back with a code (or an error): any other local address is not one, and is never opened here.
  if (!u.searchParams.get('code') && !u.searchParams.get('error')) return { error: 'That is not the address a sign-in came back to: it has no code. Copy the whole address from the browser’s address bar.' };
  return { url: u };
}

/** Opens the callback here. Returns a short line for the person (never the page or the code). */
export async function finishCallback(
  input: string,
  opts: { person?: string | null; multi?: boolean; checkPort?: typeof checkPortOwnership } = {},
): Promise<{ ok: boolean; message: string }> {
  const c = callbackUrl(input);
  if ('error' in c) return { ok: false, message: c.error };
  const multi = opts.multi ?? isMultiplayer();
  if (multi) {
    const check = opts.checkPort ?? checkPortOwnership;
    if (check(Number(c.url.port), opts.person ?? '', true, { requireListening: true }) !== 'ok') {
      return { ok: false, message: 'Nothing waits on that address here (the sign-in timed out or was finished). Start it again.' };
    }
  }
  try {
    const r = await fetch(c.url, { redirect: 'manual', signal: AbortSignal.timeout(15_000) });
    await r.body?.cancel().catch(() => {});
    if (r.status >= 200 && r.status < 400) return { ok: true, message: 'Sign-in finished. Check the terminal: the program should say it is signed in.' };
    return { ok: false, message: `The program here answered ${r.status}. Start the sign-in again and paste the new address.` };
  } catch {
    return { ok: false, message: 'Nothing waits on that address here (the sign-in timed out or was finished). Start it again.' };
  }
}

// Multiplayer: a connector sign-in for a person's taskdesk gateway, entirely in the browser. Taskdesk asks the
// person's kit for the authorize link with the redirect https://<public host>/oauth/cb/<person>/<connector>; the
// provider sends the browser back there, and Taskdesk hands that full address to the person's kit, which checks the
// state, exchanges the code with its own PKCE verifier and stores the login. No code or token is kept here.
const SEGMENT = /^[a-z0-9][a-z0-9._-]{0,79}$/i;

/** The redirect address for a person's connector sign-in, on a public name (and port: the server's own sign-in
 *  address on its Taskdesk network name, signinreturn.ts). */
export function gatewayRedirect(host: string, person: string, connector: string, port?: number): string | null {
  const h = host.toLowerCase();
  if (!/^[a-z0-9.-]+$/.test(h) || !SEGMENT.test(person) || !SEGMENT.test(connector)) return null;
  if (port !== undefined && (!Number.isInteger(port) || port < 0 || port > 65535)) return null;
  return `https://${h}${port && port !== 443 ? `:${port}` : ''}/oauth/cb/${encodeURIComponent(person)}/${encodeURIComponent(connector)}`;
}

// The desktop app joined to the server's Taskdesk network (docs/mesh.md): the server's name there resolves only in the
// app's own proxy, and a mesh-only server (the install script's default) has no other name a browser can open. The app
// then receives the provider's answer itself, on a one-shot listener at http://127.0.0.1:<port>/oauth/cb (RFC 8252
// loopback redirect, electron/oauthcallback.cjs), and hands the full address to POST /api/logins/finish over the
// network. Only that exact form, a port the app opened (never Taskdesk's own ports), no query, user or fragment.
export const LOOPBACK_PATH = '/oauth/cb';

/** The loopback redirect a desktop app asked for, normalized, or null for anything else. */
export function loopbackRedirect(input: string): string | null {
  let u: URL;
  try {
    u = new URL(String(input).trim());
  } catch {
    return null;
  }
  if (u.protocol !== 'http:' || u.hostname !== '127.0.0.1' || u.pathname !== LOOPBACK_PATH) return null;
  const port = Number(u.port);
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || OWN_PORTS().has(port)) return null;
  if (u.username || u.password || u.search || u.hash) return null;
  return `${u.origin}${u.pathname}`;
}

/** The full address the desktop app's listener got (code and state, or an error and state), or null. */
export function loopbackCallback(input: string): string | null {
  let u: URL;
  try {
    u = new URL(String(input).trim());
  } catch {
    return null;
  }
  if (!loopbackRedirect(`${u.origin}${u.pathname}`) || u.username || u.password || u.hash) return null;
  if (u.search.length > 8192) return null;
  const q = u.searchParams;
  if (!q.get('state') || (!q.get('code') && !q.get('error'))) return null;
  return `${u.origin}${u.pathname}${u.search}`;
}

/** The pieces of /oauth/cb/<person>/<connector>?… and the full address the kit gets, or null for anything else. */
export function gatewayCallback(host: string, pathname: string, search: string, port?: number): { person: string; connector: string; url: string } | null {
  const m = /^\/oauth\/cb\/([^/]+)\/([^/]+)\/?$/.exec(pathname);
  if (!m) return null;
  let person: string;
  let connector: string;
  try {
    person = decodeURIComponent(m[1]);
    connector = decodeURIComponent(m[2]);
  } catch {
    return null;
  }
  const base = gatewayRedirect(host, person, connector, port);
  if (!base || search.length > 8192 || /[\s\0]/.test(search)) return null;
  const q = new URLSearchParams(search);
  // A provider answers with a code and a state, or with an error; nothing else is a sign-in coming back.
  if (!q.get('state') || (!q.get('code') && !q.get('error'))) return null;
  return { person, connector, url: `${base}${search.startsWith('?') ? search : `?${search}`}` };
}

// Server mode: a sign-in finished in the server browser comes back from this machine itself, which acts as nobody
// (identity.ts fromThisMachine), not as the person who signed in. Such a callback
// counts only for a sign-in Taskdesk started for that person and connector in the last 15 minutes, matched by its
// state (single use); the person's kit then checks the state and its PKCE verifier again.
const SIGNIN_MS = 15 * 60_000;
const startedSignins = new Map<string, { person: string; connector: string; until: number }>();

const stateOf = (url: string): string | null => {
  try {
    return new URL(url).searchParams.get('state') || null;
  } catch {
    return null;
  }
};

/** Remembers a sign-in Taskdesk started (the provider's authorize address with its state). */
export function rememberSignin(authorizeUrl: string, person: string, connector: string, now = Date.now()): void {
  for (const [k, v] of startedSignins) if (v.until <= now) startedSignins.delete(k);
  const state = stateOf(authorizeUrl);
  if (state) startedSignins.set(state, { person, connector, until: now + SIGNIN_MS });
}

/** Is this callback address the answer to a sign-in started for that person and connector? Single use. */
export function takeSignin(callbackUrl: string, person: string, connector: string, now = Date.now()): boolean {
  const state = stateOf(callbackUrl);
  const s = state ? startedSignins.get(state) : undefined;
  if (!state || !s) return false;
  startedSignins.delete(state);
  return s.until > now && s.person === person && s.connector === connector;
}
