// Usage: where the Claude capacity goes. Every model call Dreamshift makes is one row in a daily ledger
// (`<data>/usage/YYYY-MM-DD.jsonl`, UTC days): the turns of a task, scheduled workflow runs, subagents, the
// orchestrator and Dreamshift's own small calls (router, summaries, titles). `scripts/usage-import.ts` fills earlier days
// from the Claude Code transcripts (also sessions outside Dreamshift: kind "outside").
// Cost is the list price of the tokens (prices.ts: a list fetched from OpenRouter every 12 hours, for Claude and every
// other model). For Claude accounts it measures how fast the limits fill, not money; "paid" is what the calls really
// cost: the list price of the calls paid per use (OpenRouter, an API key, a custom endpoint). Each task gets a category (coding, ops, …) from a small model on OpenRouter, cached in
// `<data>/usage/categories.json`. GET /api/usage gives the summary (routes/usage.ts): admins see everyone, others
// only their own tasks.
import fs from 'node:fs';
import { setImmediate } from 'node:timers/promises';
import type { CodexUsageRow } from '../kit/lib/codexusage.mjs';
import path from 'node:path';
import { DATA_DIR, getEvents, getTask, listTasks } from './store.ts';
import { isClaude, priceFor, priceIn, priceList, type ModelPrice, type Price } from './prices.ts';
import { wallOf } from '../web/wallclock.ts';
import { firstJsonObject } from './modeljson.ts';

export type UsageKind = 'task' | 'workflow' | 'subagent' | 'orchestrator' | 'taskdesk' | 'outside';
export const KINDS: UsageKind[] = ['task', 'workflow', 'subagent', 'orchestrator', 'taskdesk', 'outside'];
export const KIND_LABEL: Record<UsageKind, string> = {
  task: 'Chat turns',
  workflow: 'Scheduled runs',
  subagent: 'Subagents',
  orchestrator: 'Orchestrator',
  taskdesk: 'Router, summaries',
  outside: 'Outside Dreamshift',
};

export type Category = 'coding' | 'ops' | 'research' | 'assistant' | 'watch' | 'other';
export const CATEGORIES: Category[] = ['coding', 'ops', 'research', 'assistant', 'watch', 'other'];
export const CATEGORY_LABEL: Record<Category | 'unsorted', string> = {
  coding: 'Coding',
  ops: 'Ops, DevOps',
  research: 'Research, planning',
  assistant: 'Personal assistant',
  watch: 'Mail, Slack, PR watch',
  other: 'Other',
  unsorted: 'Not sorted yet',
};

/** One API response. `task` or `s` (a session outside Dreamshift) says what it belongs to. */
export type UsageRow = {
  t: number;
  p?: string;
  task?: string;
  s?: string;
  k: UsageKind;
  m: string;
  a?: string;
  i: number;
  o: number;
  cr: number;
  cw: number;
  /** Of cw: written for 1 hour (priced higher). */
  c1?: number;
  /** The provider's kind when not a Claude account (openrouter, anthropic, ollama, …): says whether it was paid per use. */
  v?: string;
  /** Codex response id, scoped to its thread and turn, so a relay replay can skip a receipt already saved. */
  id?: string;
  /** Dreamshift supplied an API key for this call. */
  metered?: true;
  /** Web searches the call ran (`server_tool_use.web_search_requests`); not priced yet. */
  ws?: number;
  /** 'f': the call ran in fast mode (`usage.speed`). */
  sp?: 'f';
  /** The service tier when not "standard" (`usage.service_tier`, e.g. "priority"). */
  st?: string;
  /** Not a call of its own: what a call had more after its row was written, or the rest of a session's turn that no
   *  message showed (Claude Code's own totals). Counts tokens and cost, not calls, and stays out of the context stats. */
  x?: 1;
  /** With `x`: the prompt size of the call it belongs to, which picks the price tier (else the base tier). */
  pt?: number;
};

/** ACP reports total tokens for a prompt turn, which can contain several model calls.
 * `am`: the model as Antigravity names it (`gemini-4-neon-high`); not `m`, which marks a per-call row. */
export type AntigravityTurn = { t: number; p?: string; task?: string; antigravityTokens: number; am?: string };
export type LedgerRow = UsageRow | AntigravityTurn;

/** Total tokens of one ledger row across all AI providers and engines. */
export function tokensOfRow(r: LedgerRow): number {
  return 'antigravityTokens' in r ? r.antigravityTokens : r.i + r.o + r.cr + r.cw;
}

export const usageDir = () => path.join(DATA_DIR, 'usage');
const dayOf = (t: number) => new Date(t).toISOString().slice(0, 10);

// ---- cost ----

type Row = Pick<UsageRow, 'm' | 'i' | 'o' | 'cr' | 'cw' | 'c1' | 'x' | 'pt'>;

/** The prompt size that picks a call's price tier: an `x` row is not a call, its own input is not one prompt. */
const promptOf = (r: Row) => (r.x ? (r.pt ?? 0) : r.i + r.cr + r.cw);

/** The price of one call (prices.ts: the fetched list, else the built-in Claude table); null when nobody lists it. */
function priceOfRow(r: Row): Price | null {
  const mp = priceIn(priceList(), r.m);
  return mp ? priceFor(mp, promptOf(r)) : null;
}

/** List-price $ of one row, any provider's model; 0 for a model no price list names (a local model). */
export function costOf(r: Row): number {
  const c = costPartsOf(r);
  return c.input + c.output + c.cacheRead + c.cacheWrite;
}

/**
 * The same $ of one row, split by what the call paid for: new input, the answer, reading the prompt cache and
 * writing it. The four add up to `costOf`; the parts show what makes the limits fill (a big context is mostly cache
 * reads and writes).
 */
export function costPartsOf(r: Row): { input: number; output: number; cacheRead: number; cacheWrite: number } {
  return costPartsAt(r, priceOfRow(r));
}

function costPartsAt(r: Row, p: Price | null) {
  if (!p) return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  const c1 = Math.min(r.c1 ?? 0, r.cw);
  return {
    input: (r.i * p.i) / 1e6,
    output: (r.o * p.o) / 1e6,
    cacheRead: (r.cr * p.cr) / 1e6,
    cacheWrite: ((r.cw - c1) * p.cw + c1 * p.c1) / 1e6,
  };
}

/**
 * Whether a call was paid per use (real money, its list price): OpenRouter, an Anthropic API key or a custom endpoint.
 * A Claude subscription account, a plan (Codex, Antigravity) and a local model cost nothing per call. Rows from before
 * the provider was recorded (`v`): an OpenRouter id (`vendor/model`) was paid, a Claude model ran on an account.
 */
export function paidPerUse(r: Pick<UsageRow, 'm' | 'v' | 'metered'>): boolean {
  if (r.metered) return true;
  if (r.v) return r.v === 'openrouter' || r.v === 'anthropic';
  return r.m.includes('/');
}

/** The $ a row really cost: its list price when paid per use, else 0 (the subscription or plan covers it). */
export const paidOf = (r: UsageRow) => (paidPerUse(r) ? costOf(r) : 0);

/** 00:00–07:00 where the person is (`tz`, else the server's zone): scheduled runs and long agents fill the limits
 *  while nobody watches. */
export const isNight = (t: number, tz?: string | null) => new Date(wallOf(t, tz ?? undefined)).getUTCHours() < 7;

