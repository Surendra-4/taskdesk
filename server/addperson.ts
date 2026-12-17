// Adding a person to a shared server from the app (Settings › Team), done by root. The service runs as the
// unprivileged user `taskdesk` and never gets root, so it works like the server updates (serverupdate.ts) and the
// security hardening (serversecurity.ts): the two sides talk through files only.
//
// - the request, written here into <data>/people/request.json (the service's own folder): who to add, already checked
//   here. A path unit (deploy/taskdesk-people.path) starts deploy/taskdesk-people.service, which runs
//   scripts/server/people-request.sh as root: it reads the file without following a link, checks every field again with
//   its own rules, runs scripts/add-person.sh (the account; the service gets the new home by ACL without a restart),
//   scripts/person-gateway.sh and makes the person's first invite link to the Taskdesk network. Seconds, no
//   restart: the service reads people.json again when the status says done (invites.ts syncAddStatus).
// - the state, written by that script into /var/lib/taskdesk-people/status.json (root-owned, readable here): running
//   (with its step: account, gateway, invite), done (with the invite link) or failed (with
//   the last lines of what went wrong).
//
// Who: an admin's own click (never an agent). The invite link is for the new person's first device: valid 30 minutes.
//
// Removing a person (Settings › Team › Remove from server, removeperson.ts) uses the same two files: the service does
// what it may itself at once (people.json, sessions, phone token, network devices) and leaves a request with
// `kind: "remove"` for the root part (scripts/remove-person.sh: gateway, wrapper lists, the Linux user's processes);
// the status then carries `kind: "remove"` too. A role change needs no root: the admin flag lives in people.json,
// which the service writes (people.ts setAdmin).
import fs from 'node:fs';
import path from 'node:path';
import { spellLetters } from '../kit/lib/letters.mjs';
import { meshLogin } from './mesh.ts';
import { cleanName, nameFree, type PersonId } from './people.ts';
import { DATA_DIR } from './store.ts';

export const PEOPLE_STATUS = process.env.TASKDESK_PEOPLE_STATUS ?? '/var/lib/taskdesk-people/status.json';
export const PEOPLE_DIR = path.join(DATA_DIR, 'people');
export const REQUEST_FILE = path.join(PEOPLE_DIR, 'request.json');

/** Ids nobody takes: they are words Taskdesk itself uses for something else. */
export const RESERVED_IDS = ['company', 'agent', 'all', 'me', 'owner', 'nobody', 'system', 'taskdesk', 'admin'];
const ID = /^[a-z][a-z0-9-]{0,29}$/;

export type NewPerson = { name: string; admin?: boolean };
export type PersonRequest = { rid: string; id: PersonId; name: string; login: string; admin: boolean; mesh: boolean };
/** The root part of a removal: the person is out of people.json already (the root script checks that). */
export type RemoveRequest = { kind: 'remove'; rid: string; id: PersonId; name: string };

type Member = { id: string; admin: boolean };
/** Why an admin may not change this person's role, or null. `me`: the admin who clicks. Pure.
 *  Never your own role (another admin does that, so nobody locks themselves out by a slip), never the last admin. */
export function checkRoleChange(me: string, id: string, admin: boolean, people: Member[]): string | null {
  const p = people.find((x) => x.id === id);
  if (!p) return 'This person is not on this server.';
  if (id === me) return 'You cannot change your own role. Ask another admin.';
  if (!admin && p.admin && people.filter((x) => x.admin).length <= 1) return 'This server needs at least one admin.';
  return null;
}
/** Why an admin may not remove this person, or null. Never yourself, never the last admin. Pure. */
export function checkRemove(me: string, id: string, people: Member[]): string | null {
  const p = people.find((x) => x.id === id);
  if (!p) return 'This person is not on this server.';
  if (id === me) return 'You cannot remove yourself. Ask another admin.';
  if (p.admin && people.filter((x) => x.admin).length <= 1) return 'This server needs at least one admin.';
  return null;
}

/** A display name as an id: ASCII letters and digits, dashes between words, starting with a letter. '' when nothing is left. Pure. */
export function idFromName(name: string): string {
  const base = spellLetters(name)
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/^[0-9-]+/, '');
  return base.slice(0, 24).replace(/-+$/, '');
}

/** The first free id for a name: `ana`, then `ana-2`, `ana-3`. */
export function freeId(base: string, taken: string[]): string {
  const used = new Set([...taken, ...RESERVED_IDS]);
  if (!used.has(base)) return base;
  for (let i = 2; i < 100; i++) {
    const id = `${base}-${i}`;
    if (!used.has(id)) return id;
  }
  return '';
}

