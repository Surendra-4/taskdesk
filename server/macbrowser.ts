// Mac mode: the "Taskdesk" Chrome profile, a Chrome of its own next to the person's (never their personal profile), for
// sites the server browser cannot sign in to by itself (passkeys, Touch ID, the iPhone next to the Mac).
//   - "Send login to server": the cookies and local storage of ONE chosen site go to the server's browser profile.
//     Chrome hands out every cookie of the profile; sitefilter.ts keeps only that site's. Values stay in memory, are
//     never written to disk or logged, and travel over HTTPS to the server's own https name or through the desktop
//     app's Taskdesk network proxy (sendTarget).
//   - "Share with the server" (off by default, ends by itself after 2 hours): an SSH reverse tunnel puts this Chrome's
//     DevTools endpoint on a Unix socket on the server (0600, user taskdesk), so server agents can use it as
//     `browser_mac` while the Mac is awake. DevTools listens on 127.0.0.1 here and nowhere else.
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { WebSocket } from 'ws';
import { CdpCaller } from './cdpmux.ts';
import { DATA_DIR } from './store.ts';
import { blockedSite, cookiesForSite, normSite, onSite, sitesOf, storageForSite, type Cookie, type StorageEntry } from './sitefilter.ts';
import { macScript, relayOrigin } from './passkey.ts';

const CONF = path.join(DATA_DIR, 'macbrowser.json');
export const SHARE_MS = 2 * 3600_000;
const REMOTE_SOCKET = '/srv/taskdesk/run/mac-chrome.sock';

/** The dedicated profile. Never Chrome's own data folder (the person's profiles live there). */
export function profileDir(): string {
  return process.env.TASKDESK_CHROME_PROFILE || path.join(os.homedir(), 'Library/Application Support/Taskdesk/chrome-profile');
}

/** Refuses Chrome's default data folders: the person's real profiles must never get a debugging port. */
export function safeProfileDir(dir: string, home = os.homedir()): boolean {
  const d = path.resolve(dir);
  const real = [
    'Library/Application Support/Google/Chrome',
    'Library/Application Support/Google/Chrome Beta',
    'Library/Application Support/Google/Chrome Canary',
    'Library/Application Support/Chromium',
    '.config/google-chrome',
    '.config/chromium',
  ].map((p) => path.join(home, p));
  return !real.some((r) => d === r || d.startsWith(r + path.sep));
}

/** Chrome on purpose: the Taskdesk Chrome profile is driven over CDP (browser_mac) and shares cookies by Chrome's format. */
export function chromeApp(): string {
  return process.env.TASKDESK_MAC_CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
}

/**
 * passkeyProfile / passkeySites: passkeys of these sites live in one of the person's own Chrome profiles (Google
 * Password Manager), which the Taskdesk Chrome never sees. Their requests go to that profile instead (see
 * relayPasskeyOwnChrome). Empty = every passkey goes to the Taskdesk Chrome, as before.
 * passkeyRelayPort: the taskdesk Chrome relay (its extension runs in that profile and drives the tab).
 */
export type Conf = { server: string; ssh: string; passkeyProfile: string; passkeySites: string[]; passkeyRelayPort: number };
export const DEFAULT_RELAY_PORT = 9333;
export function getConf(): Conf {
  try {
    const c = JSON.parse(fs.readFileSync(CONF, 'utf8')) as Partial<Conf>;
    return {
      server: c.server ?? '',
      ssh: c.ssh ?? '',
      passkeyProfile: chromeProfileName(c.passkeyProfile ?? '') ?? '',
      passkeySites: Array.isArray(c.passkeySites) ? c.passkeySites.map((x) => normSite(String(x))).filter((x): x is string => !!x) : [],
      passkeyRelayPort: relayPort(c.passkeyRelayPort) ?? DEFAULT_RELAY_PORT,
    };
  } catch {
    return { server: '', ssh: '', passkeyProfile: '', passkeySites: [], passkeyRelayPort: DEFAULT_RELAY_PORT };
  }
}

/** A Chrome profile folder name as Chrome names them ("Default", "Profile 2"); it ends up on Chrome's command line. */
export const chromeProfileName = (s: string) => (/^(Default|Profile \d{1,3})$/.test(s.trim()) ? s.trim() : null);
const relayPort = (n: unknown) => (typeof n === 'number' && Number.isInteger(n) && n >= 1024 && n <= 65535 ? n : null);

