'use strict';
// Which agent CLIs this computer has ready, for the server's placement (server/agentready.ts): a task on an engine
// whose command is missing here (or, where a file tells it cheaply, not signed in) never goes to this computer.
//
// The server names the commands it may start here (`ready` message: `agents`, e.g. claude, agy, kiro-cli); this
// computer answers in its hello and stats with `agents: {<command>: {cli, signedIn?}}`. Only file checks: whether the
// command is in a folder of the PATH a session gets (the login shell's, as the channel's spawn resolves it with
// `command -v`, plus ~/.local/bin and the usual install folders), and for agy whether its sign-in file is there. Nothing
// is run for a command, no file is read, and the names the server sends are plain command names (BIN), so a server
// learns nothing but these booleans.
//
// One module for the Mac's service (server/macagent.ts) and the desktop app on Windows and Linux
// (electron/computeragent.cjs). Pure parts tested in agentsready.test.cjs.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');

/** A plain command name: no path, no shell characters. */
const BIN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const MAX = 40;
/** Sign-in files (inside the home) of the commands that keep one where a check costs nothing: agy keeps its Google
 *  sign-in there (server/providers.ts googleAccountEmail reads the same file). A command not listed: unknown. */
const SIGN_IN = { agy: ['.gemini/antigravity-cli/antigravity-oauth-token'] };
/** How often the answer is checked again (the stats go every minute). */
const TTL_MS = 5 * 60_000;
/** How often the login shell's PATH is read again. */
const PATH_TTL_MS = 30 * 60_000;
const MARK = '__TASKDESK_PATH__';

/** The commands the server sent, checked (unknown things dropped). */
function binsOf(list) {
  if (!Array.isArray(list)) return [];
  return [...new Set(list.filter((b) => typeof b === 'string' && BIN.test(b)))].slice(0, MAX);
}

/** The PATH printed by the login shell (between other output of the person's shell files). */
function pathFromShell(out) {
  const line = String(out || '').split('\n').find((l) => l.startsWith(MARK));
  const v = line ? line.slice(MARK.length).trim() : '';
  return v || null;
}

/** The folders a session's command is looked up in, first match wins (as the spawn resolves it). */
function dirsOf({ home, loginPath = null, envPath = '', platform = process.platform }) {
  const win = platform === 'win32';
  const sep = win ? ';' : ':';
  const own = [path.join(home, '.local', 'bin'), ...(win ? [] : ['/opt/homebrew/bin', '/usr/local/bin'])];
  return [...new Set([...own, ...String(loginPath || '').split(sep), ...String(envPath || '').split(sep)].filter(Boolean))];
}

/** `{<command>: {cli, signedIn?}}` for these commands. `exists`: the file check (tests give their own). */
function agentsHere(bins, { home, dirs, platform = process.platform, exists = fs.existsSync }) {
  const win = platform === 'win32';
  const join = win ? path.win32.join : path.posix.join;
  const out = {};
  for (const bin of binsOf(bins)) {
    const names = win ? [`${bin}.exe`, `${bin}.cmd`] : [bin];
    const cli = dirs.some((d) => names.some((n) => exists(join(d, n))));
    const files = SIGN_IN[bin];
    out[bin] = files ? { cli, signedIn: cli && files.some((f) => exists(join(home, ...f.split('/')))) } : { cli };
  }
  return out;
}

/** What a computer sent, checked; null when it sent nothing usable (an older app). For the server. */
function agentsThereOf(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const out = {};
  let n = 0;
  for (const [k, e] of Object.entries(v)) {
    if (n >= MAX) break;
    if (!BIN.test(k) || !e || typeof e !== 'object' || typeof e.cli !== 'boolean') continue;
    out[k] = typeof e.signedIn === 'boolean' ? { cli: e.cli, signedIn: e.cli && e.signedIn } : { cli: e.cli };
    n++;
  }
  return out;
}

/** The login shell's PATH (Mac and Linux), null on Windows or when the shell does not answer in 5 s. */
function readLoginPath({ env = process.env, platform = process.platform, run = execFile } = {}) {
  if (platform === 'win32') return Promise.resolve(null);
  const shell = env.SHELL || (platform === 'darwin' ? '/bin/zsh' : '/bin/bash');
  return new Promise((resolve) => {
    try {
      run(shell, ['-lc', `printf '\\n${MARK}%s\\n' "$PATH"`], { timeout: 5000, windowsHide: true, env }, (e, out) => resolve(e ? null : pathFromShell(out)));
    } catch {
      resolve(null);
    }
  });
}

/**
 * The checker of one computer: `setBins` with the server's list (each `ready`), `now()` the last answer (null before
 * the first list; checks again in the background once it is older than TTL_MS), `refresh()` checks now.
 */
function createAgentsCheck({ home = os.homedir(), env = process.env, platform = process.platform, exists = fs.existsSync, loginPath = () => readLoginPath({ env, platform }), now = Date.now } = {}) {
  let bins = [];
  let last = null;
  let at = 0;
  let shellPath = null;
  let shellAt = -Infinity;
  let running = null;
  const refresh = async () => {
    if (running) return running;
    running = (async () => {
      if (now() - shellAt > PATH_TTL_MS) {
        shellPath = await loginPath().catch(() => null);
        shellAt = now();
      }
      const dirs = dirsOf({ home, loginPath: shellPath, envPath: env.PATH || env.Path || '', platform });
      last = agentsHere(bins, { home, dirs, platform, exists });
      at = now();
      return last;
    })().finally(() => (running = null));
    return running;
  };
  return {
    setBins(list) {
      const next = binsOf(list);
      if (next.join(' ') !== bins.join(' ')) at = 0;
      bins = next;
      return refresh();
    },
    now() {
      if (!bins.length) return null;
      if (now() - at > TTL_MS) void refresh();
      return last;
    },
    refresh,
  };
}

module.exports = { BIN, SIGN_IN, TTL_MS, binsOf, pathFromShell, dirsOf, agentsHere, agentsThereOf, readLoginPath, createAgentsCheck };
