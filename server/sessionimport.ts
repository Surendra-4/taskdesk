// "Bring your sessions": the person's own Claude Code, Codex and Antigravity sessions from outside Taskdesk become
// Taskdesk tasks (onboarding's import screen, ⌘K "Bring in sessions", `GET`/`POST /api/session-import`).
//
// Where the sessions are read: this machine (the person's own home: in single-user mode in process, on a shared server
// through their kit, `taskdesk sessions`) and each paired Mac that is online (the named actions sessions.list and
// sessions.show, macactions.ts; they run under the Mac guard like any job). The scanner is kit/lib/sessions.mjs.
//
// What a task gets: the session's title and folder, its messages (the last 80) as the chat, and `imported`. A session
// on this machine whose engine is set up here keeps its id (sessionId + sessionProvider), so the next message resumes
// the very session (Claude Code --resume, Codex resumeThread, Antigravity session/resume). Every other one (another
// computer, an engine not set up here) has its id kept with a place or provider that differs, so the runner's handover
// starts a new session with the conversation so far (runner.ts, "moved to …"); ⌘K › Run this task on my computer
// later resumes a Mac's Claude Code session there.
//
// Sessions Taskdesk ran itself are never offered: every id a task ever had (`ownSessionIds` in store.ts) and the
// scanner's own filters (Agent SDK, codex exec, Taskdesk's agy calls).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { listSessions, showSession, type Engine, type SessionFull, type SessionMeta } from '../kit/lib/sessions.mjs';
import { kitJson } from './kit.ts';
import { getPerson, isMultiplayer } from './people.ts';
import { personHome } from './authz.ts';
import { macStatus, runOnMac } from './macchannel.ts';
import { MAC_PLACE } from './macplace.ts';
import { listProviders, type Provider } from './providers.ts';
import { modelFor } from './routes/accounts.ts';
import { activity } from './activity.ts';
import { addEvent, createTask, listTasks, ownSessionIds, updateTask, type CreatedBy, type Task } from './store.ts';
import { clip } from '../web/imagerefs.ts';