/** The person's own Chrome profile for a passkey request of this host, or null (then the Taskdesk Chrome answers). */
export function ownPasskeyProfile(host: string, conf: Conf = getConf()): string | null {
  if (!conf.passkeyProfile || !conf.passkeySites.length) return null;
  return conf.passkeySites.some((site) => onSite(host, site)) ? conf.passkeyProfile : null;
}

/** "td.example.com" or "https://td.example.com/" → "https://td.example.com". Only https (the server's own https
 *  name). Empty: the server the desktop app shows (sendTarget). */
export function serverUrl(input: string): string | null {
  const s = input.trim();
  if (!s) return null;
  try {
    const u = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`);
    if (u.protocol !== 'https:' || !/^[a-z0-9.-]+$/i.test(u.hostname)) return null;
    return u.origin;
  } catch {
    return null;
  }
}

/** user@host for ssh: letters, digits, . _ - only (it ends up on an ssh command line). */
export const sshTarget = (s: string) => (/^([a-z_][a-z0-9_.-]*@)?[a-z0-9][a-z0-9.-]*$/i.test(s.trim()) ? s.trim() : null);

export function saveConf(patch: Partial<Conf>): Conf {
  const next = { ...getConf() };
  if (patch.server !== undefined) {
    const u = patch.server.trim() ? serverUrl(patch.server) : '';
    if (u === null) throw new Error('The server address is its https address (for example https://myserver.example.com), or leave it empty for the server the desktop app shows.');
    next.server = u;
  }
  if (patch.ssh !== undefined) {
    const t = patch.ssh.trim() ? sshTarget(patch.ssh) : '';
    if (t === null) throw new Error('SSH target: user@host, for example taskdesk@myserver.');
    next.ssh = t;
  }
  if (patch.passkeyProfile !== undefined) {
    const p = patch.passkeyProfile.trim() ? chromeProfileName(patch.passkeyProfile) : '';
    if (p === null) throw new Error('Chrome profile: its folder name, "Default" or "Profile <n>" (chrome://version shows it).');
    next.passkeyProfile = p;
  }
  if (patch.passkeySites !== undefined) {
    const sites = patch.passkeySites.map((x) => normSite(String(x)));
    if (sites.some((x) => !x)) throw new Error('Passkey sites: domains like example.com.');
    next.passkeySites = [...new Set(sites as string[])];
  }
  if (patch.passkeyRelayPort !== undefined) {
    const n = relayPort(patch.passkeyRelayPort);
    if (n === null) throw new Error('Relay port: 1024 to 65535.');
    next.passkeyRelayPort = n;
  }
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(CONF, JSON.stringify(next, null, 2));
  return next;
}

// ---------------------------------------------------------------------------------------------------------------
// The Chrome

let chrome: ChildProcess | null = null;

/** The DevTools port of a running Taskdesk Chrome (from DevToolsActivePort), or null. */
export async function runningPort(dir = profileDir()): Promise<number | null> {
  let port: number;
  try {
    port = Number(fs.readFileSync(path.join(dir, 'DevToolsActivePort'), 'utf8').split('\n')[0]);
  } catch {
    return null;
  }
  if (!port) return null;
  try {
    await version(port);
    return port;
  } catch {
    return null;
  }
}

function version(port: number): Promise<{ Browser: string; webSocketDebuggerUrl: string }> {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/json/version', timeout: 2_000 }, (res) => {
      let s = '';
      res.on('data', (d) => (s += d));
      res.on('end', () => {
        try {
          resolve(JSON.parse(s));
        } catch (e) {
          reject(e as Error);
        }
      });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
  });
}

/** Starts the Taskdesk Chrome (or finds it running). It stays open when the service restarts. */
export async function openChrome(url?: string): Promise<number> {
  const dir = profileDir();
  if (!safeProfileDir(dir)) throw new Error('Refused: that folder is Chrome’s own profile folder. Taskdesk only uses its own profile.');
  const running = await runningPort(dir);
  if (running) {
    if (url) await withBrowser(running, (cdp) => cdp.call('Target.createTarget', { url }));
    return running;
  }
  const bin = chromeApp();
  if (!fs.existsSync(bin)) throw new Error('Google Chrome is not installed (/Applications/Google Chrome.app).');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.rmSync(path.join(dir, 'DevToolsActivePort'), { force: true });
  const args = [
    `--user-data-dir=${dir}`,
    '--remote-debugging-port=0', // a free port, on 127.0.0.1 only (Chrome's default address)
    '--remote-debugging-address=127.0.0.1',
    '--no-first-run',
    '--no-default-browser-check',
    ...(process.env.TASKDESK_MAC_CHROME_HEADLESS === '1' ? ['--headless=new'] : []),
    url ?? 'about:blank',
  ];
  chrome = spawn(bin, args, { detached: true, stdio: 'ignore' });
  chrome.unref();
  for (let i = 0; i < 100; i++) {
    const p = await runningPort(dir);
    if (p) return p;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('The Taskdesk Chrome did not start.');
}

/** Stops the Taskdesk Chrome this service started (tests; the person quits it like any app) and waits until it is gone
 * (at most 10 s), so its profile folder is no longer written to. */
export async function closeChrome(): Promise<void> {
  const c = chrome;
  chrome = null;
  if (!c?.pid || c.exitCode !== null || c.signalCode !== null) return;
  const gone = new Promise<void>((r) => c.once('exit', () => r()));
  try {
    process.kill(c.pid, 'SIGTERM');
  } catch {
    return;
  }
  let t: NodeJS.Timeout | undefined;
  await Promise.race([gone, new Promise((r) => (t = setTimeout(r, 10_000)))]);
  clearTimeout(t);
}

/** A browser-level CDP connection for the duration of fn. */
export async function withBrowser<T>(port: number, fn: (cdp: CdpCaller) => Promise<T>): Promise<T> {
  const v = await version(port);
  const ws = new WebSocket(v.webSocketDebuggerUrl, { maxPayload: 256 * 1024 * 1024 });
  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', reject);
  });
  const cdp = new CdpCaller((t) => ws.send(t));
  ws.on('message', (d) => cdp.receive(d.toString()));
  ws.on('close', () => cdp.failAll('closed'));
  try {
    return await fn(cdp);
  } finally {
    ws.close();
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Send login to server

async function allCookies(cdp: CdpCaller): Promise<Cookie[]> {
  const { cookies } = await cdp.call<{ cookies: Cookie[] }>('Storage.getCookies');
  return cookies;
}

/** Sites with cookies in the Taskdesk profile (names and counts only). */
export async function listSites() {
  const port = await runningPort();
  if (!port) return { running: false, sites: [] };
  return { running: true, sites: await withBrowser(port, async (cdp) => sitesOf(await allCookies(cdp))) };
}

async function evalIn<T>(cdp: CdpCaller, targetId: string, expression: string): Promise<T | null> {
  const { sessionId } = await cdp.call<{ sessionId: string }>('Target.attachToTarget', { targetId, flatten: true });
  try {
    const r = await cdp.call<{ result: { value?: T } }>('Runtime.evaluate', { expression, returnByValue: true }, sessionId);
    return r.result.value ?? null;
  } finally {
    await cdp.call('Target.detachFromTarget', { sessionId }).catch(() => {});
  }
}

/** Local storage of the site's origins, read from tabs that are open on it (else from a background tab on https://<site>/). */
async function siteStorage(cdp: CdpCaller, site: string): Promise<StorageEntry[]> {
  const { targetInfos } = await cdp.call<{ targetInfos: { targetId: string; type: string; url: string }[] }>('Target.getTargets');
  const read = 'JSON.stringify({ origin: location.origin, items: Object.keys(localStorage).map((k) => [k, localStorage.getItem(k)]) })';
  const seen = new Map<string, StorageEntry>();
  for (const t of targetInfos) {
    if (t.type !== 'page') continue;
    let u: URL;
    try {
      u = new URL(t.url);
    } catch {
      continue;
    }
    if (u.protocol !== 'https:' || !onSite(u.hostname, site) || seen.has(u.origin)) continue;
    const v = await evalIn<string>(cdp, t.targetId, read).catch(() => null);
    if (v) seen.set(u.origin, JSON.parse(v) as StorageEntry);
  }
  if (!seen.size) {
    const { targetId } = await cdp.call<{ targetId: string }>('Target.createTarget', { url: `https://${site}/`, background: true });
    try {
      for (let i = 0; i < 40; i++) {
        const v = await evalIn<string>(cdp, targetId, `document.readyState === 'complete' ? ${read} : ''`).catch(() => null);
        if (v) {
          const e = JSON.parse(v) as StorageEntry;
          seen.set(e.origin, e);
          break;
        }
        await new Promise((r) => setTimeout(r, 250));
      }
    } finally {
      await cdp.call('Target.closeTarget', { targetId }).catch(() => {});
    }
  }
  return storageForSite([...seen.values()], site);
}