/**
 * The request for a new person, or a sentence that says what to change. `mesh`: the Taskdesk network is set up on this
 * server, the only way people reach it: the person's login is made from their id (`<id>@taskdesk.invalid`) and they
 * join with a code. Without it nobody could sign in, so nobody is added. Pure.
 */
export function checkNewPerson(
  input: NewPerson,
  existing: { id: string; name: string }[],
  mesh: boolean,
  rid: string,
): { ok: true; request: PersonRequest } | { ok: false; error: string } {
  if (!mesh) return { ok: false, error: 'Set up the Taskdesk network on this server first: people join it with a code.' };
  const name = cleanName(input.name);
  if (!name) return { ok: false, error: 'Write the name of the person.' };
  if (/^-/.test(name)) return { ok: false, error: 'The name cannot start with a dash.' };
  if (!nameFree('', name, existing)) return { ok: false, error: 'Another person has this name, or it is reserved. Use a different one.' };
  const base = idFromName(name);
  if (!base) return { ok: false, error: 'The name needs at least one letter (a to z).' };
  const id = freeId(base, existing.map((p) => p.id));
  if (!id || !ID.test(id)) return { ok: false, error: 'Taskdesk could not make an id from this name. Use a simpler name.' };
  return { ok: true, request: { rid, id, name, login: meshLogin(id), admin: input.admin === true, mesh } };
}

export type AddState = 'running' | 'done' | 'failed';
export type AddStatus = {
  /** The root side is set up on this server (install-server.sh has run since it existed). */
  installed: boolean;
  /** What the last run did: add a person (also when missing: runs from before removals existed) or remove one. */
  kind?: 'add' | 'remove';
  rid?: string;
  state?: AddState;
  /** How far a running add got: the account (Linux user, access, people.json), the connector gateway, the invite link. */
  step?: AddStep;
  id?: string;
  name?: string;
  /** A one-time invite link for the person's first device. */
  code?: string;
  /** What went wrong (the last lines of the run) or a short note. */
  message?: string;
  /** When the run ended (or started, while it runs), ms. */
  at?: number;
};

const STATES: AddState[] = ['running', 'done', 'failed'];
export type AddStep = 'account' | 'gateway' | 'invite';
const STEPS: AddStep[] = ['account', 'gateway', 'invite'];

/** The status file as the root script writes it; anything odd in it is left out, never trusted as is. Pure. */
export function parseAddStatus(text: string | null): AddStatus {
  if (text === null) return { installed: false };
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return { installed: true };
  }
  const out: AddStatus = { installed: true };
  const str = (v: unknown, max: number) => (typeof v === 'string' && v ? v.slice(0, max) : undefined);
  const rid = str(raw.rid, 32);
  if (rid && /^[0-9a-f]{8,32}$/.test(rid)) out.rid = rid;
  if (raw.kind === 'add' || raw.kind === 'remove') out.kind = raw.kind;
  if (STATES.includes(raw.state as AddState)) out.state = raw.state as AddState;
  if (out.state === 'running' && STEPS.includes(raw.step as AddStep)) out.step = raw.step as AddStep;
  const id = str(raw.id, 40);
  if (id && ID.test(id)) out.id = id;
  const name = str(raw.name, 60);
  if (name) out.name = name;
  const code = str(raw.code, 1000);
  if (code && /^taskdesk:\/\/join\?[\w%.=&:~+\-]+$/.test(code)) out.code = code;
  const message = str(raw.message, 1500);
  if (message) out.message = message;
  if (typeof raw.at === 'number' && Number.isFinite(raw.at) && raw.at > 0) out.at = raw.at < 1e12 ? raw.at * 1000 : raw.at;
  return out;
}

export function addStatus(): AddStatus {
  let text: string | null = null;
  try {
    text = fs.readFileSync(PEOPLE_STATUS, 'utf8');
  } catch {
    /* not installed here */
  }
  const st = parseAddStatus(text);
  // The folder install-server.sh makes for the requests also says the root side is there, before the first run.
  if (!st.installed && fs.existsSync(PEOPLE_DIR) && fs.existsSync(path.dirname(PEOPLE_STATUS))) st.installed = true;
  return st;
}

/** Whether a request still waits for root (one at a time). */
export const requestWaiting = (): boolean => fs.existsSync(REQUEST_FILE);

/** Leaves the request for root. Throws a sentence when one is already waiting or the folder is missing. */
export function writeRequest(req: PersonRequest | RemoveRequest): void {
  if (!fs.existsSync(PEOPLE_DIR)) throw new Error('This server cannot add people from the app yet: an admin runs scripts/install-server.sh once.');
  if (fs.existsSync(REQUEST_FILE)) throw new Error('Another person is being added. Wait until it is done.');
  const tmp = `${REQUEST_FILE}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(req)}\n`, { mode: 0o600 });
  fs.renameSync(tmp, REQUEST_FILE);
}
