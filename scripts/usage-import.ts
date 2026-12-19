#!/usr/bin/env node
// Fills the usage ledger (server/usagelog.ts) for the time before Dreamshift recorded it itself, from the Claude Code
// transcripts of every person on this server. Run as root once after the deploy:
//   sudo node scripts/usage-import.ts [--data /srv/taskdesk/data] [--days 30] [--categories file.json]
// It writes only rows older than the first row the service recorded (so nothing counts twice) and can run again:
// it rewrites the imported rows (`imp: 1`) and keeps the recorded ones. Orchestrator calls kept no transcript: they are
// only in the ledger from the deploy on. Kinds: subagent = a file under subagents/; workflow = a fresh run's session
// (its first message is Dreamshift's scheduled-run note) or a scheduled message in the task's own session until the
// next message of someone else; task = the rest of a task's sessions; outside = sessions of no task.
//
// --fix YYYY-MM-DD [--to YYYY-MM-DD] [--write]: corrects the rows the service recorded itself on those days (to:
// yesterday at the latest) from the same transcripts, without --write only a report. Until the service read the final
// counts (message_delta, the results' totals), a Claude Code row had the output of the response's start, an OpenRouter
// row zeros, a restart could add a second row of one response, and a subagent's answer without a tool call no row.
// Each recorded chat, workflow or subagent row is matched to its response in the transcripts (same model, input and
// cache, within 15 min): it gets the response's final output; a second row of a response already matched is dropped;
// an OpenRouter row with zeros takes the counts of its task's response; a response of a task no row matched is added
// (`imp: 1`). Rows of other kinds, places without transcripts here and days with rows of the newer service (`x`) stay
// as they are. Each changed day is kept first in usage/backup-fix-<time>/.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

const arg = (name: string, dflt: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : dflt;
};
const DATA = arg('data', '/srv/taskdesk/data');
const DAYS = Number(arg('days', '30'));
const CATS = arg('categories', '');
const USAGE = path.join(DATA, 'usage');
const FIX = arg('fix', '');
const FIX_TO = arg('to', new Date(Date.now() - 86_400_000).toISOString().slice(0, 10));
const WRITE = process.argv.includes('--write');
const fixFrom = FIX ? Date.parse(`${FIX}T00:00:00Z`) : NaN;
const fixTo = FIX ? Date.parse(`${FIX_TO}T00:00:00Z`) + 86_400_000 : NaN;
if (FIX && !(fixFrom < fixTo && fixTo <= Date.parse(new Date().toISOString().slice(0, 10)))) {
  console.error('--fix: a day before --to, and --to before today (the service still writes today)');
  process.exit(1);
}
const MATCH_MS = 15 * 60_000;
const since = FIX ? fixFrom - MATCH_MS : Date.now() - DAYS * 86_400_000;

type Row = { t: number; p?: string; task?: string; s?: string; k: string; m: string; i: number; o: number; cr: number; cw: number; c1?: number; imp?: 1; v?: string; x?: 1 };

// ---- the cutoff: the first row the service wrote itself ----
fs.mkdirSync(USAGE, { recursive: true });
let cutoff = Date.now();
for (const f of fs.readdirSync(USAGE).filter((f) => /^\d{4}-\d\d-\d\d\.jsonl$/.test(f)))
  for (const line of fs.readFileSync(path.join(USAGE, f), 'utf8').split('\n')) {
    if (!line) continue;
    try {
      const r = JSON.parse(line) as Row;
      if (!r.imp && r.t < cutoff) cutoff = r.t;
    } catch {}
  }