export function family(m: string): string {
  if (!isClaude(m)) return 'Other';
  for (const f of ['fable', 'opus', 'sonnet', 'haiku']) if (m.includes(f)) return f[0].toUpperCase() + f.slice(1);
  return 'Other';
}

// ---- recording ----

/** The counts of a row that can still grow while its call streams. */
type Counts = { i: number; o: number; cr: number; cw: number; c1: number; ws: number };
const COUNTS = ['i', 'o', 'cr', 'cw', 'c1', 'ws'] as const;
const countsOf = (r: Partial<Counts>): Counts => ({ i: r.i ?? 0, o: r.o ?? 0, cr: r.cr ?? 0, cw: r.cw ?? 0, c1: r.c1 ?? 0, ws: r.ws ?? 0 });
const each = (f: (k: keyof Counts) => number): Counts => ({ i: f('i'), o: f('o'), cr: f('cr'), cw: f('cw'), c1: f('c1'), ws: f('ws') });
const any = (c: Counts) => COUNTS.some((k) => c[k] > 0);
/** The row with these counts; the optional ones only when not 0. */
function withCounts(row: UsageRow, c: Counts): UsageRow {
  const { c1: _c1, ws: _ws, ...rest } = row;
  return { ...rest, i: c.i, o: c.o, cr: c.cr, cw: c.cw, ...(c.c1 ? { c1: c.c1 } : {}), ...(c.ws ? { ws: c.ws } : {}) };
}

type Pending = { row: LedgerRow; seen: number; sid?: string };
const pending = new Map<string | symbol, Pending>();
/**
 * The calls written in the last hour, by message id. Every part of one response carries the same usage, and a part
 * can come minutes after the one before (a long tool input), so after its row was written. A restart of the service
 * writes the rows still waiting while their sessions go on behind the relay, so the rest of a response comes to the
 * next process: kept across restarts (`recent.json`). A later part adds only what it has more (an `x` row), never
 * the call's input and cache a second time.
 */
const written = new Map<string, { row: UsageRow; at: number; sid?: string }>();
const WRITTEN_KEEP_MS = 3_600_000;
/** Per thread that streams (a session's main thread): the response it streams now, from its message_start (or its
 *  first message after a restart) to its message_delta, which brings the final counts. */
const streaming = new Map<string, { id?: string; at: number }>();
const STREAM_WAIT_MS = 600_000;
/**
 * Per Claude Code session: Claude Code's own totals at its last result (`modelUsage`, per model) and what the rows
 * recorded since. Each result adds the difference as one `x` row: the subagents' answers without a tool call,
 * compaction and Claude Code's helper calls send no message of their own, and a call cut off by a stop has no final
 * count. Kept across restarts with `written`.
 */
type Session = { base?: Record<string, Counts>; got: Record<string, Counts>; at: number; once?: boolean };
const sessions = new Map<string, Session>();
const SESSION_KEEP_MS = 7 * 86_400_000;
let timer: NodeJS.Timeout | null = null;

/**
 * `provider`: the provider's kind (providers.ts); a Claude account ('claude' or none) is not written. `session`: 'new'
 * when the query starts a session (Claude Code's totals start at 0), 'once' for a query of its own that nothing
 * resumes (the orchestrator, small calls); else the totals of a resumed session count from its last result here.
 */
export type UsageCtx = { task?: string; person?: string; kind: UsageKind; account?: string | null; provider?: string; session?: 'new' | 'once' };

type ApiUsage = {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
  cache_creation?: { ephemeral_1h_input_tokens?: number };
  server_tool_use?: { web_search_requests?: number };
  speed?: string | null;
  service_tier?: string | null;
};
type ModelUsage = { inputTokens?: number; outputTokens?: number; cacheReadInputTokens?: number; cacheCreationInputTokens?: number; cacheCreationEphemeral1hInputTokens?: number; webSearchRequests?: number; canonicalModel?: string };
type AnyMsg = {
  type?: string;
  session_id?: string;
  parent_tool_use_id?: string | null;
  message?: { id?: string; model?: string; usage?: ApiUsage };
  event?: { type?: string; message?: { id?: string }; usage?: ApiUsage };
  modelUsage?: Record<string, ModelUsage>;
};

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v) : 0);
/** The counts a usage block reports, only the fields it has (a message_delta may carry only the output). */
function apiCounts(u: ApiUsage): Partial<Counts> {
  const c: Partial<Counts> = {};
  if (u.input_tokens != null) c.i = num(u.input_tokens);
  if (u.output_tokens != null) c.o = num(u.output_tokens);
  if (u.cache_read_input_tokens != null) c.cr = num(u.cache_read_input_tokens);
  if (u.cache_creation_input_tokens != null) c.cw = num(u.cache_creation_input_tokens);
  if (u.cache_creation?.ephemeral_1h_input_tokens != null) c.c1 = num(u.cache_creation.ephemeral_1h_input_tokens);
  if (u.server_tool_use?.web_search_requests != null) c.ws = num(u.server_tool_use.web_search_requests);
  return c;
}

/**
 * Notes the usage of one SDK message. One response comes as several assistant messages (one per content block) with
 * the same id and the usage of the response's start: its input and cache, and only the first few output tokens. Where
 * the query streams (`includePartialMessages`), the response's message_delta brings the final counts (OpenRouter
 * reports all of them only there), and its row waits for it while the response streams (10 min at most). The row with
 * the most of each count is written once the id is quiet; a later part adds only what it has more. A result brings
 * Claude Code's own totals and adds what no message showed. A subagent's message (parent_tool_use_id) counts as kind
 * "subagent".
 */
export function observeUsage(ctx: UsageCtx, m: unknown): void {
  const msg = m as AnyMsg;
  if (!msg || typeof msg !== 'object') return;
  loadRecent();
  const thread = `${msg.session_id ?? ctx.task ?? ''}\0${msg.parent_tool_use_id ?? ''}`;
  if (msg.type === 'stream_event') return streamEvent(thread, msg);
  if (msg.type === 'result') return settle(ctx, msg);
  if (msg.type !== 'assistant' || !msg.message?.usage) return;
  const model = msg.message.model ?? '';
  if (!model || model === '<synthetic>') return;
  const u = msg.message.usage;
  const row = withCounts({
    t: Date.now(),
    ...(ctx.person ? { p: ctx.person } : {}),
    ...(ctx.task ? { task: ctx.task } : {}),
    k: msg.parent_tool_use_id ? 'subagent' : ctx.kind,
    m: model,
    ...(ctx.account ? { a: ctx.account } : {}),
    ...(ctx.provider && ctx.provider !== 'claude' ? { v: ctx.provider } : {}),
    ...(u.speed === 'fast' ? { sp: 'f' as const } : {}),
    ...(u.service_tier && u.service_tier !== 'standard' ? { st: u.service_tier } : {}),
    i: 0, o: 0, cr: 0, cw: 0,
  }, countsOf(apiCounts(u)));
  const s = streaming.get(thread);
  // After a restart the thread's response is known from its next message (its message_start came to the process before).
  if (s && msg.message.id) Object.assign(s, { id: msg.message.id, at: Date.now() });
  const key = msg.message.id ?? s?.id ?? `${ctx.task ?? ''}:${row.t}:${Math.random()}`;
  recordUsageRow(key, row, msg.session_id, ctx.session === 'once');
}

