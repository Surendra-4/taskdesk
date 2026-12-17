// Automatic re-login of a server Claude account (multiplayer). When Claude rejects an account's login ("Not logged in",
// an expired or revoked token), the tasks already go on with the person's next account (accounts.ts); this signs the
// account in again without the person: one "Claude account re-login" task per person (whose task hit it, else the account's
// owner, else the first admin) gets a run that does the "Sign in again" flow itself: POST /api/accounts/add, the claude.ai sign-in in
// the server browser, the sign-in mail from the person's work mailbox (Gmail connectors), the code back to Taskdesk.
// The person hears of it only when it fails or needs a 2FA code from their own device. At most one run per account per
// RETRY_MS (relogin.json), so a sign-in that keeps failing does not loop. TASKDESK_RELOGIN=off turns it off.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DATA_DIR, addEvent, createTask, getTask, rawEvents, updateTask, type Task } from './store.ts';
import { getPerson, isMultiplayer, listPeople } from './people.ts';
import { personHome } from './authz.ts';
import { isServer } from './mode.ts';
import { accountOf, engineOf, listProviders, type Provider } from './providers.ts';
import { can } from './engines.ts';
import { looksReady, subscriptionsFor } from './modelready.ts';
import { codexReloginIntro, codexReloginRunPrompt, reloginIntro, reloginRunPrompt } from './prompts.ts';

const FILE = path.join(DATA_DIR, 'relogin.json');
function repairsCodexAccount(targets: readonly string[], p: Pick<Provider, 'id' | 'kind'>): boolean {
  return p.kind === 'codex' && targets.includes(accountOf(p) ?? 'codex');
}

export function codexReloginTargets(task: Task): readonly string[] {
  const saved = getTask(task.id)?.codexReloginTargets ?? task.codexReloginTargets;
  if (saved) return saved;
  if (!task.prompt.startsWith('Codex re-login for ')) return [];
  // Tasks already waiting when the service updates have the target in the system prompt in their chat.
  return rawEvents(task.id).flatMap((e) => {
    const id = e.kind === 'user' && e.by === 'system'
      ? /^Sign .* \(Codex, provider `([^`]+)`\) in again with ChatGPT, by yourself\./.exec(e.text)?.[1]
      : undefined;
    return id ? [accountOf({ id, kind: 'codex' }) ?? 'codex'] : [];
  });
}

export const blocksReloginProvider = (task: Task, p: Pick<Provider, 'id' | 'kind'>): boolean =>
  p.kind === 'codex' && repairsCodexAccount(codexReloginTargets(task), p);

/** Prefer Claude, then another configured provider. When none fits, Claude can still wait for a usable subscription. */
export function reloginRunner(targets: readonly string[], person: string | null | undefined): { provider: string; model: string } {
  const who = person ?? null;
  const providers = listProviders();
  const ready = (p: Provider) => (!isMultiplayer() || can(engineOf(p), 'sharedServer')) && looksReady(p, who);
  const claude = providers.find((p) => p.kind === 'claude' && ready(p));
  if (claude) return { provider: claude.id, model: 'sonnet' };
  const other = providers.find((p) => p.kind !== 'claude' && p.kind !== 'codex' && ready(p))
    ?? subscriptionsFor(who, providers).find((p) => p.kind === 'codex' && !repairsCodexAccount(targets, p) && ready(p));
  return other ? { provider: other.id, model: '' } : { provider: 'claude', model: 'sonnet' };
}

export const RETRY_MS = 6 * 3600_000;
const COMPANY = 'company';

type State = { tasks: Record<string, string>; last: Record<string, number> };
function load(): State {
  try {
    const s = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    return { tasks: s.tasks ?? {}, last: s.last ?? {} };
  } catch {
    return { tasks: {}, last: {} };
  }
}
// Written to a file of its own, then renamed over: a crash mid-write must not leave a cut-off file (load() would read it as empty).
const save = (s: State) => {
  const tmp = `${FILE}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(s, null, 2));
  fs.renameSync(tmp, FILE);
};

/** Who signs an account in again (their Mac and mailboxes do it): the person who asked or whose task hit the rejected
 * login, else the account's owner when that is a person, else the first admin. (It was the owner or the first admin
 * only: a company account then went to an admin whose Mac and mail had nothing to do with it.) */
export function reloginPerson(owner: string, person: string | null = null): string | null {
  if (person && getPerson(person)) return person;
  if (owner !== COMPANY && getPerson(owner)) return owner;
  return listPeople().find((p) => p.admin)?.id ?? null;
}