// ---- tasks, sessions, scheduled-run windows ----
type Task = { id: string; owner?: string; title: string; sessionId?: string; freshRun?: { sessionId?: string }; freshCards?: { sessionId?: string }[] | null; workflow?: { jobs?: { prompt?: string }[] } };
const tasks = JSON.parse(fs.readFileSync(path.join(DATA, 'tasks.json'), 'utf8')) as Task[];
const byId = new Map(tasks.map((t) => [t.id, t]));
const sess2task = new Map<string, string>();
for (const t of tasks) for (const s of [t.sessionId, t.freshRun?.sessionId, ...(t.freshCards ?? []).map((c) => c.sessionId)]) if (s) sess2task.set(s, t.id);
const FRESH = '[Dreamshift: a scheduled run';
const NOTICE = /^(The Dreamshift service restarted|Dreamshift can go on|The Claude account was switched|\[A note from|\[Reminder)/;
/** Per task: [start, end) of scheduled runs in the task's own session. */
const windows = new Map<string, [number, number][]>();
const evDir = path.join(DATA, 'events');
for (const f of fs.readdirSync(evDir).filter((f) => f.endsWith('.jsonl'))) {
  const tid = f.slice(0, -6);
  const prefixes = (byId.get(tid)?.workflow?.jobs ?? []).map((j) => (j.prompt ?? '').slice(0, 50)).filter(Boolean);
  const users: { at: number; by: string; text: string }[] = [];
  for (const line of fs.readFileSync(path.join(evDir, f), 'utf8').split('\n')) {
    if (!line) continue;
    let o: Record<string, unknown>;
    try {
      o = JSON.parse(line);
    } catch {
      continue;
    }
    const sid = (o.fields as { sessionId?: string } | undefined)?.sessionId ?? (o.sessionId as string | undefined);
    if (sid && !sess2task.has(sid)) sess2task.set(sid, tid);
    if (o.kind === 'user' && typeof o.at === 'number') users.push({ at: o.at, by: String(o.by ?? ''), text: String(o.text ?? '') });
  }
  const rep = new Map<string, number>();
  for (const u of users) if (u.by === 'system') rep.set(u.text.slice(0, 45), (rep.get(u.text.slice(0, 45)) ?? 0) + 1);
  const isRun = (u: (typeof users)[number]) => u.by === 'system' && !NOTICE.test(u.text) && (u.text.startsWith(FRESH) || prefixes.some((p) => u.text.startsWith(p)) || (rep.get(u.text.slice(0, 45)) ?? 0) >= 3);
  const w: [number, number][] = [];
  let open: number | null = null;
  for (const u of users.sort((a, b) => a.at - b.at)) {
    if (u.by === 'orchestrator' || (u.by === 'system' && NOTICE.test(u.text))) continue;
    if (open !== null) w.push([open, u.at]);
    open = isRun(u) ? u.at : null;
  }
  if (open !== null) w.push([open, Infinity]);
  if (w.length) windows.set(tid, w);
}
const inRun = (tid: string, t: number) => (windows.get(tid) ?? []).some(([a, b]) => t >= a - 2000 && t < b);

// ---- transcripts ----
const roots: [string, string][] = [];
for (const home of fs.readdirSync('/home')) {
  const person = home === 'taskdesk' ? 'service' : home.replace(/^td-/, '');
  if (!home.startsWith('td-') && home !== 'taskdesk') continue;
  roots.push([person, `/home/${home}/.claude/projects`]);
  const tmp = `/home/${home}/tmp`;
  if (fs.existsSync(tmp)) for (const d of fs.readdirSync(tmp)) roots.push([person, path.join(tmp, d, '.claude/projects')]);
}
function* walk(dir: string): Generator<string> {
  let list: fs.Dirent[];
  try {
    list = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of list) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) yield* walk(p);
    else if (e.name.endsWith('.jsonl')) yield p;
  }
}

const msgs = new Map<string, Row>();
const firstText = new Map<string, string>();
const freshSess = new Set<string>();
for (const [person, root] of roots) {
  for (const file of walk(root)) {
    if (fs.statSync(file).mtimeMs < since) continue;
    const parts = path.relative(root, file).split(path.sep);
    const sub = parts.includes('subagents');
    const sid = sub ? parts[parts.indexOf('subagents') - 1] : path.basename(file, '.jsonl');
    const rl = readline.createInterface({ input: fs.createReadStream(file, { encoding: 'utf8' }), crlfDelay: Infinity });
    for await (const line of rl) {
      if (!sub && !firstText.has(sid) && line.includes('"type":"user"')) {
        try {
          const o = JSON.parse(line);
          const c = o.message?.content;
          const text = typeof c === 'string' ? c : Array.isArray(c) ? (c.find((b: { type?: string }) => b.type === 'text')?.text ?? '') : '';
          if (text && !o.isMeta) {
            firstText.set(sid, text);
            if (text.startsWith(FRESH)) freshSess.add(sid);
          }
        } catch {}
      }
      if (!line.includes('"assistant"')) continue;
      let o: { type?: string; timestamp?: string; uuid?: string; requestId?: string; message?: { id?: string; model?: string; usage?: Record<string, number> & { cache_creation?: { ephemeral_1h_input_tokens?: number } } } };
      try {
        o = JSON.parse(line);
      } catch {
        continue;
      }
      const m = o.message;
      if (o.type !== 'assistant' || !m?.usage || !m.model || m.model === '<synthetic>') continue;
      const t = Date.parse(o.timestamp ?? '');
      if (!(t >= since) || t >= (FIX ? fixTo + MATCH_MS : cutoff)) continue;
      const u = m.usage;
      const cw = u.cache_creation_input_tokens ?? 0;
      const row: Row = { t, p: person, s: sid, k: sub ? 'subagent' : 'task', m: m.model, i: u.input_tokens ?? 0, o: u.output_tokens ?? 0, cr: u.cache_read_input_tokens ?? 0, cw, imp: 1 };
      const c1 = Math.min(u.cache_creation?.ephemeral_1h_input_tokens ?? 0, cw);
      if (c1) row.c1 = c1;
      const key = m.id ?? o.requestId ?? o.uuid ?? `${sid}:${t}`;
      const old = msgs.get(key);
      // The response's first part dates it; its part with the most output has the final count.
      if (!old || row.o > old.o) msgs.set(key, { ...row, t: Math.min(t, old?.t ?? t) });
    }
  }
}