/** What would go to the server for a site: cookie names and domains, storage origins and key counts (no values). */
export async function preview(siteInput: string) {
  const site = normSite(siteInput);
  if (!site) throw new Error('Type a site, for example stripe.com.');
  const port = await runningPort();
  if (!port) throw new Error('Open the Taskdesk Chrome first and sign in there.');
  return withBrowser(port, async (cdp) => {
    const cookies = cookiesForSite(await allCookies(cdp), site);
    return { site, blocked: blockedSite(site), cookies: cookies.map((c) => ({ name: c.name, domain: c.domain, httpOnly: !!c.httpOnly })) };
  });
}

/**
 * Where "Send login" goes (pure): the server set here, else the server the desktop app shows (`appServer`: its https
 * address, or on the Taskdesk network its proxy on this computer, http://127.0.0.1:<port>, with the proxy's secret from
 * `headersFor`, server/linkedserver.ts meshHeaders). Null: neither.
 */
export function sendTarget(conf: Conf, appServer: string | null, headersFor: (server: string) => Record<string, string>): { server: string; headers: Record<string, string> } | null {
  const server = conf.server || appServer || '';
  if (!server) return null;
  return { server, headers: headersFor(server) };
}

/** Reads the site's cookies + local storage here and posts them to the server's browser profile. */
export async function sendToServer(siteInput: string, profile = 'default', fetchImpl: typeof fetch = fetch, target: { server: string; headers: Record<string, string> } | null = sendTarget(getConf(), null, () => ({}))) {
  const site = normSite(siteInput);
  if (!site) throw new Error('Type a site, for example stripe.com.');
  const no = blockedSite(site);
  if (no) throw new Error(no);
  if (!target) throw new Error('Connect the desktop app to your Taskdesk server first, or set the server address here.');
  const { server } = target;
  const port = await runningPort();
  if (!port) throw new Error('Open the Taskdesk Chrome first and sign in there.');
  const { cookies, storage } = await withBrowser(port, async (cdp) => ({ cookies: cookiesForSite(await allCookies(cdp), site), storage: await siteStorage(cdp, site) }));
  if (!cookies.length && !storage.length) throw new Error(`No login for ${site} in the Taskdesk Chrome: sign in there first.`);
  const res = await fetchImpl(`${server}/api/browser/${encodeURIComponent(profile)}/import`, {
    method: 'POST',
    headers: { ...target.headers, 'x-taskdesk': '1', 'content-type': 'application/json' },
    body: JSON.stringify({ site, cookies, storage }),
    signal: AbortSignal.timeout(90_000),
  });
  const data = (await res.json().catch(() => ({}))) as { error?: string; cookies?: number; storage?: number; check?: { finalUrl: string; signedOut: boolean } | null };
  if (!res.ok) throw new Error(data.error ?? `The server answered HTTP ${res.status}.`);
  // Site and counts only.
  console.log(`[macbrowser] sent the login for ${site} to the server: ${cookies.length} cookies, ${storage.length} storage origin(s)`);
  return { site, cookies: data.cookies ?? cookies.length, storage: data.storage ?? storage.length, check: data.check ?? null };
}

