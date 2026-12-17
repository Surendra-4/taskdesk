// Where this service runs: on the person's Mac (the default) or on a Linux server (TASKDESK_MODE=server).
// Server mode has no Keychain, no Electron app, no keep awake and no local Chrome.
// Everything Mac-only checks the flags below, so the Mac behaves exactly as before when TASKDESK_MODE is not set.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export type Mode = 'mac' | 'server';

export const MODE: Mode = process.env.TASKDESK_MODE === 'server' ? 'server' : 'mac';
export const isServer = () => MODE === 'server';
/** Several people share this service (<DATA_DIR>/people.json exists, see people.ts). Off on a normal Mac or server. */
export { isMultiplayer } from './people.ts';

const server = MODE === 'server';

/** What this machine can do. On the Mac all of it. */
export const caps = {
  /** macOS Keychain (`security`) and taskdesk accounts. */
  keychain: !server,
  /** The Electron app shell (window tiling, the app menu). */
  electron: !server,
  /** Keep awake while tasks work (pmset on macOS, systemd-inhibit on Linux, SetThreadExecutionState on Windows). */
  awake: !server,
  /** Local speech to text with whisper.cpp (dictate.ts still needs whisper-server and the model). On by default, also on
   *  a server, where install-server.sh builds it; TASKDESK_DICTATION=0 turns it off there. */
  dictation: !server || process.env.TASKDESK_DICTATION !== '0',
  /** The person's Chrome next to the app (Claude in Chrome, the chrome-devtools relay). */
  chromeLocal: !server,
};

/** The service runs from the desktop app (macOS, Linux; electron/localservice.cjs sets TASKDESK_DESKTOP to the app's
 *  version): it updates with the app, there is no ~/.taskdesk/app checkout or update job. */
export const desktopService = () => !server && !!process.env.TASKDESK_DESKTOP;

/** A test instance (CONTRIBUTING.md: `TASKDESK_DATA=/tmp/td-dev …`): its data folder is not where an installed Taskdesk
 *  keeps it (~/.taskdesk on a computer and in the desktop app, /srv/taskdesk/data from install-server.sh). It still sees
 *  the developer's own ~/.claude, so it must never rewrite it (memory adopt, #2964). */
export function testInstance(env: NodeJS.ProcessEnv = process.env, home = os.homedir()): boolean {
  if (!env.TASKDESK_DATA) return false;
  const data = path.resolve(env.TASKDESK_DATA);
  if (data === path.resolve(home, '.taskdesk')) return false;
  return !(env.TASKDESK_MODE === 'server' && data === '/srv/taskdesk/data');
}

/** The name of the machine the service runs on, as the UI and the agents see it: outside server mode "This computer",
 *  since the desktop app runs this service on Linux too (web/mode.ts says the same). */
export const hubName = () => (server ? os.hostname() : 'This computer');

/** Extra Host names the API and the web UI answer to in server mode (TASKDESK_PUBLIC_HOSTS, comma list),
 * for example the server's own https name behind a reverse proxy. Empty on the Mac. */
export function publicHosts(): string[] {
  if (!server) return [];
  return (process.env.TASKDESK_PUBLIC_HOSTS ?? '')
    .split(',')
    .map((h) => h.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/:\d+$/, ''))
    .filter((h) => /^[a-z0-9.-]+$/.test(h));
}

/** The process status (/proc/self/status) says NoNewPrivs: then sudo cannot become root, in this process and in
 *  everything it starts (systemd NoNewPrivileges, deploy/taskdesk.service). Off Linux there is no such file. */
export function noNewPrivs(status?: string): boolean {
  let s = status;
  if (s === undefined) {
    try {
      s = fs.readFileSync('/proc/self/status', 'utf8');
    } catch {
      return false;
    }
  }
  return /^NoNewPrivs:\s*1\s*$/m.test(s);
}

/**
 * Server mode: sudo always fails for the agents and in the embedded terminal, read from the real flag of this process,
 * which every child inherits (single user: deploy/taskdesk.service sets NoNewPrivileges=yes). A shared server runs the
 * service with NoNewPrivileges=no (scripts/install-server.sh's drop-in, for the setuid sudo of the taskdesk-as
 * wrapper), so this stays false there: deploy/taskdesk-as sets NoNewPrivileges=yes only on the units of people not in
 * /etc/taskdesk/people.sudo, and people with sudo (add-person.sh --sudo) can run `sudo -n …` in their units.
 */
export const sudoBlocked = () => server && noNewPrivs();

/**
 * Managed Taskdesk Cloud account URL (e.g. https://app.taskdesk.dev) when this server is hosted by Taskdesk Cloud.
 * Reads TASKDESK_CLOUD_URL, or falls back to the hosted AI gateway URL (TASKDESK_OPENAI_BASE_URL ending in /ai/v1 with
 * a tdai_ token) for managed servers provisioned before TASKDESK_CLOUD_URL was written to /etc/taskdesk/env.
 */
export function cloudAccountUrl(env: NodeJS.ProcessEnv = process.env): string | null {
  if (env.TASKDESK_MODE !== 'server') return null;
  const raw = env.TASKDESK_CLOUD_URL?.trim();
  const inferred =
    !raw && /^tdai_/.test(env.TASKDESK_SECRET_OPENAI_KEY ?? '') && env.TASKDESK_OPENAI_BASE_URL?.trim().endsWith('/ai/v1')
      ? env.TASKDESK_OPENAI_BASE_URL.trim().slice(0, -'/ai/v1'.length)
      : null;
  const candidate = raw || inferred;
  if (!candidate) return null;
  try {
    const u = new URL(candidate);
    return u.protocol === 'https:' ? u.origin : null;
  } catch {
    return null;
  }
}
