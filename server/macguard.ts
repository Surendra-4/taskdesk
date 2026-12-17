// Mac guard, the server's part: when the person's Mac has its guard on (a setting of the Mac, decided there with
// Touch ID; macguardmac.ts says so in its hello), every job for it needs a grant: made on the Mac with Touch ID, or
// signed by the paired iPhone (optional). Taskdesk asks for one when a task needs the Mac (the Mac's dialog, and a
// push and the sheet on the phone when one is paired), waits up to 90 s, and attaches the grant's id to the jobs. How far a grant reaches is the
// phone's setting: for a while (15 min … 24 h, 2 h by default) it covers every task and every kind of job, so the
// person approves once and the Mac works freely until then; "every time" signs one job only. The phone signs the
// grant text with its Secure Enclave key (Face ID); Taskdesk forwards text and signature to the Mac, which checks
// them itself. The server can neither make nor stretch a grant; it can only ask.
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { DATA_DIR, getTask } from './store.ts';
import { type GuardScope, ALL_TASKS, GRANT_MAX_MS, GUARD_SCOPES, isPairCommit, isPairNonce } from './macguardsig.ts';
import { guardCall, guardNotify, macGuardOf, macHasCap, macStatus, onMacReady, pairedGuardMacs, setGrantProvider, setGrantRefused, setGrantSync, setGuardEvent, setGuardHello } from './macchannel.ts';

export type MacGrant = {
  id: string;
  person: string;
  taskId: string;
  taskTitle: string;
  mac: string;
  scopes: GuardScope[];
  minutes: number;
  reason: string;
  createdAt: number;
  /** pending → active (signed), or covered (a grant for every task came in meanwhile), denied, expired; active → ended. */
  state: 'pending' | 'active' | 'covered' | 'denied' | 'ended' | 'expired';
  until?: number;
  /** As signed on the phone: for every task, or for one job only. */
  allTasks?: boolean;
  once?: boolean;
  /** The grant that covered this request. */
  coveredBy?: string;
  /** Where it was approved: the iPhone (signed) or the Mac itself (Touch ID). */
  by?: 'phone' | 'mac';
  /** Goes up when a later job of the task asks with another command: the request then shows (and the phone and the
   *  Mac approve) only that one; an approval of an older text is refused. Missing: 1. */
  rev?: number;
  /** task: the task was archived, deleted or handed over while the request was open; replaced: too many open. */
  /** app: End now in the app (web or desktop app, liveaccess.ts). */
  endedBy?: 'phone' | 'app' | 'time' | 'restart' | 'used' | 'mac' | 'task' | 'replaced';
};

const FILE = path.join(DATA_DIR, 'mac-guard.json');
let list: MacGrant[] | null = null;
const waiters = new Map<string, Set<() => void>>();
/** Requests a job is waiting on right now (its decision comes back to that job, no message needed). */
const waiting = new Set<string>();
export const macGrantWaited = (id: string) => waiting.has(id);
const listeners = new Set<(g: MacGrant) => void>();
export const onMacGrantChange = (fn: (g: MacGrant) => void) => { listeners.add(fn); };
const tellListeners = (g: MacGrant) => { for (const fn of listeners) fn(g); };

function load(): MacGrant[] {
  if (list) return list;
  try {
    list = JSON.parse(fs.readFileSync(FILE, 'utf8')) as MacGrant[];
    if (!Array.isArray(list)) list = [];
  } catch {
    list = [];
  }
  // Open requests stay open until the person decides (the job that waited is gone, but the approval covers the agent's
  // next try: it is told when it comes). Live grants stay: the Mac keeps them too (its hello says which it still has,
  // see syncMacGrants); a one-job grant was meant for a job that is gone now.
  const now = Date.now();
  for (const g of list)
    if (g.state === 'active' && (g.once || (g.until ?? 0) <= now)) Object.assign(g, { state: 'ended', endedBy: g.once ? 'restart' : 'time' });
  return list;
}
function save() {
  // The last 200, every open request (they wait for the person, however old) and every live grant (End now needs it).
  const all = load();
  const l = all.length > 200 ? [...all.slice(0, -200).filter((g) => g.state === 'pending' || g.state === 'active'), ...all.slice(-200)] : all;
  list = l;
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(FILE + '.tmp', JSON.stringify(l, null, 1), { mode: 0o600 });
  fs.renameSync(FILE + '.tmp', FILE);
}
const key = (person: string | null) => person ?? '';