// ---------------------------------------------------------------------------------------------------------------
// Share with the server (SSH reverse tunnel to a Unix socket)

type Share = { proc: ChildProcess; until: number; timer: NodeJS.Timeout; target: string; startedAt: number };
let share: Share | null = null;
let shareError: string | null = null;

/** The ssh arguments of the tunnel (exported for the tests). */
export function tunnelArgs(target: string, port: number, remoteSocket = REMOTE_SOCKET): string[] {
  return [
    '-N',
    '-T',
    '-o', 'ExitOnForwardFailure=yes',
    '-o', 'ServerAliveInterval=15',
    '-o', 'ServerAliveCountMax=3',
    '-o', 'BatchMode=yes',
    '-o', 'StreamLocalBindUnlink=yes',
    '-o', 'ClearAllForwardings=no',
    '-R', `${remoteSocket}:127.0.0.1:${port}`,
    target,
  ];
}

export function shareStatus() {
  return share ? { on: true, until: share.until, target: share.target, error: null } : { on: false, until: null, target: getConf().ssh || null, error: shareError };
}

export function stopShare(reason?: string) {
  if (!share) return;
  const s = share;
  share = null;
  clearTimeout(s.timer);
  try {
    s.proc.kill('SIGTERM');
  } catch {}
  if (reason) shareError = reason;
}

