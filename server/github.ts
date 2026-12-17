// The GitHub step of the setup checklist (setupitems.ts `github`): which GitHub login the agents use (`gh`, the
// GitHub CLI), the command that signs it in from the app's terminal (a device code through Taskdesk's GitHub App: the
// person opens github.com/login/device on any device, then picks the repositories), and the renewal of its 8-hour
// tokens. Multiplayer: `gh` runs as the person, with their own login in their home.
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { cleanEnv } from './env.ts';
import { kitCommandLine, kitDir } from './kitcmd.ts';
import { GH_OUT_CAP, capOutput } from './capout.ts';
import type { Person } from './people.ts';
import { runAs } from './runas.ts';
import { isServer } from './mode.ts';
import { kitJson, kitText } from './kit.ts';
import { INSTALL_URL, appFor, appProblem, ghCliFor, installUrl, loadToken, logout, setApp } from '../kit/lib/github.mjs';
import { isMultiplayer, listPeople } from './people.ts';

/** What the terminal runs: the sign-in through Taskdesk's own GitHub App ("Taskdesk Agents", `kit/lib/github.mjs`).
 *  It prints a one-time code and github.com/login/device (web/tourSignIn.ts finds both), waits for the approval, hands
 *  the token to `gh` and git's credential helper, then asks the person to pick the repositories on GitHub. Unlike the
 *  GitHub CLI's own login (`repo`: every repository the person can reach, plus `read:org` and `gist`), the token only
 *  reaches the repositories picked at the app's installation, with the app's permissions. The tour opens
 *  github.com/login/device in the person's own browser (web/api.ts `githubLogin`). A shell command line, so it goes
 *  through `kitCommandLine` (kitcmd.ts: node runs the kit on Windows, where cmd.exe has no shebang). */
export const ghLoginCommand = () => kitCommandLine('github login');
/** The same for an agent's card: `taskdesk` is on the PATH of every session. */
export const GH_LOGIN_CARD = 'taskdesk github login';
/** Where the person changes which repositories Taskdesk may use, with Taskdesk Agents (the default app; a person's own
 *  app has its own page, `githubApp().installUrl`). */
export const GH_REPOS_URL = INSTALL_URL;

/** The GitHub App a person's sign-in uses: Taskdesk Agents, or their own (`taskdesk github app`, kit/lib/github.mjs). */
export type GithubApp = { slug: string; clientId: string; own: boolean; installUrl: string; signedIn: boolean; changed?: boolean; signedOut?: boolean };

/** The person's GitHub App, read by the kit as the person (multiplayer) or in process (one person: the same files). */
export async function githubApp(person: Person | undefined): Promise<GithubApp> {
  if (person) return (await kitJson(person, ['github', 'app'])) as GithubApp;
  const app = appFor();
  return { slug: app.slug, clientId: app.clientId, own: app.own, installUrl: installUrl(app), signedIn: !!loadToken() };
}

/** Sets the person's own GitHub App (`null`: back to Taskdesk Agents). Another app than the token's signs the person
 *  out (the kit drops the token; a refresh token never goes to another client ID). Throws with the kit's words for a
 *  slug or client ID that is not valid. */
export async function setGithubApp(person: Person | undefined, app: { slug: string; clientId: string } | null): Promise<GithubApp> {
  let out: GithubApp;
  if (person) {
    out = (await kitJson(person, app ? ['github', 'app', 'set', '--slug', app.slug, '--client-id', app.clientId] : ['github', 'app', 'reset'])) as GithubApp;
  } else {
    // gh as sessions run it (cleanEnv: the same PATH), not the service's own environment.
    const r = setApp(app, { cli: ghCliFor(cleanEnv()) });
    out = { slug: r.app.slug, clientId: r.app.clientId, own: r.app.own, installUrl: installUrl(r.app), signedIn: !!loadToken(), changed: r.changed, signedOut: r.signedOut };
  }
  forgetGithubLogin(person);
  return out;
}

/** What a sign-out did: who was signed in, whether anything was, and the gh accounts still there (none when it worked). */
export type GithubLogout = { signedOut: boolean; login: string | null; left: string[] };

/** Signs the person out of GitHub (Settings › Connectors › GitHub › Sign out): `taskdesk github logout` as the person
 *  (multiplayer: their own gh and token file in their home) or in process (one person: the same files). gh forgets its
 *  github.com logins and the app's token goes; the GitHub App setting and the picked repositories stay. Throws when gh
 *  still holds a login afterwards. */
export async function githubLogout(person: Person | undefined): Promise<GithubLogout> {
  try {
    if (person) return (await kitJson(person, ['github', 'logout'])) as GithubLogout;
    // gh as sessions run it (cleanEnv: the same PATH, so the same gh and its login), not the service's own environment.
    const r = logout({ cli: ghCliFor(cleanEnv()) });
    if (r.left.length) throw new Error(`gh is still signed in: ${r.left.join(', ')}. Run gh auth logout --hostname github.com in a terminal.`);
    return r;
  } finally {
    forgetGithubLogin(person);
  }
}

/** Why a slug or client ID is not valid, or null (the kit's own check, so the web and the kit say the same). */
export const githubAppProblem = (app: { slug?: unknown; clientId?: unknown }): string | null => appProblem(app);