function sweep(now = Date.now()) {
  let changed = false;
  for (const g of load()) {
    if (g.state === 'active' && (g.until ?? 0) <= now) Object.assign(g, { state: 'ended', endedBy: 'time' }), (changed = true), fire(g);
  }
  if (changed) save();
}
function fire(g: MacGrant) {
  for (const fn of waiters.get(g.id) ?? []) fn();
  waiters.delete(g.id);
  // Over (answered on the phone, covered, denied, expired): the Mac closes its dialog for it.
  if (g.state !== 'pending') guardNotify(g.person || null, { t: 'guard-dismiss', id: g.id }, 'guard-ask', g.mac);
  tellListeners(g);
}

/** The person's grants for the phone: every open and live one (End now) and the last 20 others, newest first. */
export function macGrantsOf(person: string | null): MacGrant[] {
  sweep();
  const mine = load().filter((g) => g.person === key(person));
  const over = new Set(mine.filter((g) => g.state !== 'pending' && g.state !== 'active').slice(-20));
  return mine.filter((g) => g.state === 'pending' || g.state === 'active' || over.has(g)).reverse();
}
export const getMacGrant = (id: string) => load().find((g) => g.id === id);

const SCOPE_TEXT: Record<GuardScope, string> = { shell: 'commands and files', session: 'a whole chat session', tools: 'tools like Cua Driver' };
export const macScopeText = (scopes: GuardScope[]) => scopes.map((s) => SCOPE_TEXT[s]).join(', ');
export const macGrantCanAsk = (person: string | null, g: MacGrant) => macHasCap(person, 'guard-ask', g.mac);

const revOf = (g: MacGrant) => g.rev ?? 1;
/** What the Mac's dialog shows for a request (its revision: a newer one replaces the dialog there). */
const askMsg = (g: MacGrant) => ({ t: 'guard-ask', id: g.id, rev: revOf(g), task: g.taskId, taskTitle: g.taskTitle, reason: g.reason, scopes: g.scopes });

/** Shows one pending Computer guard request in the computer's unlock dialog again. */
export function reaskMacGrant(person: string | null, id: string): boolean {
  const g = getMacGrant(id);
  if (!g || g.person !== key(person) || g.state !== 'pending') return false;
  return guardNotify(person, askMsg(g), 'guard-ask', g.mac);
}

/** Asks the person for a grant, or returns the open request of this task that covers the scope. An open request
 *  never runs out, so a later job may come with another command: then the request shows that one now (a new
 *  revision, asked again on the phone and the Mac), and an approval of the old text no longer counts. */
export function requestMacGrant(person: string | null, taskId: string, scope: GuardScope, reason: string, minutes = 30, macId?: string | null): MacGrant {
  sweep();
  const guard = macGuardOf(person, macId);
  if (!guard?.on) throw new Error('The Computer guard is off.');
  const text = reason.slice(0, 1200) || `Use the computer for ${SCOPE_TEXT[scope]}`;
  const open = load().find((g) => g.person === key(person) && g.taskId === taskId && g.mac === guard.mac && g.state === 'pending' && g.scopes.includes(scope));
  if (open && open.reason === text) return open;
  if (open) {
    open.reason = text;
    open.rev = revOf(open) + 1;
    save();
    guardNotify(person, { t: 'guard-dismiss', id: open.id }, 'guard-ask', open.mac);
    tellListeners(open);
    guardNotify(person, askMsg(open), 'guard-ask', open.mac);
    return open;
  }
  const g: MacGrant = {
    id: `mac_${randomBytes(6).toString('hex')}`,
    person: key(person),
    taskId,
    taskTitle: (getTask(taskId)?.title ?? taskId).slice(0, 90),
    mac: guard.mac,
    scopes: [scope],
    minutes: Math.max(5, Math.min(60, Math.round(minutes))),
    reason: text,
    createdAt: Date.now(),
    state: 'pending',
    rev: 1,
  };
  load().push(g);
  save();
  tellListeners(g);
  // The Mac asks too (Touch ID there); whichever answers first decides.
  guardNotify(person, askMsg(g), 'guard-ask', g.mac);
  return g;
}

