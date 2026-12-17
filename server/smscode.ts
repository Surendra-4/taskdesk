// SMS codes from the person's iPhone (`sms_code`, tools.ts). iOS lets no app read SMS, so the iPhone gets them in
// one of two ways (ios/Taskdesk/SMSCodes.swift): a Shortcuts automation ("When I get a message containing Code / TAN")
// hands the message to the app's intent, which keeps it on the phone for a few minutes; or the person taps iOS's own
// code suggestion above the keyboard in the request's code field. Either way the code reaches the server only when an
// agent asked for one and the person approved that request with Face ID on the phone (`/api/vault/sms/<id>/approve`,
// only on the phone's listener, mobile.ts). The server keeps the code in memory only, types it once into the task's
// tab (loginfill.ts) and drops it; the agent never sees it. A request (task, site, reason; never a code) stays open
// until the person approves or denies it, also across a restart (sms-requests.json, 0600), or until its task is
// archived, deleted or handed over; an approved code that a restart forgot is over.
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { DATA_DIR } from './store.ts';

export type SmsState = 'pending' | 'approved' | 'used' | 'denied' | 'expired';
export type SmsRequest = {
  id: string;
  person: string;
  taskId: string;
  taskTitle: string;
  reason: string;
  /** The registrable site (tk.de) and the exact host of the tab when the agent asked. */
  site: string;
  host: string;
  /** Who should send it, as the agent knows it (e.g. "TK"); shown on the phone. */
  from?: string;
  state: SmsState;
  createdAt: number;
  decidedAt?: number;
  /** The SMS sender the phone took the code from (shown in the activity row; never the code). */
  sender?: string;
  /** How the code came: from the Shortcuts automation, or typed / picked from the keyboard. */
  via?: 'automation' | 'typed';
  /** Why an expired one ended: its approved code was not typed in time, its task was archived, deleted or handed
   *  over, a restart forgot its code, or the task had too many open requests. */
  endedBy?: 'time' | 'task' | 'restart' | 'replaced';
};

/** An approved code is typed within this time or dropped. (An open request has no end: it waits for the person.) */
export const CODE_MS = 5 * 60_000;
const CODE = /^[A-Za-z0-9]{3,12}$/;
/** At most this many new requests of one task in 10 minutes (no push spam), like website logins. */
export const MAX_REQUESTS_10MIN = 4;
/** At most this many open requests per task: a new one closes the oldest. */
export const MAX_OPEN_PER_TASK = 10;

const FILE = path.join(DATA_DIR, 'sms-requests.json');
let requests: Map<string, SmsRequest> | null = null;
/** The requests, read once from the file: open ones stay open; an approved one lost its code with the restart. */
function all(): Map<string, SmsRequest> {
  if (requests) return requests;
  requests = new Map();
  try {
    const list = JSON.parse(fs.readFileSync(FILE, 'utf8')) as SmsRequest[];
    for (const r of Array.isArray(list) ? list : []) {
      if (!r || typeof r.id !== 'string' || !r.id.startsWith('sms_')) continue;
      if (r.state === 'approved') Object.assign(r, { state: 'expired', endedBy: 'restart' });
      requests.set(r.id, r);
    }
  } catch {
    // No file yet.
  }
  return requests;
}
function save() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(FILE + '.tmp', JSON.stringify([...all().values()], null, 1), { mode: 0o600 });
    fs.renameSync(FILE + '.tmp', FILE);
  } catch (e) {
    console.log(`[sms] save: ${(e as Error).message}`);
  }
}
/** The codes of approved requests: memory only, gone after the fill or CODE_MS. */
const codes = new Map<string, string>();
const waiters = new Map<string, Set<() => void>>();
/** The SMS codes held right now (clipboard.ts never copies one). */
export const heldCodes = (): string[] => [...codes.values()];
type Listener = (r: SmsRequest, change: 'requested' | 'decided' | 'used' | 'returned') => void;
const listeners = new Set<Listener>();
export const onSmsChange = (fn: Listener) => void listeners.add(fn);
const tell = (r: SmsRequest, change: Parameters<Listener>[1]) => {
  for (const fn of listeners) {
    try {
      fn(r, change);
    } catch (e) {
      console.log(`[sms] listener: ${(e as Error).message}`);
    }
  }
};
const wake = (id: string) => {
  for (const fn of waiters.get(id) ?? []) fn();
  waiters.delete(id);
};