function streamEvent(thread: string, msg: AnyMsg): void {
  const e = msg.event;
  const now = Date.now();
  let s = streaming.get(thread);
  if (!s) streaming.set(thread, (s = { at: now }));
  if (e?.type === 'message_start') Object.assign(s, { id: e.message?.id, at: now });
  if (e?.type !== 'message_delta') return;
  const id = s.id;
  Object.assign(s, { id: undefined, at: now });
  const old = id ? (pending.get(id)?.row ?? written.get(id)?.row) : undefined;
  if (!id || !old || !('m' in old) || !e.usage) return;
  const d = apiCounts(e.usage);
  const c = countsOf(old);
  recordUsageRow(id, withCounts(old, each((k) => Math.max(c[k], d[k] ?? 0))), msg.session_id);
}

function recordUsageRow(key: string, row: UsageRow, sid?: string, once?: boolean): void {
  const old = pending.get(key);
  if (old && 'm' in old.row) {
    const a = countsOf(old.row);
    const b = countsOf(row);
    const max = each((k) => Math.max(a[k], b[k]));
    gotRow(sid ?? old.sid, row.m, each((k) => max[k] - a[k]), once);
    old.row = withCounts({ ...row, t: old.row.t }, max);
    old.seen = Date.now();
    return;
  }
  const done = written.get(key);
  if (done) {
    const a = countsOf(done.row);
    const b = countsOf(row);
    const more = each((k) => Math.max(0, b[k] - a[k]));
    if (!any(more)) return;
    done.row = withCounts(done.row, each((k) => a[k] + more[k]));
    gotRow(sid ?? done.sid, row.m, more, once);
    // Only what this part has more, on the call's day, priced at the call's prompt size; not a call of its own.
    const { id: _id, ...call } = done.row;
    queueRow(Symbol(), withCounts({ ...call, x: 1, pt: a.i + a.cr + a.cw + more.i + more.cr + more.cw }, more));
    return;
  }
  gotRow(sid, row.m, countsOf(row), once);
  queueRow(key, row, sid);
}

/** Adds a row's counts to what its session recorded since its last result. */
function gotRow(sid: string | undefined, model: string, c: Counts, once?: boolean): void {
  if (!sid || !any(c)) return;
  const s = sessions.get(sid) ?? { got: {}, at: 0, ...(once ? { once } : {}) };
  const g = countsOf(s.got[model] ?? {});
  s.got[model] = each((k) => g[k] + c[k]);
  s.at = Date.now();
  sessions.set(sid, s);
}

const norm = (m: string) => m.toLowerCase().replace(/\[[^\]]*\]$/, '');

/**
 * A result: Claude Code's running totals of the session per model (`modelUsage`, also the subagents' calls). What
 * they grew by since the session's last result here, less what the rows recorded since, is written as one `x` row per
 * model (kind "subagent" in a turn: mostly their answers, which send no message; else the query's own kind). The
 * first result of a resumed session that was not seen here only sets the base (its totals hold earlier turns).
 */
function settle(ctx: UsageCtx, msg: AnyMsg): void {
  const sid = msg.session_id;
  const mu = msg.modelUsage;
  if (!sid || !mu || typeof mu !== 'object') return;
  const s = sessions.get(sid) ?? { got: {}, at: 0 };
  const cur: Record<string, Counts> = {};
  for (const [k, v] of Object.entries(mu)) {
    if (!v || typeof v !== 'object') continue;
    cur[k] = { i: num(v.inputTokens), o: num(v.outputTokens), cr: num(v.cacheReadInputTokens), cw: num(v.cacheCreationInputTokens), c1: num(v.cacheCreationEphemeral1hInputTokens), ws: num(v.webSearchRequests) };
  }
  const base = s.base ?? (ctx.session ? {} : undefined);
  if (base) {
    // The totals name a model as it was asked for (an alias, `[1m]`), the rows as the API answered.
    const seen = Object.keys(s.got);
    const pairs: [string, string][] = [];
    const lone: string[] = [];
    for (const k of Object.keys(cur)) {
      const want = new Set([norm(k), norm(mu[k].canonicalModel ?? k)]);
      const m = seen.find((x) => want.has(norm(x)) && !pairs.some(([y]) => y === x));
      if (m) pairs.push([m, k]);
      else lone.push(k);
    }
    const left = seen.filter((x) => !pairs.some(([y]) => y === x));
    if (lone.length === 1 && left.length === 1) pairs.push([left[0], lone[0]]);
    // A model of the totals the rows never showed: unless rows of another name are left over (which could be it).
    else if (!left.length) for (const k of lone) pairs.push([mu[k].canonicalModel || norm(k), k]);
    const kind: UsageKind = ctx.kind === 'task' || ctx.kind === 'workflow' ? 'subagent' : ctx.kind;
    for (const [m, k] of pairs) {
      const b = countsOf(base[k] ?? {});
      const g = countsOf(s.got[m] ?? {});
      const rest = each((f) => Math.max(0, cur[k][f] - b[f] - g[f]));
      if (!any(rest)) continue;
      queueRow(Symbol(), withCounts({
        t: Date.now(),
        ...(ctx.person ? { p: ctx.person } : {}),
        ...(ctx.task ? { task: ctx.task } : {}),
        k: kind,
        m,
        ...(ctx.account ? { a: ctx.account } : {}),
        ...(ctx.provider && ctx.provider !== 'claude' ? { v: ctx.provider } : {}),
        i: 0, o: 0, cr: 0, cw: 0,
        x: 1,
      }, rest));
    }
  }
  if (ctx.session === 'once') sessions.delete(sid);
  else sessions.set(sid, { base: cur, got: {}, at: Date.now() });
}