// ---- kinds, tasks, people ----
const outside = new Map<string, string>();
for (const r of msgs.values()) {
  const sid = r.s!;
  const tid = sess2task.get(sid);
  if (tid) {
    r.task = tid;
    delete r.s;
    const owner = byId.get(tid)?.owner;
    if (owner) r.p = owner;
    if (r.k === 'task' && (freshSess.has(sid) || inRun(tid, r.t))) r.k = 'workflow';
  } else {
    if (r.k === 'task') r.k = 'outside';
    outside.set(sid, (firstText.get(sid) ?? '').replace(/\s+/g, ' ').slice(0, 80));
  }
}

if (FIX) {
  fix();
  process.exit(0);
}

// ---- write: imported rows replace earlier imported rows; recorded rows stay ----
const byDay = new Map<string, Row[]>();
for (const r of msgs.values()) {
  const d = new Date(r.t).toISOString().slice(0, 10);
  byDay.set(d, [...(byDay.get(d) ?? []), r]);
}
for (const [day, rows] of byDay) {
  const file = path.join(USAGE, `${day}.jsonl`);
  const keep = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter((l) => l && !l.includes('"imp":1')) : [];
  rows.sort((a, b) => a.t - b.t);
  fs.writeFileSync(file, [...rows.map((r) => JSON.stringify(r)), ...keep].join('\n') + '\n');
}

// ---- categories: titles of outside sessions, and seeds from an earlier classification ----
const catFile = path.join(USAGE, 'categories.json');
const cats = fs.existsSync(catFile) ? (JSON.parse(fs.readFileSync(catFile, 'utf8')) as Record<string, { c: string; title?: string; at: number }>) : {};
const seed = CATS && fs.existsSync(CATS) ? (JSON.parse(fs.readFileSync(CATS, 'utf8')) as Record<string, { category: string; title?: string }>) : {};
for (const [id, v] of Object.entries(seed)) if (!cats[id] && v.category) cats[id] = { c: v.category, title: v.title, at: Date.now() };
for (const [sid, title] of outside) {
  const id = `s:${sid}`;
  cats[id] = { c: cats[id]?.c ?? 'other', title: title || 'Claude Code session outside Dreamshift', at: cats[id]?.at ?? Date.now() };
}
fs.writeFileSync(catFile, JSON.stringify(cats));

// The service owns the ledger (it appends to the same files).
const { uid, gid } = fs.statSync(DATA);
for (const f of [USAGE, catFile, ...[...byDay.keys()].map((d) => path.join(USAGE, `${d}.jsonl`))]) fs.chownSync(f, uid, gid);

const kinds: Record<string, number> = {};
for (const r of msgs.values()) kinds[r.k] = (kinds[r.k] ?? 0) + 1;
console.log(`imported ${msgs.size} rows before ${new Date(cutoff).toISOString()} into ${byDay.size} days: ${JSON.stringify(kinds)}`);