export async function startShare(): Promise<ReturnType<typeof shareStatus>> {
  const target = getConf().ssh;
  if (!target) throw new Error('Set the SSH target first (for example taskdesk@myserver).');
  if (share) return shareStatus();
  const port = await openChrome();
  // A second click while Chrome opened: the first one started the tunnel already (one ssh, which stopShare can end).
  if (share) return shareStatus();
  shareError = null;
  const proc = spawn(process.env.TASKDESK_SSH_BIN || 'ssh', tunnelArgs(target, port, process.env.TASKDESK_MAC_REMOTE_SOCKET || REMOTE_SOCKET), { stdio: ['ignore', 'ignore', 'pipe'] });
  let err = '';
  proc.stderr?.on('data', (d: Buffer) => (err = (err + d.toString()).slice(-400)));
  const timer = setTimeout(() => stopShare('Sharing ended after 2 hours.'), SHARE_MS);
  timer.unref();
  share = { proc, until: Date.now() + SHARE_MS, timer, target, startedAt: Date.now() };
  // ssh missing (a wrong TASKDESK_SSH_BIN): without a listener the 'error' event would end the service.
  proc.on('error', (e) => {
    if (share?.proc === proc) stopShare(`Could not start ssh: ${e.message}`);
  });
  proc.on('exit', (code) => {
    if (share?.proc !== proc) return;
    clearTimeout(share.timer);
    share = null;
    shareError = `The tunnel closed (${code ?? 'signal'})${err.trim() ? `: ${err.trim().split('\n').pop()}` : ''}`;
  });
  // ExitOnForwardFailure: a refused forward ends ssh within a few seconds.
  await new Promise((r) => setTimeout(r, 2_500));
  if (!share) throw new Error(shareError ?? 'The tunnel did not start.');
  return shareStatus();
}

export async function macBrowserStatus() {
  const dir = profileDir();
  const port = await runningPort(dir);
  return { profile: dir, running: !!port, ...getConf(), share: shareStatus() };
}

// ---------------------------------------------------------------------------------------------------------------
// Passkeys for the server browser (passkey.ts): the server's request, confirmed here with the Mac's own passkeys

/** The Taskdesk Chrome's process id (the one listening on its DevTools port). */
function chromePid(port: number): string | null {
  try {
    const pid = execFileSync('/usr/sbin/lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t'], { encoding: 'utf8', timeout: 3_000 }).trim().split('\n')[0];
    return /^\d+$/.test(pid) ? pid : null;
  } catch {
    return null;
  }
}

/** Brings the Taskdesk Chrome to the front (macOS shows the passkey sheet in its window). */
function activateChrome(pid: string | null) {
  if (!pid) return;
  try {
    execFileSync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', `ObjC.import('AppKit'); $.NSRunningApplication.runningApplicationWithProcessIdentifier(${pid}).activateWithOptions(3)`], { timeout: 3_000, stdio: 'ignore' });
  } catch {
    // the notification still tells the person where to look
  }
}

/** A notification: the passkey sheet waits in the Taskdesk Chrome (another Space, a full-screen app in front). */
function notifyPasskey(host: string, where = 'the Taskdesk Chrome window') {
  try {
    execFileSync('/usr/bin/osascript', ['-e', `display notification "Confirm it in ${where} (Touch ID)." with title "Passkey for ${host.replace(/[^a-z0-9.:-]/gi, '')}" sound name "Glass"`], { timeout: 3_000, stdio: 'ignore' });
  } catch {
    // no notification
  }
}

/**
 * One passkey request from the server browser: a tab of the same origin in the Taskdesk Chrome, the same call there,
 * the answer back as JSON ({credential} or {error}). The tab closes afterwards.
 */