function waitFor(id: string, ms: number): Promise<MacGrant | undefined> {
  const g = getMacGrant(id);
  if (!g || g.state !== 'pending') return Promise.resolve(g);
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(t);
      waiters.get(id)?.delete(done);
      resolve(getMacGrant(id));
    };
    const t = setTimeout(done, ms);
    t.unref?.();
    if (!waiters.has(id)) waiters.set(id, new Set());
    waiters.get(id)!.add(done);
  });
}

/** A live grant that covers this task's job on this Mac. A one-job grant covers only its own task and only the job
 *  it was approved for (the same command): a late approval never runs another command the person did not see. */
function covering(person: string | null, mac: string, taskId: string, scope: GuardScope, reason: string): MacGrant | undefined {
  sweep();
  return load().find((g) => g.person === key(person) && g.mac === mac && g.state === 'active' && (g.once ? g.taskId === taskId && g.reason === reason : g.allTasks || g.taskId === taskId) && g.scopes.includes(scope));
}

/** A one-job grant is spent once its job got it. */
function spend(g: MacGrant): string {
  if (g.once && g.state === 'active') Object.assign(g, { state: 'ended', endedBy: 'used' }), save(), fire(g);
  return g.id;
}

/**
 * The grant id a job of this task needs on the Mac, or null when the Mac has no guard. Asks and waits up to `waitMs`
 * when there is none; throws with a message for the agent when it stays open or is denied.
 */
export async function grantForJob(person: string | null, taskId: string, scope: GuardScope, reason: string, macId?: string, waitMs = 90_000): Promise<string | null> {
  const guard = macGuardOf(person, macId);
  if (!guard?.on) return null;
  const text = reason.slice(0, 1200) || `Use the computer for ${SCOPE_TEXT[scope]}`;
  const have = covering(person, guard.mac, taskId, scope, text);
  if (have) return spend(have);
  const g = requestMacGrant(person, taskId, scope, reason, 30, macId);
  waiting.add(g.id);
  const after = await waitFor(g.id, waitMs).finally(() => waiting.delete(g.id));
  // A one-job approval counts only for the command it showed (another job of the task may have changed the request).
  if (after?.state === 'active' && (!after.once || after.reason === text)) return spend(after);
  const now = covering(person, guard.mac, taskId, scope, text);
  if (now) return spend(now);
  const where = guard.paired ? 'on the computer (Touch ID) or the paired phone' : 'on the computer (Touch ID)';
  if (after?.state === 'denied') throw new Error(`The person denied the use of their computer (${where}). Accept it; do not try another way.`);
  throw new Error(`Waiting for the approval of the computer ${where} (Computer guard). End your turn with one short line saying so; Taskdesk sends you a message when it is approved, then try again.`);
}
setGrantProvider(grantForJob);
/** The Mac refused this grant (it does not have it): over here too, so the next job asks again. */
export function grantRefused(person: string | null, id: string, macId?: string) {
  // '*': the Mac refused a job without saying which grant (a session or tool): all of the person's live grants on that Mac.
  const guardMac = macId ? (macGuardOf(person, macId)?.mac ?? null) : undefined;
  const gs = load().filter((x) => (id === '*' || x.id === id) && x.person === key(person) && x.state === 'active' && (guardMac === undefined || x.mac === guardMac));
  if (!gs.length) return;
  for (const g of gs) Object.assign(g, { state: 'ended', endedBy: 'mac' }), fire(g);
  save();
  console.log(`[mac guard] ${key(person) || 'single'}: the computer does not have ${id === '*' ? 'the grants' : `grant ${id}`}; ended here, the next job asks again`);
}
setGrantRefused(grantRefused);

/**
 * The grant text the phone signs must answer this request: same id and Mac, this task or every task, at least the
 * asked scopes (the phone may sign all of them), a sane end.
 */