// ---- --fix: correct the recorded rows of past days ----
function fix(): void {
  const FIXED = new Set(['task', 'workflow', 'subagent']);
  const sig = (r: Pick<Row, 'm' | 'i' | 'cr' | 'cw'>) => `${r.m}|${r.i}|${r.cr}|${r.cw}`;
  type Resp = Row & { used?: boolean };
  const bySig = new Map<string, Resp[]>();
  const byTask = new Map<string, Resp[]>();
  for (const r of msgs.values() as Iterable<Resp>) {
    bySig.set(sig(r), [...(bySig.get(sig(r)) ?? []), r]);
    if (r.task) byTask.set(r.task, [...(byTask.get(r.task) ?? []), r]);
  }
  const nearest = (list: Resp[] | undefined, t: number, ok: (r: Resp) => boolean) => {
    let best: Resp | undefined;
    for (const r of list ?? []) if (ok(r) && Math.abs(r.t - t) <= MATCH_MS && (!best || Math.abs(r.t - t) < Math.abs(best.t - t))) best = r;
    return best;
  };
  const backup = path.join(USAGE, `backup-fix-${new Date().toISOString().replace(/[:.]/g, '-')}`);
  const total = { raised: 0, output: 0, dropped: 0, filled: 0, added: 0 };
  const days: { day: string; file: string; size: number; lines: string[] }[] = [];
  for (let d = fixFrom; d < fixTo; d += 86_400_000) {
    const day = new Date(d).toISOString().slice(0, 10);
    const file = path.join(USAGE, `${day}.jsonl`);
    if (!fs.existsSync(file)) continue;
    const text = fs.readFileSync(file, 'utf8');
    days.push({ day, file, size: Buffer.byteLength(text), lines: text.split('\n').filter(Boolean) });
  }
  // Days the newer service recorded already have the final counts (and `x` rows for the rest): left as they are.
  const skipped = days.filter((d) => d.lines.some((l) => l.includes('"x":1'))).map((d) => d.day);
  const todo = days.filter((d) => !skipped.includes(d.day));
  for (const d of todo) {
    const rows = d.lines.map((line) => {
      try {
        return { line, r: JSON.parse(line) as Row };
      } catch {
        return { line, r: null };
      }
    });
    const n = { raised: 0, output: 0, dropped: 0, filled: 0, added: 0 };
    const keep: string[] = [];
    const fixable = (r: Row | null): r is Row => !!r && typeof r.m === 'string' && FIXED.has(r.k) && r.v !== 'codex' && !r.x;
    // 1. Each row to its response (same model, input and cache); a second row of a response is a duplicate.
    const zero: { line: string; r: Row }[] = [];
    for (const { line, r } of rows.sort((a, b) => (a.r?.t ?? 0) - (b.r?.t ?? 0))) {
      if (!fixable(r)) {
        keep.push(line);
        continue;
      }
      if (!(r.i + r.o + r.cr + r.cw)) {
        zero.push({ line, r });
        continue;
      }
      const list = bySig.get(sig(r));
      const free = nearest(list, r.t, (x) => !x.used);
      if (free) {
        free.used = true;
        if (free.o > r.o) {
          n.raised++;
          n.output += free.o - r.o;
          r.o = free.o;
        }
        keep.push(JSON.stringify(r));
      } else if (nearest(list, r.t, (x) => !!x.used)) n.dropped++;
      else keep.push(line);
    }
    // 2. A row with zeros (OpenRouter before message_delta) takes the counts of its task's response of that model.
    for (const { line, r } of zero) {
      const free = r.task ? nearest(byTask.get(r.task), r.t, (x) => !x.used && x.m === r.m) : undefined;
      if (!free) {
        keep.push(line);
        continue;
      }
      free.used = true;
      n.filled++;
      keep.push(JSON.stringify({ ...r, i: free.i, o: free.o, cr: free.cr, cw: free.cw, ...(free.c1 ? { c1: free.c1 } : {}) }));
    }
    // 3. A response of a task on this day that no row matched: a call the service never saw.
    const start = Date.parse(`${d.day}T00:00:00Z`);
    for (const r of msgs.values() as Iterable<Resp>) {
      if (r.used || !r.task || r.t < start || r.t >= start + 86_400_000) continue;
      r.used = true;
      n.added++;
      const { used: _u, ...row } = r;
      keep.push(JSON.stringify(row));
    }
    for (const k of Object.keys(total) as (keyof typeof total)[]) total[k] += n[k];
    console.log(`${d.day}: ${d.lines.length} rows; ${n.raised} raised (+${n.output} output), ${n.dropped} duplicates dropped, ${n.filled} zero rows filled, ${n.added} added`);
    if (!WRITE || !(n.raised + n.dropped + n.filled + n.added)) continue;
    if (fs.statSync(d.file).size !== d.size) {
      console.error(`${d.day}: the file changed while this ran, not written; run again`);
      continue;
    }
    fs.mkdirSync(backup, { recursive: true });
    fs.copyFileSync(d.file, path.join(backup, path.basename(d.file)));
    const tmp = `${d.file}.fix`;
    fs.writeFileSync(tmp, keep.join('\n') + '\n');
    const { uid, gid } = fs.statSync(d.file);
    fs.chownSync(tmp, uid, gid);
    fs.renameSync(tmp, d.file);
  }
  if (skipped.length) console.log(`left as they are (recorded with the final counts): ${skipped.join(', ')}`);
  console.log(`${WRITE ? 'fixed' : 'would fix (run again with --write)'}: ${total.raised} rows raised (+${total.output} output), ${total.dropped} duplicates dropped, ${total.filled} zero rows filled, ${total.added} responses added${WRITE && fs.existsSync(backup) ? `; the days before: ${backup}` : ''}`);
}