function finish(r: SmsRequest, state: SmsState, now = Date.now(), by?: SmsRequest['endedBy']) {
  r.state = state;
  if (by) r.endedBy = by;
  r.decidedAt ??= now;
  codes.delete(r.id);
  save();
  wake(r.id);
  tell(r, state === 'used' ? 'used' : 'decided');
}

export function sweepSms(now = Date.now()) {
  const requests = all();
  for (const r of requests.values()) {
    if (r.state === 'approved' && now - (r.decidedAt ?? r.createdAt) > CODE_MS) finish(r, 'expired', now, 'time');
  }
  // Keep the last 20 per person for the phone's "Earlier"; older ones go. Open requests always stay.
  const ended = [...requests.values()].filter((r) => r.state !== 'pending' && r.state !== 'approved').sort((a, b) => b.createdAt - a.createdAt);
  const per = new Map<string, number>();
  let dropped = false;
  for (const r of ended) {
    const n = (per.get(r.person) ?? 0) + 1;
    per.set(r.person, n);
    if (n > 20 || now - (r.decidedAt ?? r.createdAt) > 24 * 3600_000) {
      dropped = requests.delete(r.id) || dropped;
      endedInFill.delete(r.id);
    }
  }
  if (dropped) save();
}
setInterval(() => sweepSms(), 30_000).unref();

/** A new request, or the task's open one for the same site (an agent that calls again does not ask twice). */
export function requestSms(input: { person: string; taskId: string; taskTitle: string; reason: string; site: string; host: string; from?: string }, now = Date.now()): { req: SmsRequest; joined: boolean } {
  sweepSms(now);
  const requests = all();
  const open = [...requests.values()].find((r) => r.taskId === input.taskId && r.site === input.site && r.state === 'pending');
  if (open) {
    // The phone shows the reason: another wording is added while there is room (the first one stays).
    const reason = input.reason.trim().slice(0, 200);
    const more = `${open.reason} · ${reason}`;
    const addReason = reason.length >= 3 && !open.reason.includes(reason) && more.length <= 400;
    if (open.host !== input.host || addReason) {
      open.host = input.host;
      if (addReason) open.reason = more;
      save();
    }
    return { req: open, joined: true };
  }
  const recent = [...requests.values()].filter((r) => r.taskId === input.taskId && now - r.createdAt < 10 * 60_000).length;
  if (recent >= MAX_REQUESTS_10MIN) throw new Error(`This chat asked for SMS codes ${recent} times in 10 minutes. Wait for the answers on the phone.`);
  const openOfTask = [...requests.values()].filter((r) => r.taskId === input.taskId && r.state === 'pending').sort((a, b) => a.createdAt - b.createdAt);
  for (const r of openOfTask.slice(0, Math.max(0, openOfTask.length - MAX_OPEN_PER_TASK + 1))) finish(r, 'expired', now, 'replaced');
  const reason = input.reason.trim().slice(0, 200);
  const from = input.from?.trim().slice(0, 40) || undefined;
  const r: SmsRequest = { id: `sms_${randomBytes(6).toString('hex')}`, person: input.person, taskId: input.taskId, taskTitle: input.taskTitle.slice(0, 120), reason, site: input.site, host: input.host, ...(from ? { from } : {}), state: 'pending', createdAt: now };
  requests.set(r.id, r);
  save();
  tell(r, 'requested');
  return { req: r, joined: false };
}

export const getSms = (id: string) => all().get(id);
/** The tasks with an open request or an approved code (for the check at start, taskapprovals.ts). */
export const openSmsTaskIds = () => [...new Set([...all().values()].filter((r) => r.state === 'pending' || r.state === 'approved').map((r) => r.taskId))];

/** Requests whose task ended while a fill had their code: the fill may not hand it back (returnCode). Memory only,
 *  like the codes. */
const endedInFill = new Set<string>();

/** The task is archived, deleted or handed over to another person: its open SMS code requests close, and a code a
 *  fill holds right now does not come back. */
export function endTaskSms(taskId: string): number {
  for (const r of all().values()) if (r.taskId === taskId && r.state === 'used') endedInFill.add(r.id);
  const open = [...all().values()].filter((r) => r.taskId === taskId && (r.state === 'pending' || r.state === 'approved'));
  for (const r of open) finish(r, 'expired', Date.now(), 'task');
  return open.length;
}