export async function relayPasskey(req: { origin?: unknown; op?: unknown; publicKey?: unknown }, timeoutMs = 120_000): Promise<string> {
  const origin = relayOrigin(req.origin);
  if (!origin || (req.op !== 'get' && req.op !== 'create') || !req.publicKey || typeof req.publicKey !== 'object') throw new Error('bad passkey request');
  const op = req.op;
  const own = ownPasskeyProfile(new URL(origin).hostname);
  if (own) return relayPasskeyOwnChrome(origin, op, req.publicKey, own, getConf().passkeyRelayPort, timeoutMs);
  // Chrome opened only for this request quits when it is done: a Taskdesk Chrome left running is the one macOS hands
  // every clicked link to (the first running Chrome gets them), and it has none of the person's sign-ins.
  if (!relaysRunning && !(await runningPort())) closeAfterRelay = true;
  relaysRunning++;
  let port: number;
  try {
    port = await openChrome();
  } catch (e) {
    await relayDone(null);
    throw e;
  }
  return withBrowser(port, async (cdp) => {
    // A small page of the site, not the site itself: a sign-in page could start its own passkey request.
    const { targetId } = await cdp.call<{ targetId: string }>('Target.createTarget', { url: 'about:blank' });
    try {
      const { sessionId } = await cdp.call<{ sessionId: string }>('Target.attachToTarget', { targetId, flatten: true });
      const evalHere = <T>(expression: string, ms = 10_000) => cdp.call<{ result: { value?: T } }>('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true }, sessionId, ms).then((r) => r.result.value);
      // Some sites send a page to another origin on the Mac (a sign-in or country redirect), so several small pages of
      // the site are tried in turn; the site's start page comes last (it is the most likely to redirect).
      // A password manager's extension (1Password) answers the call with its own sheet, which it draws into the page:
      // on a plain-text page (robots.txt) it cannot, and the call hangs without any prompt. So an HTML page of the site
      // wins; a text page of the site is only the last resort.
      let at: string | undefined;
      let fallback: string | undefined;
      for (const path of RELAY_PATHS) {
        await cdp.call('Page.navigate', { url: `${origin}${path}` }, sessionId).catch(() => {});
        at = undefined;
        for (let i = 0; i < 75; i++) {
          await new Promise((r) => setTimeout(r, 200));
          at = await evalHere<string>(`document.readyState === 'complete' && location.protocol !== 'about:' ? location.origin + ' ' + document.contentType : ''`).catch(() => '');
          if (at) break;
        }
        const [where, type] = (at ?? '').split(' ');
        at = where;
        if (at !== origin) continue;
        if (type === 'text/html') break;
        fallback ??= path;
        at = undefined;
      }
      if (at !== origin && fallback) {
        await cdp.call('Page.navigate', { url: `${origin}${fallback}` }, sessionId).catch(() => {});
        for (let i = 0; i < 75 && at !== origin; i++) {
          await new Promise((r) => setTimeout(r, 200));
          at = await evalHere<string>(`document.readyState === 'complete' && location.protocol !== 'about:' ? location.origin : ''`).catch(() => '');
        }
      }
      if (at !== origin) return JSON.stringify({ error: { name: 'SecurityError', message: `${origin} did not open on the computer (it went to ${at || 'nowhere'}).` } });
      await cdp.call('Emulation.setFocusEmulationEnabled', { enabled: true }, sessionId).catch(() => {});
      await cdp.call('Page.bringToFront', {}, sessionId).catch(() => {});
      const pid = chromePid(port);
      activateChrome(pid);
      notifyPasskey(new URL(origin).host);
      const pending = evalHere<unknown>(macScript(op, req.publicKey), timeoutMs + 5_000);
      // Once more after the sheet opened: the person may have clicked elsewhere meanwhile.
      setTimeout(() => activateChrome(pid), 1_500).unref();
      const answer = await pending;
      return JSON.stringify(answer ?? { error: { name: 'NotAllowedError', message: 'No answer from Chrome.' } });
    } finally {
      await cdp.call('Target.closeTarget', { targetId }).catch(() => {});
    }
  }).finally(() => relayDone(port));
}

/** The pages of a site the relay opens to make the call there, in order: the first HTML page that stays on the origin
 *  wins (a not-found page is HTML on most sites and starts no sign-in of its own), else the first page on the origin. */
export const RELAY_PATHS = ['/.well-known/taskdesk-passkey-relay', '/robots.txt', '/.well-known/passkey-endpoints', '/favicon.ico', '/'];

let relaysRunning = 0;
let closeAfterRelay = false;

/** The end of one passkey request: the last one quits the Taskdesk Chrome when a request opened it (not while it is shared). */
async function relayDone(port: number | null) {
  relaysRunning = Math.max(0, relaysRunning - 1);
  if (relaysRunning || !closeAfterRelay) return;
  closeAfterRelay = false;
  if (share || !port) return;
  await withBrowser(port, (cdp) => cdp.call('Browser.close')).catch(() => {});
}

/** How long the tab in the person's own Chrome may take to show up and load. */
const OWN_TAB_WAIT_MS = 15_000;

/**
 * The same request in one of the person's own Chrome profiles (passkeyProfile), for the sites set up for it: their
 * passkeys live in that profile's Google Password Manager. Chrome's own binary hands `--profile-directory=<profile>
 * <url>` to the running Chrome, which opens the tab in front, in a window of that profile (the passkey dialog belongs to
 * the tab, so it must be the visible one). The taskdesk Chrome relay, whose extension runs in that profile, then makes
 * the call in the tab. The relay never sees another profile; a tab that does not show up there is an error, never a
 * fallback to another profile. The URL carries a one-time marker so only our own tab is used, and the tab closes after.
 */
export async function relayPasskeyOwnChrome(origin: string, op: 'get' | 'create', publicKey: unknown, profile: string, relay: number, timeoutMs: number): Promise<string> {
  const fail = (message: string, name = 'NotAllowedError') => JSON.stringify({ error: { name, message } });
  const marker = `taskdesk-passkey-${randomUUID()}`;
  const url = `${origin}/robots.txt#${marker}`;
  try {
    await version(relay);
  } catch {
    return fail(`Your Chrome is not reachable (the taskdesk Chrome relay on 127.0.0.1:${relay} is off). Start it with: taskdesk chrome relay`);
  }
  const bin = chromeApp();
  if (!fs.existsSync(bin)) return fail('Google Chrome is not installed (/Applications/Google Chrome.app).');
  spawn(bin, [`--profile-directory=${profile}`, url], { detached: true, stdio: 'ignore' }).unref();
  return withBrowser(relay, async (cdp) => {
    type Info = { targetId: string; type: string; url: string };
    let target: Info | undefined;
    for (let waited = 0; waited < OWN_TAB_WAIT_MS && !target; waited += 250) {
      const { targetInfos } = await cdp.call<{ targetInfos: Info[] }>('Target.getTargets').catch(() => ({ targetInfos: [] as Info[] }));
      target = targetInfos.find((t) => t.type === 'page' && t.url.endsWith(`#${marker}`));
      if (!target) await new Promise((r) => setTimeout(r, 250));
    }
    if (!target) return fail(`${origin} did not open in your Chrome profile "${profile}" (is the taskdesk relay extension on in that profile?).`);
    const { targetId } = target;
    try {
      const { sessionId } = await cdp.call<{ sessionId: string }>('Target.attachToTarget', { targetId, flatten: true });
      const evalHere = <T>(expression: string, ms = 10_000) => cdp.call<{ result: { value?: T } }>('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true }, sessionId, ms).then((r) => r.result.value);
      let at: string | undefined;
      for (let waited = 0; waited < OWN_TAB_WAIT_MS && !at; waited += 200) {
        at = await evalHere<string>(`document.readyState === 'complete' ? location.origin : ''`).catch(() => '');
        if (!at) await new Promise((r) => setTimeout(r, 200));
      }
      if (at !== origin) return fail(`${origin} did not open in your Chrome (it went to ${at || 'nowhere'}).`, 'SecurityError');
      await cdp.call('Emulation.setFocusEmulationEnabled', { enabled: true }, sessionId).catch(() => {});
      notifyPasskey(new URL(origin).host, 'your Chrome');
      const answer = await evalHere<unknown>(macScript(op, publicKey), timeoutMs + 5_000);
      return JSON.stringify(answer ?? { error: { name: 'NotAllowedError', message: 'No answer from Chrome.' } });
    } finally {
      await cdp.call('Target.closeTarget', { targetId }).catch(() => {});
    }
  });
}