export type Source = { id: string; name: string; computer: boolean; sessions: SessionMeta[]; error?: string };
export type Pick = { from: string; engine: Engine; id: string };
export const HERE = 'here';
const ENGINE_NAMES: Record<Engine, string> = { claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity' };
const DAYS = 90;

/** The sessions not to offer: Taskdesk's own and the ones already brought in. */
function taken(): Set<string> {
  const ids = ownSessionIds();
  for (const t of listTasks()) {
    if (t.sessionId) ids.add(t.sessionId);
    if (t.freshRun?.sessionId) ids.add(t.freshRun.sessionId);
    if (t.imported?.id) ids.add(t.imported.id);
  }
  return ids;
}

async function hereList(person: string | null): Promise<SessionMeta[]> {
  if (!isMultiplayer()) return listSessions({ days: DAYS });
  const p = person ? getPerson(person) : undefined;
  if (!p) throw new Error('This person has no home on this server.');
  const r = (await kitJson(p, ['sessions', 'list', '--days', String(DAYS)], { timeoutMs: 60_000 })) as { sessions?: SessionMeta[] };
  return r.sessions ?? [];
}

async function hereShow(person: string | null, engine: Engine, id: string): Promise<SessionFull | null> {
  if (!isMultiplayer()) return showSession(engine, id);
  const p = person ? getPerson(person) : undefined;
  if (!p) return null;
  try {
    return (await kitJson(p, ['sessions', 'show', engine, id], { timeoutMs: 60_000 })) as SessionFull;
  } catch {
    return null;
  }
}

/** The Macs a person can read sessions from now (online; Windows and Linux computers have no kit actions). */
function computers(person: string | null) {
  return macStatus(person).macs.filter((m) => (m.platform ?? 'mac') === 'mac' && m.online);
}

async function macJson<T>(person: string | null, macId: string, action: { name: string; args?: Record<string, string> }): Promise<T> {
  const r = await runOnMac(person, '', { command: '', action, mac: macId, timeoutMs: 90_000 }, 'you (Bring in sessions)');
  if (r.error) throw new Error(r.error);
  let parsed: unknown;
  try {
    parsed = JSON.parse(r.output.trim().split('\n').pop() ?? '');
  } catch {
    throw new Error(/unknown action/i.test(r.output) ? 'Update Taskdesk on this computer first (Taskdesk › Update Now).' : 'The computer did not answer with a session list. Update Taskdesk on it first.');
  }
  if (parsed && typeof parsed === 'object' && 'error' in parsed) throw new Error(String((parsed as { error: unknown }).error));
  return parsed as T;
}

/** Every place the person's sessions are, each with the sessions not yet in Taskdesk (newest first). */
export async function importable(person: string | null): Promise<Source[]> {
  const skip = taken();
  const keep = (list: SessionMeta[]) => list.filter((s) => !skip.has(s.id));
  const out: Source[] = [];
  const here: Source = { id: HERE, name: isMultiplayer() ? 'This server' : 'This computer', computer: false, sessions: [] };
  try {
    here.sessions = keep(await hereList(person));
  } catch (e) {
    here.error = (e as Error).message;
  }
  out.push(here);
  // On a shared server the person's own sessions are mostly on their computer.
  if (isMultiplayer() || process.env.TASKDESK_MODE === 'server') {
    await Promise.all(
      computers(person).map(async (m) => {
        const src: Source = { id: m.id, name: m.host ?? m.name, computer: true, sessions: [] };
        try {
          src.sessions = keep((await macJson<{ sessions?: SessionMeta[] }>(person, m.id, { name: 'sessions.list', args: { days: String(DAYS) } })).sessions ?? []);
        } catch (e) {
          src.error = (e as Error).message;
        }
        out.push(src);
      }),
    );
  }
  return out;
}

/** The provider set up here for an engine (Claude: the Claude provider), or null. */
const providerFor = (engine: Engine, providers: Provider[] = listProviders()) => providers.find((p) => p.kind === engine) ?? null;

/** A folder of the session on this machine: its own path, the same path below the person's home (a computer's
 *  `/Users/x/Source/app` → `~/Source/app`), else the home folder. Pure but for the existence checks. */
export function localFolder(cwd: string | null, fromHome: string | null, home: string, exists = (p: string) => fs.existsSync(p)): string {
  if (cwd && cwd.startsWith(home + path.sep) && exists(cwd)) return cwd;
  if (cwd && fromHome && (cwd === fromHome || cwd.startsWith(fromHome + path.sep))) {
    const mapped = path.join(home, path.relative(fromHome, cwd));
    if (exists(mapped)) return mapped;
  }
  return home;
}

/** One picked session → a task. Returns the task, or why not. */
async function importOne(person: string | null, pick: Pick, sources: Map<string, string>, createdBy?: CreatedBy): Promise<{ task?: Task; error?: string }> {
  if (taken().has(pick.id)) return { error: 'already in Taskdesk' };
  const computer = pick.from !== HERE;
  let s: SessionFull | null = null;
  try {
    s = computer ? await macJson<SessionFull>(person, pick.from, { name: 'sessions.show', args: { engine: pick.engine, id: pick.id } }) : await hereShow(person, pick.engine, pick.id);
  } catch (e) {
    return { error: (e as Error).message };
  }
  if (!s) return { error: 'not found' };
  const home = person && isMultiplayer() ? personHome(getPerson(person)!) : os.homedir();
  const cwd = computer ? localFolder(s.cwd, s.home, home) : s.cwd && fs.existsSync(s.cwd) ? s.cwd : home;
  const provider = providerFor(pick.engine);
  // The task runs on the engine's provider when it is set up here; else on the default (the handover carries it over).
  const run = provider ?? providerFor('claude') ?? listProviders()[0];
  const model = (await modelFor(run, undefined)) ?? '';
  const from = sources.get(pick.from) ?? (computer ? 'your computer' : 'this computer');
  const task = createTask({ prompt: s.messages.find((m) => m.role === 'user')?.text ?? s.title, cwd, model, provider: run.id, title: clip(s.title, 90), ...(person ? { owner: person } : {}), ...(createdBy ? { createdBy } : {}) });
  const head = `Brought in from ${ENGINE_NAMES[pick.engine]} on ${from}${s.cut ? ` (its last ${s.messages.length} messages; ${s.cut} older ones stay in the session)` : ''}.`;
  activity(task.id, 'import', head);
  for (const m of s.messages) addEvent(task.id, m.role === 'user' ? { kind: 'user', text: m.text, by: 'person', mode: 'continue' } : { kind: 'assistant', text: m.text });
  // Resumes as it is: this machine and the engine set up here. Else the place or provider differs on purpose, so the
  // first turn hands the conversation over to a new session (runner.ts).
  updateTask(task.id, {
    status: 'input',
    pending: null,
    sessionId: pick.id,
    sessionProvider: provider ? provider.id : `${pick.engine}:elsewhere`,
    sessionPlace: computer ? (pick.engine === 'claude' ? MAC_PLACE : `computer:${pick.from}`) : (task.place ?? 'mac'),
    imported: { engine: pick.engine, id: pick.id, from, at: Date.now() },
  });
  return { task };
}

/** Picks one request brings in at most (each reads a whole session and makes a task). The app sends more in batches
 *  (`PICKS_PER_REQUEST` in web/sessionpick.ts); picks past it are answered as failed, never dropped unanswered. */
export const MAX_PICKS = 100;

/** The picked sessions → tasks, one after the other. */
export async function importSessions(person: string | null, picks: Pick[], createdBy?: CreatedBy): Promise<{ imported: { id: string; taskId: string }[]; failed: { id: string; error: string }[] }> {
  const names = new Map<string, string>([[HERE, isMultiplayer() ? 'this server' : 'this computer']]);
  for (const m of macStatus(person).macs) names.set(m.id, m.host ?? m.name);
  const imported: { id: string; taskId: string }[] = [];
  const failed: { id: string; error: string }[] = [];
  for (const p of picks.slice(0, MAX_PICKS)) {
    const r = await importOne(person, p, names, createdBy);
    if (r.task) imported.push({ id: p.id, taskId: r.task.id });
    else failed.push({ id: p.id, error: r.error ?? 'failed' });
  }
  for (const p of picks.slice(MAX_PICKS)) failed.push({ id: p.id, error: `not brought in: at most ${MAX_PICKS} per request` });
  return { imported, failed };
}

/** A request body's picks, checked. */
export function readPicks(body: unknown): Pick[] | string {
  const list = (body as { picks?: unknown })?.picks;
  if (!Array.isArray(list) || !list.length) return 'picks: a list of { from, engine, id }';
  const out: Pick[] = [];
  for (const x of list) {
    const p = x as Partial<Pick>;
    if (typeof p.from !== 'string' || !/^[\w.:-]{1,80}$/.test(p.from)) return 'from: "here" or a computer id';
    if (p.engine !== 'claude' && p.engine !== 'codex' && p.engine !== 'antigravity') return 'engine: claude, codex or antigravity';
    if (typeof p.id !== 'string' || !/^[\w-]{8,80}$/.test(p.id)) return 'id: a session id';
    out.push({ from: p.from, engine: p.engine, id: p.id });
  }
  return out;
}