const recentFile = () => path.join(usageDir(), 'recent.json');
let recentLoaded = false;
function loadRecent(): void {
  if (recentLoaded) return;
  recentLoaded = true;
  try {
    const j = JSON.parse(fs.readFileSync(recentFile(), 'utf8')) as { written?: [string, { row: UsageRow; at: number; sid?: string }][]; sessions?: [string, Session][] };
    const now = Date.now();
    for (const [k, w] of j.written ?? []) if (now - w.at < WRITTEN_KEEP_MS && !written.has(k)) written.set(k, w);
    for (const [k, s] of j.sessions ?? []) if (now - s.at < SESSION_KEEP_MS && !sessions.has(k)) sessions.set(k, s);
  } catch {
    /* none yet */
  }
}
function saveRecent(): void {
  if (!recentLoaded && !written.size && !sessions.size) return;
  try {
    fs.mkdirSync(usageDir(), { recursive: true });
    const tmp = `${recentFile()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ written: [...written], sessions: [...sessions] }));
    fs.renameSync(tmp, recentFile());
  } catch (e) {
    console.warn(`taskdesk: usage ledger: ${(e as Error).message}`);
  }
}


export function observeAntigravityTurn(person: string | undefined, tokens: unknown, task?: string, model?: string): void {
  if (typeof tokens !== 'number' || !Number.isSafeInteger(tokens) || tokens <= 0) return;
  queueRow(Symbol(), { t: Date.now(), ...(person ? { p: person } : {}), ...(task ? { task } : {}), antigravityTokens: tokens, ...(model ? { am: model } : {}) });
}

/** Antigravity's default model: what a turn recorded without its model most likely ran on. */
const AGY_DEFAULT_MODEL = 'gemini-4-neon';

/**
 * The model of an Antigravity model id in the price list: without its effort (`gemini-4-neon-high` → `gemini-4-neon`,
 * `claude-opus-5-5-low` → `claude-opus-5-5`); the orchestrators by the model they run on.
 */
export function agyListModel(id: string | undefined): string {
  const m = (id ?? '').trim().toLowerCase().replace(/-(low|medium|high|xhigh|max)$/, '');
  const orch = /^gemini-pro-orchestrator(?:-(\w+))?$/.exec(m);
  if (orch) return `gemini-4-${orch[1] ?? 'carbon'}`;
  return m || AGY_DEFAULT_MODEL;
}

/**
 * ACP gives one total across multiple calls. Use a fixed estimate so changing the date range or
 * the viewer doesn't reprice a turn. Approximate a cached agent workload (97% cache reads,
 * 2.6% fresh input including cache writes, 0.4% output). Never apply a single-call long-context
 * surcharge to the sum of many calls. Older rows lack a model, so use the Gemini session default.
 */
function agyCostOf(turn: AntigravityTurn): number {
  const model = agyListModel(turn.am);
  const price = priceIn(priceList(), model.startsWith('gemini-') ? `google/${model}` : model);
  if (!price) return 0;
  return turn.antigravityTokens * (0.97 * price.cr + 0.026 * price.i + 0.004 * price.o) / 1e6;
}

function queueRow(key: string | symbol, row: LedgerRow, sid?: string): void {
  pending.set(key, { row, seen: Date.now(), ...(sid ? { sid } : {}) });
  timer ??= setInterval(() => flushUsage(false), 10_000);
  timer.unref?.();
}


export function recordCodexUsage(ctx: UsageCtx, threadId: string, turnId: string, rows: CodexUsageRow[], opts: { metered?: boolean; replay?: boolean }): void {
  // An orderly restart can replay a turn after its rows reached disk.
  const saved = new Set<string>();
  if (opts.replay) {
    for (const day of new Set(rows.map(r => dayOf(r.at ?? Date.now())))) {
      const start = Date.parse(day);
      for (const r of storedRows(start, start + 86_400_000 - 1)) if (r.task === ctx.task && r.id) saved.add(r.id);
    }
  }
  for (const r of rows) {
    const id = `codex:${threadId}:${turnId}:${r.id}`;
    if (!saved.has(id)) recordUsageRow(id, {
      id, t: r.at ?? Date.now(), p: ctx.person, task: ctx.task, k: ctx.kind, v: 'codex',
      m: r.model, i: r.input, cr: r.cached, cw: r.written, o: r.output, ...(opts.metered && { metered: true }),
    });
  }
}

/** Writes the rows whose id was quiet for 20 s (all of them with `all`, e.g. when the service stops). */
export function flushUsage(all = true): void {
  const now = Date.now();
  const out = new Map<string, string[]>();
  for (const [thread, s] of streaming) if (now - s.at > STREAM_WAIT_MS) streaming.delete(thread);
  // A response that still streams waits for its final count (a long tool input streams for minutes), 10 min at most.
  const open = new Set([...streaming.values()].map((s) => s.id));
  for (const [k, p] of pending) {
    if (!all && (now - p.seen < 20_000 || (typeof k === 'string' && open.has(k) && now - p.seen < STREAM_WAIT_MS))) continue;
    pending.delete(k);
    if (typeof k === 'string' && k && 'm' in p.row) written.set(k, { row: p.row, at: now, ...(p.sid ? { sid: p.sid } : {}) });
    const day = dayOf(p.row.t);
    out.set(day, [...(out.get(day) ?? []), JSON.stringify(p.row)]);
  }
  for (const [k, w] of written) if (now - w.at > WRITTEN_KEEP_MS) written.delete(k);
  // A query of its own that never ended (stopped) brings no result: its session is gone after the hour too.
  for (const [k, s] of sessions) if (now - s.at > (s.once ? WRITTEN_KEEP_MS : SESSION_KEEP_MS)) sessions.delete(k);
  if (out.size) {
    try {
      fs.mkdirSync(usageDir(), { recursive: true });
      for (const [day, lines] of out) fs.appendFileSync(path.join(usageDir(), `${day}.jsonl`), lines.join('\n') + '\n');
    } catch (e) {
      console.warn(`taskdesk: usage ledger: ${(e as Error).message}`);
    }
  }
  if (all) saveRecent();
}
// Rows still in the 20 s wait go to disk when the process ends: a stop right after a response (the Mac's SIGTERM
// handler in awake.ts exits at once) must not drop calls the Usage page already counted (#2734). What was written
// in the last hour goes along (`recent.json`), so the rest of a response that goes on behind the relay adds no row.
process.on('exit', () => flushUsage());

// ---- reading ----

const fileCache = new Map<string, { mtime: number; size: number; rows: LedgerRow[] }>();

function parseRows(text: string): LedgerRow[] {
  const rows: LedgerRow[] = [];
  for (const line of text.split('\n')) {
    if (!line) continue;
    try {
      const r = JSON.parse(line) as LedgerRow;
      if (typeof r?.t !== 'number') continue;
      if ('m' in r ? typeof r.m === 'string' : Number.isSafeInteger(r.antigravityTokens) && r.antigravityTokens > 0) rows.push(r);
    } catch {
      /* a torn last line */
    }
  }
  return rows;
}

/** The rows from `from` (ms) to now. */
export function loadRows(from: number, to = Date.now()): UsageRow[] {
  return loadLedgerRows(from, to).filter((r) => 'm' in r);
}

export function loadLedgerRows(from: number, to = Date.now()): LedgerRow[] {
  flushUsage(false);
  const rows = storedLedgerRows(from, to);
  // A read can land between two output counts for the same message.
  for (const { row } of pending.values()) if (row.t >= from && row.t <= to) rows.push(row);
  return rows;
}

function storedRows(from: number, to: number): UsageRow[] {
  return storedLedgerRows(from, to).filter((r) => 'm' in r);
}

function* ledgerFiles(from: number, to: number) {
  for (let d = Date.parse(dayOf(from)); d <= to; d += 86_400_000) yield path.join(usageDir(), `${dayOf(d)}.jsonl`);
}

function ledgerDay(file: string): LedgerRow[] {
  let st: fs.Stats;
  try {
    st = fs.statSync(file);
  } catch {
    return [];
  }
  let c = fileCache.get(file);
  if (!c || c.mtime !== st.mtimeMs || c.size !== st.size) {
    c = { mtime: st.mtimeMs, size: st.size, rows: parseRows(fs.readFileSync(file, 'utf8')) };
    fileCache.set(file, c);
  }
  return c.rows;
}

/** Let other requests through between days on a cold Bots read. The final load still checks
 *  each file for changes and includes usage recorded while we yielded. */
export async function warmLedger(from: number, to: number) {
  for (const file of ledgerFiles(from, to)) {
    if (fileCache.has(file)) continue;
    await setImmediate();
    ledgerDay(file);
  }
}

function storedLedgerRows(from: number, to: number): LedgerRow[] {
  const rows: LedgerRow[] = [];
  for (const file of ledgerFiles(from, to)) {
    for (const r of ledgerDay(file)) if (r.t >= from && r.t <= to) rows.push(r);
  }
  return rows;
}

// ---- categories ----

type CatEntry = { c: Category; title?: string; at: number };
let cats: Record<string, CatEntry> | null = null;
let catMtime = 0;
const catFile = () => path.join(usageDir(), 'categories.json');

/** The cached categories; read again when the file changed on disk (the import script seeds it). */
export function categories(): Record<string, CatEntry> {
  let m = 0;
  try {
    m = fs.statSync(catFile()).mtimeMs;
  } catch {
    /* no file yet */
  }
  if (cats && m === catMtime) return cats;
  try {
    cats = JSON.parse(fs.readFileSync(catFile(), 'utf8')) as Record<string, CatEntry>;
  } catch {
    cats = cats ?? {};
  }
  catMtime = m;
  return cats;
}

export function saveCategories(add: Record<string, CatEntry>): void {
  cats = { ...categories(), ...add };
  fs.mkdirSync(usageDir(), { recursive: true });
  const tmp = `${catFile()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(cats));
  fs.renameSync(tmp, catFile());
  catMtime = fs.statSync(catFile()).mtimeMs;
}

export const CLASSIFIER_MODEL = process.env.TASKDESK_USAGE_CLASSIFIER || 'typesafe/jev-router';

export const classifyPrompt = (items: { id: string; title: string; folder: string; first: string }[]) =>
  `Sort each work item of an AI agent into one category.
Categories:
- coding: building or fixing software, pull requests, UI, tests, app releases
- ops: servers, deploys, infrastructure, security, accounts and tool setup, DNS, CI
- research: research, analysis, comparisons, planning, strategy, writing docs or texts
- assistant: personal assistant work: travel, shopping, calendar, email drafts, personal admin, a WhatsApp chat
- watch: recurring watches and monitoring: inbox, mail, Slack, PR or review watch, scheduled checks
- other: none of these
Answer only with JSON: {"<id>": "<category>", ...}

Items:
${items.map((x) => JSON.stringify(x)).join('\n')}`;

/** Reads the model's JSON answer: only known ids and categories count. */
export function parseCategories(text: string, ids: string[]): Record<string, Category> {
  const o = firstJsonObject(text, (j) => ids.some((id) => id in j));
  if (!o) return {};
  const out: Record<string, Category> = {};
  for (const id of ids) {
    const c = String(o[id] ?? '').toLowerCase().trim() as Category;
    if (CATEGORIES.includes(c)) out[id] = c;
  }
  return out;
}

/** What the classifier sees of a task: title, folder and the first message (short). */
function itemOf(taskId: string): { id: string; title: string; folder: string; first: string } | null {
  const t = getTask(taskId);
  if (!t) return null;
  const first = getEvents(taskId).find((e) => e.kind === 'user');
  const text = first && 'text' in first ? String(first.text) : '';
  return { id: taskId, title: t.title, folder: t.cwd.replace(/^\/(?:home|Users)\/[^/]+\//, '~/'), first: text.replace(/\s+/g, ' ').slice(0, 400) };
}

let classifying: Promise<void> | null = null;
/** Tasks the model left out of its answer: after 3 misses they count as "other". */
const misses = new Map<string, number>();

/** One request for a batch: the categories the model gave (the router model sometimes answers empty: try twice). */
async function classifyBatch(items: { id: string; title: string; folder: string; first: string }[], key: string, fetchImpl: typeof fetch): Promise<Record<string, Category>> {
  let got: Record<string, Category> = {};
  for (let attempt = 0; attempt < 2 && Object.keys(got).length < items.length; attempt++) {
    const res = await fetchImpl('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json', 'x-title': 'Dreamshift' },
      body: JSON.stringify({ model: CLASSIFIER_MODEL, reasoning: { effort: 'low' }, max_tokens: 4000, messages: [{ role: 'user', content: classifyPrompt(items) }] }),
      signal: AbortSignal.timeout(90_000),
    });
    if (!res.ok) throw new Error(`OpenRouter ${res.status}`);
    const body = (await res.json()) as { choices?: { message?: { content?: string | null } }[] };
    got = { ...parseCategories(body.choices?.[0]?.message?.content ?? '', items.map((x) => x.id)), ...got };
  }
  return got;
}

/** Sorts the tasks without a category (at most 100 per call, 20 per request), in the background. A task the model
 *  leaves out stays unsorted and is asked again next time; after 3 misses it counts as "other". */
export function classifyMissing(taskIds: string[], key: string | null, fetchImpl: typeof fetch = fetch): Promise<void> {
  if (classifying || !key) return classifying ?? Promise.resolve();
  const have = categories();
  const todo = taskIds.filter((id) => !have[id] && getTask(id)).slice(0, 100);
  if (!todo.length) return Promise.resolve();
  classifying = (async () => {
    for (let i = 0; i < todo.length; i += 20) {
      const items = todo.slice(i, i + 20).flatMap((id) => itemOf(id) ?? []);
      try {
        const got = await classifyBatch(items, key, fetchImpl);
        const add: Record<string, CatEntry> = {};
        for (const it of items) {
          const n = got[it.id] ? 0 : (misses.get(it.id) ?? 0) + 1;
          misses.set(it.id, n);
          if (got[it.id] || n >= 3) add[it.id] = { c: got[it.id] ?? 'other', title: it.title, at: Date.now() };
        }
        if (Object.keys(add).length) saveCategories(add);
      } catch (e) {
        console.warn(`taskdesk: usage categories: ${(e as Error).message}`);
        break;
      }
    }
  })().finally(() => {
    classifying = null;
  });
  return classifying;
}

export const isClassifying = () => !!classifying;

// ---- summary ----

/** PR #474 and #473 (cheaper sessions, model router) went live here: the before/after line compares around it. */
export const CHANGE_AT = Date.parse('2026-12-03T17:15:00Z');

type Agg = { cost: number; calls: number; i: number; o: number; cr: number; cw: number };
const blank = (): Agg => ({ cost: 0, calls: 0, i: 0, o: 0, cr: 0, cw: 0 });
function add(a: Agg, r: UsageRow, c: number) {
  a.cost += c;
  if (!r.x) a.calls += 1;
  a.i += r.i;
  a.o += r.o;
  a.cr += r.cr;
  a.cw += r.cw;
}

export type Share = { id: string; label: string; cost: number; share: number; calls: number };
export type TopItem = {
  id: string;
  title: string;
  person?: string;
  category: Category | 'unsorted';
  cost: number;
  calls: number;
  kinds: Partial<Record<UsageKind, number>>;
  model: string;
  avgContext: number;
  cacheHit: number;
  why: string;
};
export type UsageSummary = {
  from: number;
  to: number;
  days: number;
  /** `paid`: what the calls really cost (paid per use, `paidOf`); `cost` is the list price of all of them. */
  total: { cost: number; paid: number; calls: number; tokens: number };
  /** What was paid per use, per model ($ in `cost`; `share` of the paid total). */
  paid: Share[];
  /** The price list in use: when it was fetched (0: the built-in Claude prices) and where from. */
  prices: { fetched: number; source: string };
  people: Share[];
  kinds: Share[];
  categories: Share[];
  models: Share[];
  daily: { day: string; cost: number; paid: number; byPerson: Record<string, number> }[];
  top: TopItem[];
  stats: {
    cacheHit: number;
    over400k: number;
    over400kCalls: number;
    opusShare: number;
    avgContext: number;
    contexts: { label: string; calls: number; cost: number; perCall: number }[];
    /** The list price split by what the calls paid for ($; the four add up to the total cost). */
    parts: { input: number; output: number; cacheRead: number; cacheWrite: number };
    /** Share of the cost that fell between 00:00 and 07:00 local. */
    night: number;
  };
  change: { at: number; beforePerDay: number; afterPerDay: number; afterHours: number } | null;
  unsorted: number;
  classifying: boolean;
};

const CTX = [
  [50e3, '<50k'],
  [100e3, '50–100k'],
  [200e3, '100–200k'],
  [400e3, '200–400k'],
  [700e3, '400–700k'],
  [Infinity, '700k+'],
] as const;
const ctxOf = (r: UsageRow) => r.i + r.cr + r.cw;

function shares(m: Map<string, Agg>, total: number, label: (id: string) => string): Share[] {
  return [...m.entries()]
    .map(([id, a]) => ({ id, label: label(id), cost: a.cost, share: total ? a.cost / total : 0, calls: a.calls }))
    .sort((a, b) => b.cost - a.cost);
}

/** Why an item was expensive, in a few words: its cost drivers (the numbers themselves show next to it). */
export function whyExpensive(a: Agg & { opus: number; kinds?: Partial<Record<UsageKind, number>> }): string {
  const inTok = a.i + a.cr + a.cw;
  const avg = a.calls ? inTok / a.calls : 0;
  const share = (k: UsageKind) => (a.cost ? (a.kinds?.[k] ?? 0) / a.cost : 0);
  const parts: string[] = [];
  if (avg >= 300e3) parts.push('big context');
  if (a.calls >= 500) parts.push('many calls');
  if (share('workflow') > 0.5) parts.push('mostly scheduled runs');
  if (share('subagent') > 0.4) parts.push('many subagents');
  if (a.cost && (a.cw * 5e-6) / a.cost > 0.3) parts.push('many cache writes');
  if (a.cost && a.opus / a.cost > 0.9) parts.push('Opus/Fable');
  return parts.length ? parts.join(', ') : 'long work';
}

/**
 * The summary of `rows` (already the rows the person may see). `names`: person id → name; `title`: the title of a
 * task or outside session id.
 */
export function summarize(rows: UsageRow[], o: { from: number; to: number; names?: (id: string) => string; title?: (id: string) => string | undefined; category?: (id: string) => Category | undefined; now?: number; zoneOf?: (person: string) => string | null | undefined }): UsageSummary {
  const total = blank();
  const people = new Map<string, Agg>();
  const kinds = new Map<string, Agg>();
  const cats = new Map<string, Agg>();
  const models = new Map<string, Agg>();
  const ctx = new Map<string, Agg>();
  const daily = new Map<string, { cost: number; paid: number; byPerson: Record<string, number> }>();
  const paidModels = new Map<string, Agg>();
  let paid = 0;
  const items = new Map<string, Agg & { opus: number; maxCtx: number; person?: string; kinds: Partial<Record<UsageKind, number>>; models: Map<string, number> }>();
  const catOf = (id: string): Category | 'unsorted' => o.category?.(id) ?? (id.startsWith('k:') ? 'other' : 'unsorted');
  let opus = 0;
  let unsorted = 0;
  let before = 0;
  let after = 0;
  const parts = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  let night = 0;
  for (const r of rows) {
    const cp = costPartsOf(r);
    const c = cp.input + cp.output + cp.cacheRead + cp.cacheWrite;
    const pc = paidPerUse(r) ? c : 0;
    paid += pc;
    parts.input += cp.input;
    parts.output += cp.output;
    parts.cacheRead += cp.cacheRead;
    parts.cacheWrite += cp.cacheWrite;
    if (isNight(r.t, o.zoneOf?.(r.p ?? 'unknown'))) night += c;
    add(total, r, c);
    const get = (m: Map<string, Agg>, k: string) => m.get(k) ?? (m.set(k, blank()), m.get(k)!);
    add(get(people, r.p ?? 'unknown'), r, c);
    add(get(kinds, r.k), r, c);
    const fam = family(r.m);
    add(get(models, fam), r, c);
    if (fam === 'Opus' || fam === 'Fable') opus += c;
    const id = r.task ?? (r.s ? `s:${r.s}` : `k:${r.k}`);
    const cat = catOf(id);
    if (cat === 'unsorted') unsorted += c;
    add(get(cats, cat), r, c);
    if (r.k !== 'orchestrator' && r.k !== 'taskdesk' && !r.x) add(get(ctx, CTX.find(([lim]) => ctxOf(r) < lim)![1]), r, c);
    const d = dayOf(r.t);
    const dd = daily.get(d) ?? (daily.set(d, { cost: 0, paid: 0, byPerson: {} }), daily.get(d)!);
    dd.cost += c;
    dd.paid += pc;
    if (pc) add(get(paidModels, r.m), r, pc);
    dd.byPerson[r.p ?? 'unknown'] = (dd.byPerson[r.p ?? 'unknown'] ?? 0) + c;
    const it = items.get(id) ?? (items.set(id, { ...blank(), opus: 0, maxCtx: 0, person: r.p, kinds: {}, models: new Map() }), items.get(id)!);
    add(it, r, c);
    if (fam === 'Opus' || fam === 'Fable') it.opus += c;
    if (!r.x) it.maxCtx = Math.max(it.maxCtx, ctxOf(r));
    it.kinds[r.k] = (it.kinds[r.k] ?? 0) + c;
    it.models.set(r.m, (it.models.get(r.m) ?? 0) + c);
    if (r.t < CHANGE_AT) before += c;
    else after += c;
  }
  const inTok = total.i + total.cr + total.cw;
  const ctxRows = [...ctx.values()].reduce((s, a) => s + a.cost, 0);
  const over = ['400–700k', '700k+'].reduce((s, k) => s + (ctx.get(k)?.cost ?? 0), 0);
  const overCalls = ['400–700k', '700k+'].reduce((s, k) => s + (ctx.get(k)?.calls ?? 0), 0);
  const ctxCalls = [...ctx.values()].reduce((s, a) => s + a.calls, 0);
  const ctxIn = [...ctx.values()].reduce((s, a) => s + a.i + a.cr + a.cw, 0);
  const now = o.now ?? Date.now();
  const beforeDays = Math.max(0, (Math.min(CHANGE_AT, o.to) - o.from) / 86_400_000);
  const afterHours = Math.max(0, (Math.min(now, o.to) - Math.max(CHANGE_AT, o.from)) / 3_600_000);
  const names = o.names ?? ((id: string) => id);
  return {
    from: o.from,
    to: o.to,
    days: Math.round((o.to - o.from) / 86_400_000),
    total: { cost: total.cost, paid, calls: total.calls, tokens: inTok + total.o },
    paid: shares(paidModels, paid, (k) => k),
    prices: { fetched: priceList()?.fetched ?? 0, source: priceList()?.source ?? '' },
    people: shares(people, total.cost, names),
    kinds: shares(kinds, total.cost, (k) => KIND_LABEL[k as UsageKind] ?? k),
    categories: shares(cats, total.cost, (k) => CATEGORY_LABEL[k as Category] ?? k),
    models: shares(models, total.cost, (k) => k),
    daily: [...daily.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([day, v]) => ({ day, ...v })),
    top: [...items.entries()]
      .sort(([, a], [, b]) => b.cost - a.cost)
      .slice(0, 12)
      .map(([id, a]) => ({
        id,
        title: o.title?.(id) ?? (id.startsWith('k:') ? `Without a chat (${KIND_LABEL[id.slice(2) as UsageKind] ?? id.slice(2)})` : id),
        person: a.person,
        category: catOf(id),
        cost: a.cost,
        calls: a.calls,
        kinds: a.kinds,
        model: [...a.models.entries()].sort(([, x], [, y]) => y - x)[0]?.[0] ?? '',
        avgContext: a.calls ? (a.i + a.cr + a.cw) / a.calls : 0,
        cacheHit: a.i + a.cr + a.cw ? a.cr / (a.i + a.cr + a.cw) : 0,
        why: whyExpensive(a),
      })),
    stats: {
      cacheHit: inTok ? total.cr / inTok : 0,
      over400k: ctxRows ? over / ctxRows : 0,
      over400kCalls: ctxCalls ? overCalls / ctxCalls : 0,
      opusShare: total.cost ? opus / total.cost : 0,
      avgContext: ctxCalls ? ctxIn / ctxCalls : 0,
      contexts: CTX.map(([, label]) => {
        const a = ctx.get(label) ?? blank();
        return { label, calls: a.calls, cost: a.cost, perCall: a.calls ? a.cost / a.calls : 0 };
      }),
      parts,
      night: total.cost ? night / total.cost : 0,
    },
    change: CHANGE_AT > o.from && CHANGE_AT < now ? { at: CHANGE_AT, beforePerDay: beforeDays ? before / beforeDays : 0, afterPerDay: afterHours ? (after / afterHours) * 24 : 0, afterHours } : null,
    unsorted,
    classifying: isClassifying(),
  };
}

/** Titles of tasks and of the outside sessions the import named. */
export function titleOf(id: string): string | undefined {
  if (!id.startsWith('s:') && !id.startsWith('k:')) {
    const t = getTask(id);
    if (t) return t.title;
  }
  return categories()[id]?.title ?? (id.startsWith('s:') ? 'Claude Code session outside Dreamshift' : undefined);
}

export const categoryOf = (id: string): Category | undefined => categories()[id]?.c;

/** The category the summary shows for an id. Ids no classifier will ever sort count as "other": rows of a deleted
 *  task, and sessions outside Dreamshift. An existing task without a category stays "unsorted" (the classifier's job). */
export const categoryFor = (id: string): Category | undefined =>
  categoryOf(id) ?? (id.startsWith('k:') || id.startsWith('s:') || !getTask(id) ? 'other' : undefined);

/** Ids of tasks in `rows` without a category yet, most expensive first. */
export function unsortedTasks(rows: UsageRow[]): string[] {
  const cost = new Map<string, number>();
  const have = categories();
  for (const r of rows) if (r.task && !have[r.task]) cost.set(r.task, (cost.get(r.task) ?? 0) + costOf(r));
  return [...cost.entries()].sort(([, a], [, b]) => b - a).map(([id]) => id);
}

export const allTaskIds = () => listTasks().map((t) => t.id);

// ---- what you pay, split (Settings › AI cost) ----

/** The provider kind (providers.ts `Kind`) a row ran on. Rows from before the provider was recorded (`v`): an
 *  OpenRouter id (`vendor/model`) ran on OpenRouter, anything else on a Claude account. */
export const providerOfRow = (r: Pick<UsageRow, 'm' | 'v'>): string => r.v || (r.m.includes('/') ? 'openrouter' : 'claude');

/** The subscription vendors (fees.ts) and the provider kind whose plan they pay for. */
export const VENDOR_KIND: Record<string, string> = { claude: 'claude', openai: 'codex', google: 'antigravity' };
/** Models on this computer or server: free. */
export const LOCAL_KINDS: ReadonlySet<string> = new Set(['ollama', 'lmstudio']);

/** How a provider was paid in the period: a plan (`subscription`), per call (`perUse`), both (`mixed`) or not at all
 *  (`local`). */
export type PaidAs = 'subscription' | 'perUse' | 'mixed' | 'local';
/** `cost` = `subscriptions` + `perUse` (what you pay); `value`: the list price of its calls (what they would cost at
 *  API prices); `share`: of what you pay in total. */
export type ProviderCost = { kind: string; label: string; paidAs: PaidAs; cost: number; perUse: number; subscriptions: number; share: number; calls: number; value: number };
export type PaidShare = { id: string; label: string; cost: number; share: number };
/** The tokens of a row: everything the model read (new, cache read, cache write) and wrote. */
const tokensOf = (r: Pick<UsageRow, 'i' | 'o' | 'cr' | 'cw'>) => (r.i ?? 0) + (r.o ?? 0) + (r.cr ?? 0) + (r.cw ?? 0);
export type CostSplit = UsageBreakdown & {
  /** One row per provider used or paid for in the period, most expensive first (local ones last). */
  providers: ProviderCost[];
  actual: UsageBreakdown;
};

type UsageBreakdown = {
  /** Every day of the period: the work done that day per provider kind, in one measure: calls on a plan at their API
   *  price (what they would cost per token), calls paid per use as charged; local models count nothing. A plan's fee
   *  is the same every day, so it would say nothing about the day: the API price shows how much was done. */
  perDay: { day: string; cost: number; byProvider: Record<string, number>; /** the same work per person */ byPerson: Record<string, number>; /** the tokens per person that day (local models and Antigravity turns too) */ tokensByPerson: Record<string, number> }[];
  /** The same measure per person and per task (the 30 biggest), so the parts agree with Per day; `share` of `work`.
   *  A person's `tokens`: all their tokens in the period (local models and Antigravity turns too). */
  perPerson: (PaidShare & { tokens: number })[];
  perTask: (PaidShare & { person?: string })[];
  /** The total of that measure in the period (plans at API prices + pay per use). */
  work: number;
};

type FeeLike = { id?: string; ids?: string[]; vendor?: string; owner?: string; inPeriod: number };

type CostSplitOptions = {
  from: number;
  to: number;
  antigravity?: AntigravityTurn[];
  label?: (kind: string) => string;
  names?: (id: string) => string;
  title?: (id: string) => string | undefined;
};

type UsageLocation = { t: number; p?: string; task?: string; s?: string; k?: UsageKind };

/** Each person's tokens, per day and in the period: the same in both breakdowns (tokens are not dollars). */
type TokenTally = { perDay: Map<string, Record<string, number>>; perPerson: Map<string, number> };
// Reuse the report's UTC dates across calls, token counts and fee allocations.
function reportDays(days: string[]) {
  const first = Date.parse(days[0]);
  return (at: number) => days[Math.floor((at - first) / 86_400_000)];
}

function tokenTally(days: string[]) {
  const date = reportDays(days);
  const t: TokenTally = { perDay: new Map(days.map((day) => [day, {} as Record<string, number>])), perPerson: new Map() };
  return {
    t,
    add(at: number, who: string, n: number) {
      if (!n) return;
      const day = t.perDay.get(date(at));
      if (!day) return;
      day[who] = (day[who] ?? 0) + n;
      t.perPerson.set(who, (t.perPerson.get(who) ?? 0) + n);
    },
  };
}

/** Collect the same dollars in each breakdown. The task table shows the top 30 plus any unassigned subscription cost. */
function breakdown(days: string[], o: CostSplitOptions, tokens: TokenTally) {
  const date = reportDays(days);
  const daily = new Map(days.map((day) => [day, {} as Record<string, number>]));
  const dailyPeople = new Map(days.map((day) => [day, {} as Record<string, number>]));
  const people = new Map<string, number>();
  const tasks = new Map<string, { cost: number; person?: string }>();
  let work = 0;
  const unassigned = 'k:unassigned-plan';
  return {
    add(row: UsageLocation, provider: string, cost: number, unassignedFee = false) {
      if (!cost) return;
      const key = date(row.t);
      const day = daily.get(key);
      if (!day) return;
      day[provider] = (day[provider] ?? 0) + cost;
      work += cost;
      const who = row.p ?? 'unknown';
      const dayPeople = dailyPeople.get(key)!;
      dayPeople[who] = (dayPeople[who] ?? 0) + cost;
      people.set(who, (people.get(who) ?? 0) + cost);
      const id = unassignedFee ? unassigned : row.task ?? (row.s ? `s:${row.s}` : `k:${row.k ?? 'task'}`);
      const task = tasks.get(id) ?? { cost: 0, person: unassignedFee ? undefined : row.p };
      task.cost += cost;
      tasks.set(id, task);
    },
    finish(): UsageBreakdown {
      const share = (cost: number) => work ? cost / work : 0;
      const taskRows = [...tasks.entries()].filter(([id]) => id !== unassigned).sort(([, a], [, b]) => b.cost - a.cost).slice(0, 30);
      const fee = tasks.get(unassigned);
      if (fee) taskRows.push([unassigned, fee]);
      return {
        perDay: days.map((day) => {
          const byProvider = daily.get(day)!;
          return { day, cost: Object.values(byProvider).reduce((a, b) => a + b, 0), byProvider, byPerson: dailyPeople.get(day)!, tokensByPerson: tokens.perDay.get(day)! };
        }),
        // Everyone with cost or tokens in the period.
        perPerson: [...new Set([...people.keys(), ...tokens.perPerson.keys()])]
          .map((id) => ({ id, label: o.names?.(id) ?? id, cost: people.get(id) ?? 0, share: share(people.get(id) ?? 0), tokens: tokens.perPerson.get(id) ?? 0 }))
          .sort((a, b) => b.cost - a.cost || b.tokens - a.tokens),
        perTask: taskRows.map(([id, t]) => ({
          id,
          label: id === unassigned ? 'Unassigned subscriptions' : o.title?.(id) ?? (id.startsWith('k:') ? `Without a chat (${KIND_LABEL[id.slice(2) as UsageKind] ?? id.slice(2)})` : id),
          ...(t.person ? { person: t.person } : {}),
          cost: t.cost,
          share: share(t.cost),
        })),
        work,
      };
    },
  };
}

/** Split API list prices and what was paid across the same report dimensions. */
export function costSplit(rows: UsageRow[], fees: FeeLike[], o: CostSplitOptions): CostSplit {
  const label = o.label ?? ((k: string) => k);
  const subs = new Map<string, number>();
  for (const f of fees) {
    const k = VENDOR_KIND[f.vendor ?? 'claude'] ?? f.vendor ?? 'claude';
    subs.set(k, (subs.get(k) ?? 0) + f.inPeriod);
  }
  type P = { perUse: number; calls: number; value: number; paidRows: number; planRows: number };
  const prov = new Map<string, P>();
  const getP = (k: string) => prov.get(k) ?? (prov.set(k, { perUse: 0, calls: 0, value: 0, paidRows: 0, planRows: 0 }), prov.get(k)!);
  const days: string[] = [];
  for (let d = Date.parse(dayOf(o.from)); d <= o.to; d += 86_400_000) days.push(dayOf(d));
  if (!days.length) days.push(dayOf(o.to));
  const tally = tokenTally(days);
  const list = breakdown(days, o, tally.t);
  const actual = breakdown(days, o, tally.t);
  type PlanUsage = { row: UsageLocation; value: number; tokens: number };
  const usage = new Map<string, PlanUsage[]>();
  const addUsage = (key: string, row: PlanUsage) => {
    const group = usage.get(key);
    if (group) group.push(row);
    else usage.set(key, [row]);
  };
  const groupOf = (kind: string, owner?: string) => JSON.stringify([kind, owner ?? null]);
  const billedAccount = new Map<string, string>();
  for (const fee of fees) {
    if (!fee.id) continue;
    for (const id of fee.ids ?? [fee.id]) billedAccount.set(id, fee.id);
  }
  // Resolve aliases once per model. The long-context tier still depends on each call.
  const prices = new Map<string, ModelPrice | null>();
  const listPrices = priceList();
  function valueOfCall(row: UsageRow) {
    let model = prices.get(row.m);
    if (model === undefined) {
      model = priceIn(listPrices, row.m);
      prices.set(row.m, model);
    }
    if (!model) return 0;
    const c = costPartsAt(row, priceFor(model, promptOf(row)));
    return c.input + c.output + c.cacheRead + c.cacheWrite;
  }
  for (const row of rows) {
    const kind = providerOfRow(row);
    const local = LOCAL_KINDS.has(kind);
    const cost = local ? 0 : valueOfCall(row);
    const p = getP(kind);
    if (!row.x) p.calls++;
    p.value += cost;
    list.add(row, kind, cost);
    tally.add(row.t, row.p ?? 'unknown', tokensOf(row));
    if (local) continue;
    if (paidPerUse(row)) {
      p.perUse += cost;
      p.paidRows++;
      actual.add(row, kind, cost);
    } else {
      p.planRows++;
      const key = (kind === 'claude' && row.a ? billedAccount.get(row.a) : undefined) ?? groupOf(kind, row.p);
      addUsage(key, { row, value: cost, tokens: row.i + row.o + row.cr + row.cw });
    }
  }
  for (const row of o.antigravity ?? []) {
    const cost = agyCostOf(row);
    const p = getP('antigravity');
    p.planRows++;
    p.calls++;
    p.value += cost;
    list.add(row, 'antigravity', cost);
    tally.add(row.t, row.p ?? 'unknown', row.antigravityTokens);
    // Keep actual plan fees allocated by measured tokens, independent of list-price estimates.
    addUsage(groupOf('antigravity', row.p), { row, value: 0, tokens: row.antigravityTokens });
  }
  for (const fee of fees) {
    if (!fee.inPeriod) continue;
    const kind = VENDOR_KIND[fee.vendor ?? 'claude'] ?? fee.vendor ?? 'claude';
    const group = (kind === 'claude' && fee.id ? usage.get(fee.id) : undefined) ?? usage.get(groupOf(kind, fee.owner));
    if (!group?.length) {
      for (const day of days) actual.add({ t: Date.parse(day), p: fee.owner }, kind, fee.inPeriod / days.length, true);
      continue;
    }
    const value = group.reduce((sum, item) => sum + item.value, 0);
    const tokens = value ? 0 : group.reduce((sum, item) => sum + item.tokens, 0);
    const weight = value || tokens || group.length;
    for (const item of group) {
      actual.add(item.row, kind, fee.inPeriod * (value ? item.value : tokens ? item.tokens : 1) / weight);
    }
  }
  for (const k of subs.keys()) getP(k);
  const subTotal = [...subs.values()].reduce((a, b) => a + b, 0);
  const perUseTotal = [...prov.values()].reduce((a, p) => a + p.perUse, 0);
  const total = subTotal + perUseTotal;
  const providers: ProviderCost[] = [...prov.entries()]
    .map(([kind, p]) => {
      const sub = subs.get(kind) ?? 0;
      const plan = subs.has(kind) || p.planRows > 0;
      const paidAs: PaidAs = LOCAL_KINDS.has(kind) ? 'local' : plan && p.paidRows ? 'mixed' : p.paidRows ? 'perUse' : 'subscription';
      const cost = sub + p.perUse;
      return { kind, label: label(kind), paidAs, cost, perUse: p.perUse, subscriptions: sub, share: total ? cost / total : 0, calls: p.calls, value: p.value };
    })
    .sort((a, b) => Number(a.paidAs === 'local') - Number(b.paidAs === 'local') || b.cost - a.cost || b.calls - a.calls);
  return { providers, ...list.finish(), actual: actual.finish() };
}