/** The task's approved request for this site whose code waits to be typed. */
export function approvedSms(taskId: string, site: string, now = Date.now()): SmsRequest | undefined {
  sweepSms(now);
  return [...all().values()].find((r) => r.taskId === taskId && r.site === site && r.state === 'approved' && codes.has(r.id));
}

/** The code, cleaned: spaces and dashes go (123 456, 123-456). */
export function cleanCode(v: unknown): string {
  const c = String(v ?? '').replace(/[\s-]/g, '');
  if (!CODE.test(c)) throw new Error('The code must be 3 to 12 letters or digits.');
  return c;
}

/** Phone listener only (mobile.ts): the person approved with Face ID and sends the code. */
export function approveSms(person: string, id: string, input: { code?: unknown; sender?: unknown; via?: unknown }, now = Date.now()): SmsRequest {
  sweepSms(now);
  const r = all().get(id);
  if (!r || r.person !== person) throw new Error('No such request.');
  if (r.state !== 'pending') throw new Error(`This request is ${r.state} already.`);
  const code = cleanCode(input.code);
  const sender = typeof input.sender === 'string' && input.sender.trim() ? input.sender.trim().slice(0, 60) : undefined;
  if (sender) r.sender = sender;
  r.via = input.via === 'automation' ? 'automation' : 'typed';
  codes.set(r.id, code);
  r.state = 'approved';
  r.decidedAt = now;
  save();
  wake(r.id);
  tell(r, 'decided');
  return r;
}

export function denySms(person: string, id: string, now = Date.now()): SmsRequest {
  const r = all().get(id);
  if (!r || r.person !== person) throw new Error('No such request.');
  if (r.state === 'pending' || r.state === 'approved') finish(r, 'denied', now);
  return r;
}

/** Takes the code for the one fill: afterwards it is gone, whatever the page does. */
export function takeCode(id: string): string | null {
  const r = all().get(id);
  const c = codes.get(id);
  if (!r || r.state !== 'approved' || !c) return null;
  finish(r, 'used');
  return c;
}

/** The fill typed nothing (no code field in any frame): the code is not spent, so it waits again for the rest of its
 *  time (CODE_MS from the approval), unless its task ended meanwhile. Only for a fill that put the code nowhere. */
export function returnCode(id: string, code: string, now = Date.now()): boolean {
  const r = all().get(id);
  if (!r || r.state !== 'used' || endedInFill.has(id) || now - (r.decidedAt ?? r.createdAt) > CODE_MS) return false;
  r.state = 'approved';
  codes.set(r.id, code);
  save();
  // Not a new decision: the person sent nothing again (no row, no message to the agent; the phone shows it again).
  tell(r, 'returned');
  return true;
}

/** Waits until the request is decided (or ms passed). */
export function waitForSms(id: string, ms: number): Promise<SmsRequest | undefined> {
  const r = all().get(id);
  if (!r || r.state !== 'pending') return Promise.resolve(r);
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(t);
      waiters.get(id)?.delete(done);
      resolve(all().get(id));
    };
    const t = setTimeout(done, ms);
    t.unref?.();
    if (!waiters.has(id)) waiters.set(id, new Set());
    waiters.get(id)!.add(done);
  });
}

/** What the phone shows (never a code): open requests first, then the last ended ones. `until`: when an approved
 *  code is dropped; 0 for every other state (an open request has no end). */
export function smsView(person: string, now = Date.now()) {
  sweepSms(now);
  return [...all().values()]
    .filter((r) => r.person === person)
    .sort((a, b) => (a.state === 'pending' ? 0 : 1) - (b.state === 'pending' ? 0 : 1) || b.createdAt - a.createdAt)
    .slice(0, 20)
    .map((r) => ({ id: r.id, taskId: r.taskId, taskTitle: r.taskTitle, reason: r.reason, site: r.site, host: r.host, from: r.from ?? null, state: r.state, createdAt: r.createdAt, decidedAt: r.decidedAt ?? null, sender: r.sender ?? null, until: r.state === 'approved' ? (r.decidedAt ?? r.createdAt) + CODE_MS : 0 }));
}

export function _resetSms() {
  all().clear();
  save();
  codes.clear();
  endedInFill.clear();
  waiters.clear();
}

/** For tests: forget what is in memory, as a restart does (the file stays). */
export function _reloadSms() {
  requests = null;
  codes.clear();
  waiters.clear();
}