function matches(g: MacGrant, text: string): { notAfter: number; allTasks: boolean; once: boolean; scopes: GuardScope[] } | null {
  try {
    const p = JSON.parse(text) as { v?: number; kind?: string; id?: string; mac?: string; task?: string; scopes?: string[]; notAfter?: number; once?: unknown };
    const now = Date.now();
    if (p.v !== 1 || p.kind !== 'grant' || p.id !== g.id || p.mac !== g.mac || (p.task !== g.taskId && p.task !== ALL_TASKS)) return null;
    // A one-job approval covers only the command it showed: an older text of the request (another command since)
    // is refused. An approval for a time window covers every command, so the text it showed does not matter.
    if (p.once === true && (p as { reason?: unknown }).reason !== g.reason) return null;
    if (!Array.isArray(p.scopes) || !p.scopes.every((s) => GUARD_SCOPES.includes(s as GuardScope)) || !g.scopes.every((s) => p.scopes!.includes(s))) return null;
    if (typeof p.notAfter !== 'number' || p.notAfter <= now || p.notAfter > now + GRANT_MAX_MS) return null;
    return { notAfter: p.notAfter, allTasks: p.task === ALL_TASKS, once: p.once === true, scopes: [...new Set(p.scopes as GuardScope[])] };
  } catch {
    return null;
  }
}

/** The phone approved: forward its signed grant to the Mac, which checks and keeps it. */
export async function approveMacGrant(person: string | null, id: string, text: unknown, signature: unknown): Promise<MacGrant> {
  const g = getMacGrant(id);
  if (!g || g.person !== key(person)) throw new Error('No such request.');
  if (g.state !== 'pending') throw new Error(`This request is ${g.state} already.`);
  if (typeof text !== 'string' || typeof signature !== 'string') throw new Error('No signed grant.');
  const m = matches(g, text);
  if (!m) throw new Error('The signed grant does not match the request.');
  const rev = revOf(g);
  const r = await guardCall(person, { t: 'guard-grant', text, signature }, 30_000, 'guard', g.mac);
  if (!r.ok) throw new Error(r.error ?? 'The computer refused the grant.');
  // Re-check after the roundtrip: the request may have been denied, ended, or replaced by another command.
  if (g.state !== 'pending') throw new Error(`This request is ${g.state} already.`);
  const after = matches(g, text);
  if (!after || (after.once && revOf(g) !== rev)) throw new Error('The signed grant does not match the request.');
  activate(g, { ...after, by: 'phone' });
  return g;
}

/** The request is approved (on the phone, or on the Mac): live, and a grant for every task covers the others. */
function activate(g: MacGrant, m: { notAfter: number; allTasks: boolean; once: boolean; scopes: GuardScope[]; by: 'phone' | 'mac' }) {
  Object.assign(g, { state: 'active', until: m.notAfter, allTasks: m.allTasks, once: m.once, scopes: m.scopes, by: m.by });
  // A grant for every task answers the other open requests too: their jobs go on under it.
  const others = m.allTasks && !m.once ? load().filter((o) => o !== g && o.person === g.person && o.mac === g.mac && o.state === 'pending' && o.scopes.every((s) => m.scopes.includes(s))) : [];
  for (const o of others) Object.assign(o, { state: 'covered', until: m.notAfter, coveredBy: g.id });
  save();
  fire(g);
  for (const o of others) fire(o);
}

/** What the Mac says by itself: an answer given there with Touch ID. */
export function onMacGuardEvent(person: string | null, m: Record<string, unknown>, macId?: string) {
  sweep();
  const guard = macGuardOf(person, macId);
  if (!guard?.on) return;
  if (m.t === 'guard-local') {
    const g = typeof m.id === 'string' ? getMacGrant(m.id) : undefined;
    if (!g || g.person !== key(person) || g.state !== 'pending' || g.mac !== guard.mac) return;
    // An answer to an older text of the request (the dialog showed another command) decides nothing, except an
    // approval for a time window: it covers every command, and the Mac keeps it already.
    const stale = (typeof m.rev === 'number' ? m.rev : 1) !== revOf(g);
    if (stale && (m.ok !== true || m.once === true)) return;
    if (m.ok !== true) return void denyMacGrant(person, g.id);
    const until = typeof m.until === 'number' ? m.until : 0;
    const scopes = (Array.isArray(m.scopes) ? m.scopes : []).filter((x): x is GuardScope => GUARD_SCOPES.includes(x as GuardScope));
    if (until <= Date.now() || until > Date.now() + GRANT_MAX_MS || !g.scopes.every((s) => scopes.includes(s))) return;
    activate(g, { notAfter: until, allTasks: m.allTasks === true, once: m.once === true, scopes, by: 'mac' });
  }
}
setGuardEvent(onMacGuardEvent);