/** The person's re-login task: the one made before (not deleted), else a new one, parked in Needs input → done. */
function taskFor(state: State, person: string): string {
  const known = state.tasks[person];
  if (known && getTask(known)) return known;
  const p = getPerson(person)!;
  const task = createTask({
    prompt: reloginIntro(p.name),
    cwd: personHome(p),
    model: 'sonnet',
    provider: 'claude',
    title: 'Claude account re-login',
    owner: person,
    createdBy: { kind: 'person', person },
  });
  updateTask(task.id, { status: 'input', pending: 'done' });
  addEvent(task.id, { kind: 'done', summary: task.prompt, links: [] });
  state.tasks[person] = task.id;
  return task.id;
}

type Deliver = (taskId: string, text: string) => Promise<unknown> | unknown;

/**
 * Start the re-login of one account (Claude rejected its login, or someone asked for it). Returns the task that does
 * it, or null when it is off, not a shared server, nobody may do it, or a run for this account started less than
 * RETRY_MS ago (unless `force`).
 */
export function requestRelogin(account: { id: string; email: string; owner: string }, deliver: Deliver, opts: { force?: boolean; now?: number; person?: string | null } = {}): string | null {
  if (process.env.TASKDESK_RELOGIN === 'off' || !isServer() || !isMultiplayer()) return null;
  const now = opts.now ?? Date.now();
  const state = load();
  if (!opts.force && now - (state.last[account.id] ?? 0) < RETRY_MS) return null;
  const person = reloginPerson(account.owner, opts.person ?? null);
  if (!person) return null;
  const taskId = taskFor(state, person);
  state.last[account.id] = now;
  save(state);
  console.warn(`taskdesk: signing account ${account.id} in again by itself (task ${taskId})`);
  void Promise.resolve(deliver(taskId, reloginRunPrompt(account.email))).catch((e) => console.error('taskdesk: re-login run:', e));
  return taskId;
}

/**
 * Codex (ChatGPT sign-in) the same way: when a turn finds a person's Codex signed out (codexSignedOut in runner.ts; the
 * task has already moved on like at a limit), that person's "Codex re-login" task gets a run: `codex login --device-auth`
 * in the agent's own shell (it runs as the person, so the sign-in lands in their own Codex folder), the device page in the
 * server browser, the email code from their mailboxes. Only on a server (the server browser), only for the person's own
 * ChatGPT sign-in: never for an API key (a refused key is not a sign-in) or a sign-in shared from someone else. At most
 * one run per person and provider per RETRY_MS. `person`: the task's owner (null on a single-user server).
 */
export function requestCodexRelogin(provider: { id: string; name: string; account?: string }, person: string | null, deliver: Deliver, opts: { force?: boolean; now?: number } = {}): string | null {
  if (process.env.TASKDESK_RELOGIN === 'off' || !isServer()) return null;
  if (isMultiplayer() ? !person || !getPerson(person) : false) return null;
  const now = opts.now ?? Date.now();
  const state = load();
  const key = `codex:${provider.id}:${person ?? ''}`;
  if (!opts.force && now - (state.last[key] ?? 0) < RETRY_MS) return null;
  const known = state.tasks[`codex:${person ?? ''}`];
  let task = known ? getTask(known) : undefined;
  // Keep the earlier targets while their prompts may still be queued or waiting on a reply.
  const finished = task?.pending === 'done' && !task.busy && !task.remindThen?.reply && !task.queue.length && !task.unread?.length;
  const targets = [...new Set([...(task && !finished ? codexReloginTargets(task) : []), provider.account ?? 'codex'])];
  if (!task) {
    const p = person ? getPerson(person) : null;
    const name = p?.name ?? 'you';
    task = createTask({
      prompt: codexReloginIntro(name),
      cwd: p ? personHome(p) : os.homedir(),
      ...reloginRunner(targets, person),
      title: 'Codex re-login',
      ...(person ? { owner: person, createdBy: { kind: 'person' as const, person } } : {}),
    });
    addEvent(task.id, { kind: 'done', summary: task.prompt, links: [] });
    state.tasks[`codex:${person ?? ''}`] = task.id;
  }
  // Record the exclusion before dispatch, including on tasks created by an older service.
  updateTask(task.id, { codexReloginTargets: targets, ...(finished ? { status: 'working', pending: null } : {}) });
  state.last[key] = now;
  save(state);
  const id = task.id;
  console.warn(`taskdesk: signing ${provider.id} in again by itself (task ${id})`);
  void Promise.resolve(deliver(id, codexReloginRunPrompt(provider))).catch((e) => console.error('taskdesk: codex re-login run:', e));
  return id;
}