/** The login name from `gh api user --jq .login` output; null for anything that is not one. */
export function parseLogin(out: string): string | null {
  const l = out.trim().split('\n').pop()?.trim() ?? '';
  return /^(?=.{1,39}$)[A-Za-z0-9][A-Za-z0-9-]*(?:_[A-Za-z0-9]+)?$/.test(l) ? l : null;
}

/** Runs `gh api user` as the person (or the service's user); the login, or null (no gh, no login, offline). */
function whoAmI(person: Person | undefined): Promise<string | null> {
  return new Promise((resolve) => {
    if (person) {
      let child: ReturnType<typeof runAs>;
      try {
        child = runAs(person, 'pty', ['-c', 'exec gh api user --jq .login 2>/dev/null'], { cwd: path.join(process.env.TASKDESK_PEOPLE_HOME ?? '/home', person.linuxUser), unit: `td-gh-${randomUUID().replace(/-/g, '').slice(0, 12)}` });
      } catch {
        return resolve(null);
      }
      const out = capOutput(child, [child.stdout], GH_OUT_CAP);
      child.stderr?.resume();
      const timer = setTimeout(() => child.kill(), 15_000);
      child.once('error', () => (clearTimeout(timer), resolve(null)));
      child.once('exit', (code) => (clearTimeout(timer), resolve(code === 0 && !out.over ? parseLogin(out.text) : null)));
      return;
    }
    execFile('gh', ['api', 'user', '--jq', '.login'], { env: cleanEnv(), timeout: 15_000 }, (err, out) => resolve(err ? null : parseLogin(String(out))));
  });
}

// The checklist asks every few seconds: one `gh` run per person per minute, and a known login for 10 minutes.
const cache = new Map<string, { at: number; login: string | null; run?: Promise<string | null> }>();
const FRESH_MS = 60_000;
const KNOWN_MS = 10 * 60_000;

/** The person's GitHub login as far as known now (never waits for `gh`; starts a check when the answer is old). */
export function githubLogin(person: Person | undefined, now = Date.now()): string | null {
  const key = person?.id ?? '';
  const c = cache.get(key);
  const old = !c || now - c.at > (c.login ? KNOWN_MS : FRESH_MS);
  if (old && !c?.run) {
    // A check that a sign-in or sign-out forgot meanwhile (forgetGithubLogin) must not put its old answer back.
    const run: Promise<string | null> = whoAmI(person).then((login) => {
      if (cache.get(key)?.run === run) cache.set(key, { at: Date.now(), login });
      return login;
    });
    cache.set(key, { at: c?.at ?? 0, login: c?.login ?? null, run });
  }
  return cache.get(key)?.login ?? null;
}

/** The login once a check has answered; waits up to `waitMs` for the very first check (after a restart the cache is
 *  empty, and "no answer yet" must not read as "not signed in": the checklist would count GitHub as open). */
export async function githubLoginSettled(person: Person | undefined, waitMs = 5_000): Promise<string | null> {
  const known = cache.get(person?.id ?? '');
  if (known && known.at > 0) return githubLogin(person);
  return Promise.race([githubLoginNow(person), new Promise<string | null>((r) => setTimeout(() => r(githubLogin(person)), waitMs).unref?.())]);
}

/** After a sign-in in the terminal: look again at once. */
export const forgetGithubLogin = (person: Person | undefined) => void cache.delete(person?.id ?? '');

/** Waits for the check that runs now (the first call has no answer yet). A check that a sign-in or sign-out dropped
 *  meanwhile (forgetGithubLogin) does not count: its answer is old, so a fresh check runs and that one answers. */
export async function githubLoginNow(person: Person | undefined): Promise<string | null> {
  const key = person?.id ?? '';
  for (let i = 0; i < 3; i++) {
    githubLogin(person);
    const run = cache.get(key)?.run;
    if (run) await run;
    const c = cache.get(key);
    if (c && !c.run) return c.login;
  }
  return cache.get(key)?.login ?? null;
}

/** The app's user tokens last 8 hours: renew them before they end (`taskdesk github refresh`, a no-op for a login
 *  without the app's token file, e.g. an older `gh auth login`). Every 30 minutes and at start, as each person. */
/** On a server only GitHub logins through the app stay (`--only-app`); a person's own computer keeps its own login. */
export const refreshArgs = (server = isServer()): string[] => ['github', 'refresh', '--quiet', ...(server ? ['--only-app'] : [])];

async function refreshOne(person: Person | undefined): Promise<void> {
  try {
    const out = person
      ? await kitText(person, refreshArgs())
      : await new Promise<string>((resolve, reject) =>
          execFile(process.execPath, [path.join(kitDir(), 'bin', 'taskdesk'), ...refreshArgs()], { env: cleanEnv(), timeout: 60_000 }, (err, stdout) => (err && err.code !== 2 ? reject(err) : resolve(String(stdout)))));
    if (/renewed|ended/.test(out)) forgetGithubLogin(person);
  } catch (e) {
    console.error(`[github] refresh${person ? ` for ${person.id}` : ''}: ${(e as Error).message.slice(0, 200)}`);
  }
}

export function startGithubRefresh(): void {
  const run = () => {
    const people = isMultiplayer() ? listPeople() : [undefined];
    void (async () => { for (const p of people) await refreshOne(p); })();
  };
  setTimeout(run, 20_000).unref?.();
  setInterval(run, 30 * 60_000).unref?.();
}