/** The Mac said in its hello which grants it still has: the others are over. */
export function syncMacGrants(person: string | null, mac: string, live: string[]) {
  const have = new Set(live);
  let changed = false;
  for (const g of load())
    if (g.person === key(person) && g.mac === mac && g.state === 'active' && !have.has(g.id)) Object.assign(g, { state: 'ended', endedBy: 'mac' }), (changed = true), fire(g);
  if (changed) save();
  // Ended in the app while the computer was away: it still has it, so it drops it now (it only takes a grant away).
  for (const g of load())
    if (g.person === key(person) && g.mac === mac && g.state === 'ended' && (g.endedBy === 'app' || g.endedBy === 'phone') && have.has(g.id)) guardNotify(person, { t: 'guard-end', id: `end-${g.id}`, grant: g.id }, 'guard-end', mac);
}

export function denyMacGrant(person: string | null, id: string): MacGrant {
  const g = getMacGrant(id);
  if (!g || g.person !== key(person)) throw new Error('No such request.');
  if (g.state === 'pending') {
    g.state = 'denied';
    save();
    fire(g);
  }
  return g;
}

/** End now: the phone's signed revoke goes to the Mac; here the grant ends either way. Without a signature (the
 *  app's End now, liveaccess.ts) the computer is told to drop it unsigned (`guard-end`): ending only takes a grant
 *  away, so a server can never make or stretch one with it. A computer that is away gets it at its next hello. */
export async function endMacGrant(person: string | null, id: string, text: unknown, signature: unknown, by: 'phone' | 'app' = 'phone'): Promise<MacGrant> {
  const g = getMacGrant(id);
  if (!g || g.person !== key(person)) throw new Error('No such access.');
  if (g.state === 'pending') return denyMacGrant(person, id);
  if (g.state === 'active') {
    Object.assign(g, { state: 'ended', endedBy: by });
    save();
    fire(g);
    if (typeof text === 'string' && typeof signature === 'string') await guardCall(person, { t: 'guard-revoke', text, signature }, 30_000, 'guard', g.mac).catch(() => null);
    else await guardCall(person, { t: 'guard-end', grant: g.id }, 15_000, 'guard-end', g.mac).catch(() => null);
  }
  return g;
}

/** Pairing, step 1: the phone's commitment to its key and nonce goes to the Mac, which answers with its website-logins
 *  key (made there now if there is none; null without its helper) and its own nonce (macguardsig.ts pairCode). */
export async function pairBegin(person: string | null, commit: unknown): Promise<{ ok: boolean; loginsKey?: string | null; macNonce?: string; error?: string }> {
  if (!isPairCommit(commit)) throw new Error('No valid pairing commitment.');
  const r = await guardCall(person, { t: 'guard-pair-begin', commit }, 60_000, 'guard-pair2');
  console.log(`[mac guard] ${key(person) || 'single'}: pairing step 1 (iPhone → Mac) ${r.ok ? 'ok' : `failed: ${String(r.error ?? '').slice(0, 160)}`}`);
  if (!r.ok) return { ok: false, error: r.error };
  return { ok: true, loginsKey: typeof r.loginsKey === 'string' ? r.loginsKey : null, macNonce: typeof r.macNonce === 'string' ? r.macNonce : undefined };
}

/** Pairing, step 2: the phone's key and nonce go to the Mac, which asks the person there to confirm the code. The
 *  Mac's answer names the logins key its code covered. */
export async function pairMac(person: string | null, publicKey: unknown, nonce: unknown): Promise<{ ok: boolean; code?: string; error?: string; loginsKey?: string | null }> {
  if (typeof publicKey !== 'string' || publicKey.length > 200) throw new Error('No key.');
  if (!isPairNonce(nonce)) throw new Error('No valid pairing nonce: update Taskdesk on the phone.');
  console.log(`[mac guard] ${key(person) || 'single'}: pairing step 2: the computer shows the code`);
  const r = await guardCall(person, { t: 'guard-pair', publicKey, nonce }, 320_000, 'guard-pair2');
  console.log(`[mac guard] ${key(person) || 'single'}: pairing ${r.ok ? 'done (the computer trusts this phone)' : `not done: ${String(r.error ?? '').slice(0, 160)}`}`);
  // A new pairing: an unpair that still waited was for the one before, and the Mac's grants start fresh (it keeps none
  // of the old pairing), so the server's copies end too: else jobs carry a grant the Mac refuses and nobody is asked.
  if (r.ok) (dropQueued(person), endAllOf(person, 'mac', false));
  return r;
}

/** The person's grants and requests on this Mac are over (the iPhone was unpaired or forgotten, the guard went off). */
function endAllOf(person: string | null, by: 'phone' | 'mac', pending = true) {
  for (const g of load()) if (g.person === key(person) && (g.state === 'active' || (pending && g.state === 'pending'))) Object.assign(g, { state: g.state === 'active' ? 'ended' : 'denied', endedBy: by }), fire(g);
  save();
}
/** The phone's "Unpair this iPhone" keeps the guard on: open requests can still be approved on the Mac. */
const keepsGuard = (text: string) => {
  try {
    return (JSON.parse(text) as { keep?: unknown }).keep === true;
  } catch {
    return false;
  }
};

// An unpair the iPhone signed while the Mac was away: kept here until the Mac is back, then handed over (the Mac alone
// checks and decides; this copy cannot do more than the phone's signature allows). One per person; a new pairing or
// the Mac's answer drops it.
const UNPAIR_FILE = path.join(DATA_DIR, 'mac-guard-unpair.json');
type Queued = { text: string; signature: string; at: number };
function loadQueued(): Record<string, Queued> {
  try {
    const v = JSON.parse(fs.readFileSync(UNPAIR_FILE, 'utf8')) as Record<string, Queued>;
    return v && typeof v === 'object' ? v : {};
  } catch {
    return {};
  }
}
function saveQueued(v: Record<string, Queued>) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(UNPAIR_FILE + '.tmp', JSON.stringify(v), { mode: 0o600 });
  fs.renameSync(UNPAIR_FILE + '.tmp', UNPAIR_FILE);
}
/** Whether an unpair of this person waits for their Mac. */
export const unpairQueued = (person: string | null) => !!loadQueued()[key(person)];
function dropQueued(person: string | null) {
  const q = loadQueued();
  if (!q[key(person)]) return;
  delete q[key(person)];
  saveQueued(q);
}

/**
 * The iPhone forgets its pairing ("Unpair this iPhone", also when the Mac is offline or the pairing broke) or turns
 * the guard off: its signed "unpair" goes to the Mac, which alone decides. When the Mac cannot be reached it waits
 * here (`queue`) and goes over at the Mac's next connection. Either way the iPhone's requests and grants end here.
 */
/** A Windows PC or a Linux desktop has no Computer guard (no cap `guard`), but is linked with the phone the same way:
 *  it takes the phone's signed unpair under `guard-unpair` (electron/devicekey.cjs). */
const unpairCap = (person: string | null) => (macHasCap(person, 'guard') ? 'guard' : 'guard-unpair');
export async function unpairMac(person: string | null, text: unknown, signature: unknown, queue = false): Promise<{ ok: boolean; error?: string; queued?: boolean }> {
  if (typeof text !== 'string' || typeof signature !== 'string' || text.length > 1000 || signature.length > 200) throw new Error('No signed text.');
  const guard = macGuardOf(person);
  const r = guard ? await guardCall(person, { t: 'guard-unpair', text, signature }, 30_000, unpairCap(person)) : { ok: false, error: 'The computer is not connected.' };
  const unreachable = !r.ok && /not connected|did not answer/.test(r.error ?? '');
  if (r.ok || (queue && unreachable)) endAllOf(person, 'phone', !keepsGuard(text));
  if (r.ok) {
    dropQueued(person);
    return r;
  }
  if (queue && unreachable) {
    saveQueued({ ...loadQueued(), [key(person)]: { text, signature, at: Date.now() } });
    return { ok: true, queued: true };
  }
  return r;
}

/** The Mac is back: an unpair that waited goes over now. Whatever the Mac answers, it is not sent again (a refused one
 *  stays refused; the person forgets the iPhone on the Mac then, forgetMacPhone). */
export async function deliverQueuedUnpair(person: string | null) {
  const q = loadQueued()[key(person)];
  if (!q) return;
  if (!macGuardOf(person)?.paired) return dropQueued(person);
  const r = await guardCall(person, { t: 'guard-unpair', text: q.text, signature: q.signature }, 30_000, unpairCap(person));
  if (!r.ok && /not connected|did not answer/.test(r.error ?? '')) return;
  dropQueued(person);
  console.log(`[mac guard] the phone's unpair that waited ${r.ok ? 'is done on the computer' : `was refused by the computer: ${r.error}`}`);
  if (r.ok) endAllOf(person, 'phone', !keepsGuard(q.text));
}
// The iPhone pairs with the default Mac: a queued unpair waits for that Mac's hello, never another one's.
/** The task is archived, deleted or handed over: its open requests close (the Mac's dialog too). Grants already made
 *  stay as signed; they end at their own time. */
export function endTaskMacGrants(taskId: string): number {
  const open = load().filter((g) => g.taskId === taskId && g.state === 'pending');
  for (const g of open) Object.assign(g, { state: 'expired', endedBy: 'task' });
  if (open.length) save();
  for (const g of open) fire(g);
  return open.length;
}

/** The tasks with an open request (for the check at start, taskapprovals.ts). */
export const openMacTaskIds = () => [...new Set(load().filter((g) => g.state === 'pending').map((g) => g.taskId))];

/** At start: an open request for a Mac that is no longer paired can never be answered there; it closes. */
export function closeUnpairedMacRequests(): number {
  const stale = load().filter((g) => g.state === 'pending' && !pairedGuardMacs(g.person || null).has(g.mac));
  for (const g of stale) Object.assign(g, { state: 'expired', endedBy: 'mac' });
  if (stale.length) save();
  for (const g of stale) fire(g);
  return stale.length;
}

/** A Mac that connects (again, or after a restart of either side) shows the open requests for it that it may not show
 *  yet; it shows one dialog at a time and skips one it already has. */
export function reaskOnMac(person: string | null, macId?: string): number {
  const guard = macGuardOf(person, macId);
  if (!guard?.on) return 0;
  const open = load().filter((g) => g.person === key(person) && g.mac === guard.mac && g.state === 'pending');
  for (const g of open) guardNotify(person, askMsg(g), 'guard-ask', g.mac);
  return open.length;
}
onMacReady((person, macId) => void reaskOnMac(person, macId));

setGuardHello((person, macId) => (macId && macId !== macStatus(person).primaryId) ? undefined : void deliverQueuedUnpair(person).catch((e) => console.log(`[mac guard] queued unpair: ${(e as Error).message}`)));

/**
 * The person turns the guard on or off on their Mac (the app's switch, ⌘K): the Mac shows its own dialog and asks for
 * Touch ID; only then it changes. The server cannot decide it: it only forwards the ask and reads the answer.
 */
export async function setMacGuard(person: string | null, on: boolean): Promise<{ ok: boolean; error?: string }> {
  const r = await guardCall(person, { t: 'guard-set', on }, 130_000, 'guard-set');
  if (r.ok && !on) endAllOf(person, 'mac');
  return r;
}

/** How long one approval on the Mac lasts (its own setting, ⇧D). No Touch ID: each approval's sheet names the time. */
export const setMacWindow = (person: string | null, minutes: number) => guardCall(person, { t: 'guard-window', minutes }, 15_000, 'guard-window');

/** Forget the paired iPhone on the Mac (Touch ID there): for a broken pairing or a phone that is gone. */
export async function forgetMacPhone(person: string | null): Promise<{ ok: boolean; error?: string }> {
  const r = await guardCall(person, { t: 'guard-forget' }, 130_000, 'guard-set');
  if (r.ok) {
    dropQueued(person);
    // The Mac ended every grant with it (it cannot tell them apart); open requests stay (Touch ID there).
    endAllOf(person, 'mac', false);
  }
  return r;
}

setGrantSync(syncMacGrants);

export const _test = { reset: () => ((list = []), waiters.clear()), GUARD_SCOPES };
