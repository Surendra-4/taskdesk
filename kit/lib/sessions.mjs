// Sessions a person ran outside Taskdesk on this computer, so Taskdesk can take them over (onboarding's "Bring your
// sessions", server/sessionimport.ts). Only the stores of the coding agents Taskdesk runs itself; each session resumes
// by one id there (Claude Code `--resume`, Codex `resumeThread`, Antigravity `session/resume`).
//
//   Claude Code: ~/.claude/projects/<folder>/<session id>.jsonl, one JSON line per entry (`cwd`, `entrypoint`, the
//                messages, `custom-title`/`summary` lines). Sessions of the Agent SDK (`entrypoint: sdk-*`) are
//                Taskdesk's own (or another app's) and are left out.
//   Codex:       ~/.codex/sessions/YYYY/MM/DD/rollout-…-<thread id>.jsonl, `session_meta` first (`id`, `cwd`,
//                `originator`), then `response_item` messages. `codex exec` and the SDK (Taskdesk) are left out.
//                Codex compresses older rollouts to `.jsonl.zst` (zstd) and keeps their mtime at
//                the last entry: read with node:zlib (Node 22.15+); the list decompresses only the head.
//   Antigravity: the agy CLI's ~/.gemini/antigravity-cli/conversation_summaries.db (SQLite: titles, folders, times,
//                and the text of every user and agent step in `conversations_fts` with byte offsets per step).
//                Read with node:sqlite (Node 22.13+); without it Antigravity is skipped. agy marks no source, so
//                Taskdesk's own calls are left out by their first words (`ownAgy`) and by the server (known ids).
//
// `taskdesk sessions list --json [--days N]` and `taskdesk sessions show <engine> <id> --json`. Reads only, writes
// nothing. Plain Node, no dependencies.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline'
import zlib from 'node:zlib'

export const ENGINES = ['claude', 'codex', 'antigravity']
const MAX_LIST = 300
const MAX_MESSAGES = 80
const MAX_TEXT = 6000

/** Text Taskdesk itself writes as the first message of its own agy calls and sessions. */
// Also Taskdesk's Antigravity sign-in check (`agyLoginArgs` in server/antigravity.ts), an older one-sentence summary call and the folder pick (server/folderpick.ts).
const OWN_PREFIX = /^\s*(You are the Taskdesk|\[Taskdesk|You name and summari[sz]e|You summari[sz]e task requests|You pick the working folder for a new task|\{"action"|Reply with exactly: Signed in to Antigravity)/

/** A Codex user message that is context the CLI adds, not what the person typed. */
const CODEX_CONTEXT = /^\s*(<environment_context>|<user_instructions>|<permissions|<user_shell_command>|<turn_aborted>|# AGENTS\.md|<INSTRUCTIONS>)/

/** A Claude Code user line that is not the person's own words (command output, reminders, interrupt notes). */
const CLAUDE_NOISE = /^\s*(<command-name>|<command-message>|<local-command-stdout>|<local-command-caveat>|<system-reminder>|\[Request interrupted)/

const clip = (s, n = MAX_TEXT) => (s.length > n ? `${s.slice(0, n)}…` : s)
const oneLine = (s, n = 120) => clip(s.replace(/\s+/g, ' ').trim(), n)

/** The first and last `n` bytes of a file as lines (a transcript can be hundreds of MB; the list needs only its
 *  start: entrypoint, folder, first message, and its end: the newest title). Whole lines only. */
function headTail(file, n = 128 * 1024) {
  let fd
  try {
    fd = fs.openSync(file, 'r')
    const size = fs.fstatSync(fd).size
    if (size <= 2 * n) return fs.readFileSync(fd, 'utf8').split('\n')
    const head = Buffer.alloc(n)
    const tail = Buffer.alloc(n)
    fs.readSync(fd, head, 0, n, 0)
    fs.readSync(fd, tail, 0, n, size - n)
    const h = head.toString('utf8').split('\n').slice(0, -1)
    const t = tail.toString('utf8').split('\n').slice(1)
    return [...h, ...t]
  } catch {
    return []
  } finally {
    if (fd !== undefined) fs.closeSync(fd)
  }
}

function readLines(file) {
  try {
    return fs.readFileSync(file, 'utf8').split('\n')
  } catch {
    return []
  }
}

/** One JSON line → its entry (an entry parsed already passes through), else null. */
function parse(line) {
  if (!line) return null
  if (typeof line === 'object') return line
  try {
    return JSON.parse(line)
  } catch {
    return null
  }
}

/** The text of a message's content (a string, or blocks of which only text counts). */
export function textOf(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .filter((b) => b && (b.type === 'text' || b.type === 'input_text' || b.type === 'output_text') && typeof b.text === 'string')
    .map((b) => b.text)
    .join('\n')
}

// ---- Claude Code ----

/** One Claude Code transcript → { meta, messages }; null for SDK sessions, side chains only or no message. Pure. */
export function readClaude(lines, id) {
  let cwd = null
  let entry = null
  let title = null
  let summary = null
  let first = null
  let last = 0
  const messages = []
  for (const line of lines) {
    const e = parse(line)
    if (!e) continue
    if (e.type === 'custom-title' && typeof e.customTitle === 'string') title = e.customTitle
    if (e.type === 'ai-title' && typeof e.aiTitle === 'string' && !title) title = e.aiTitle
    if (e.type === 'summary' && typeof e.summary === 'string') summary = e.summary
    if (e.type !== 'user' && e.type !== 'assistant') continue
    if (e.isSidechain || e.isMeta || e.isCompactSummary) continue
    if (!entry && typeof e.entrypoint === 'string') entry = e.entrypoint
    if (!cwd && typeof e.cwd === 'string') cwd = e.cwd
    const at = Date.parse(e.timestamp ?? '') || 0
    if (at > last) last = at
    const text = textOf(e.message?.content).trim()
    if (!text) continue
    if (e.type === 'user' && CLAUDE_NOISE.test(text)) continue
    const role = e.type === 'user' ? 'user' : 'assistant'
    // One assistant answer arrives as several lines (text, tools, text): join its texts.
    const prev = messages[messages.length - 1]
    if (role === 'assistant' && prev?.role === 'assistant') prev.text += `\n\n${text}`
    else messages.push({ role, text, at })
    if (role === 'user' && !first) first = text
  }
  if (entry && entry.startsWith('sdk')) return null
  if (!messages.some((m) => m.role === 'user')) return null
  return {
    meta: { engine: 'claude', id, cwd, title: oneLine(title || summary || first || 'Claude Code session'), at: last, messages: messages.length },
    messages,
  }
}

function claudeFiles(home) {
  const root = path.join(home, '.claude', 'projects')
  const out = []
  let dirs = []
  try {
    dirs = fs.readdirSync(root, { withFileTypes: true })
  } catch {
    return out
  }
  for (const d of dirs) {
    if (!d.isDirectory()) continue
    let files = []
    try {
      files = fs.readdirSync(path.join(root, d.name))
    } catch {
      continue
    }
    for (const f of files) if (f.endsWith('.jsonl')) out.push(path.join(root, d.name, f))
  }
  return out
}

// ---- Codex ----

/** One Codex rollout (its lines, or entries parsed already) → { meta, messages }; null for `codex exec`/SDK runs
 *  (Taskdesk's own) or no message. Pure. */
export function readCodex(lines) {
  let meta = null
  const messages = []
  let last = 0
  for (const line of lines) {
    const e = parse(line)
    if (!e) continue
    if (e.type === 'session_meta' && !meta) {
      meta = e.payload ?? {}
      continue
    }
    const at = Date.parse(e.timestamp ?? '') || 0
    if (at > last) last = at
    const p = e.payload
    if (e.type !== 'response_item' || p?.type !== 'message') continue
    if (p.role !== 'user' && p.role !== 'assistant') continue
    const text = textOf(p.content).trim()
    if (!text || (p.role === 'user' && CODEX_CONTEXT.test(text))) continue
    const prev = messages[messages.length - 1]
    if (p.role === 'assistant' && prev?.role === 'assistant') prev.text += `\n\n${text}`
    else messages.push({ role: p.role, text, at })
  }
  if (!meta?.id) return null
  const origin = String(meta.originator ?? '')
  if (origin === 'codex_exec' || origin === 'codex_sdk_ts' || origin === 'taskdesk-test' || meta.source === 'exec') return null
  const first = messages.find((m) => m.role === 'user')
  if (!first) return null
  return {
    meta: { engine: 'codex', id: String(meta.id), cwd: typeof meta.cwd === 'string' ? meta.cwd : null, title: oneLine(first.text), at: last, messages: messages.length },
    messages,
  }
}

const ZST = '.zst'

/** A rollout's path without `.jsonl` or `.jsonl.zst`: `…/rollout-<time>-<thread id>`. */
const rolloutStem = (file) => file.replace(/\.jsonl(\.zst)?$/, '')

/** Every rollout file (plain and zstd-compressed), at most one per rollout: while Codex compresses one, both can be
 *  there for a moment, and the plain one is the one to read. */
function codexFiles(home, since) {
  const root = path.join(home, '.codex', 'sessions')
  const found = new Map()
  const walk = (dir, depth) => {
    let entries = []
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries) {
      const p = path.join(dir, e.name)
      if (e.isDirectory() && depth < 3) walk(p, depth + 1)
      else if (e.isFile() && (e.name.endsWith('.jsonl') || e.name.endsWith(`.jsonl${ZST}`))) {
        const stem = rolloutStem(p)
        if (!found.has(stem) || !p.endsWith(ZST)) found.set(stem, p)
      }
    }
  }
  walk(root, 0)
  return [...found.values()].filter((f) => mtime(f) >= since)
}

/** The first `n` decompressed bytes of a zstd file as whole lines, without decompressing the rest (a compressed
 *  rollout can hold hundreds of MB). */
async function zstHead(file, n = 128 * 1024) {
  const chunks = []
  let got = 0
  const src = fs.createReadStream(file)
  const unzip = zlib.createZstdDecompress()
  src.on('error', () => unzip.destroy())
  try {
    for await (const c of src.pipe(unzip)) {
      chunks.push(c)
      got += c.length
      if (got >= n) break
    }
  } catch {
    return []
  } finally {
    src.destroy()
    unzip.destroy()
  }
  const lines = Buffer.concat(chunks).toString('utf8').split('\n')
  return got >= n ? lines.slice(0, -1) : lines
}

/** What the list reads of a rollout: head and tail of a plain one, the head of a compressed one (its mtime is the
 *  time of its last entry). */
const codexHead = (file) => (file.endsWith(ZST) ? zstHead(file) : headTail(file))

/** The entries of a rollout that make up its conversation (`session_meta` and messages, then its last timestamp),
 *  plain or compressed. Streamed line by line: tool output can make a rollout larger than one string can hold. */
async function codexEntries(file) {
  const input = fs.createReadStream(file)
  const stream = file.endsWith(ZST) ? input.pipe(zlib.createZstdDecompress()) : input
  if (stream !== input) input.on('error', (e) => stream.destroy(e))
  const out = []
  let last = null
  try {
    for await (const line of readline.createInterface({ input: stream, crlfDelay: Infinity })) {
      const e = parse(line)
      if (!e) continue
      if (typeof e.timestamp === 'string') last = e.timestamp
      if (e.type === 'session_meta' || (e.type === 'response_item' && e.payload?.type === 'message')) out.push(e)
    }
  } catch {
    return []
  } finally {
    input.destroy()
  }
  if (last) out.push({ timestamp: last })
  return out
}

// ---- Antigravity (agy CLI) ----

async function openAgy(home) {
  const file = path.join(home, '.gemini', 'antigravity-cli', 'conversation_summaries.db')
  if (!fs.existsSync(file)) return null
  try {
    // node:sqlite prints an "experimental" warning on some Node versions: keep stderr clean for the JSON caller.
    const emit = process.emitWarning
    process.emitWarning = () => {}
    const { DatabaseSync } = await import('node:sqlite')
    process.emitWarning = emit
    return new DatabaseSync(file, { readOnly: true })
  } catch {
    return null
  }
}

/** Splits one fts chunk's body into its steps by the byte offsets agy keeps ([[step, offset], …]). Pure. */
export function splitSteps(body, offsets) {
  // node:sqlite returns these columns as text or as bytes (a BLOB holding the same JSON text), depending on how agy wrote them.
  const asText = (v) => (v instanceof Uint8Array ? Buffer.from(v).toString('utf8') : v)
  let list = []
  try {
    list = JSON.parse(asText(offsets) || '[]')
  } catch {
    return []
  }
  const raw = asText(body) ?? ''
  const buf = Buffer.from(raw, 'utf8')
  const out = []
  for (let i = 0; i < list.length; i++) {
    const [step, start] = list[i]
    const end = i + 1 < list.length ? list[i + 1][1] : buf.length
    const text = buf.subarray(start, end).toString('utf8').trim()
    if (text) out.push({ step, text })
  }
  return out
}

/** A conversation Taskdesk started itself (orchestrator, small calls, its sessions' handovers). */
export const ownAgy = (firstUserText) => OWN_PREFIX.test(firstUserText ?? '')

const fileUri = (u) => {
  try {
    return u?.startsWith('file://') ? decodeURIComponent(new URL(u).pathname) : null
  } catch {
    return null
  }
}

function agyMessages(db, id) {
  const rows = db.prepare('SELECT chunk_index, user_body, agent_body, user_step_byte_offsets AS uo, agent_step_byte_offsets AS ao FROM conversations_fts WHERE conversation_id = ? AND chunk_index >= 0 ORDER BY chunk_index').all(id)
  const steps = []
  for (const r of rows) {
    for (const s of splitSteps(r.user_body, r.uo)) steps.push({ ...s, role: 'user' })
    for (const s of splitSteps(r.agent_body, r.ao)) steps.push({ ...s, role: 'assistant' })
  }
  steps.sort((a, b) => a.step - b.step)
  const messages = []
  for (const s of steps) {
    const prev = messages[messages.length - 1]
    if (prev?.role === s.role && s.role === 'assistant') prev.text += `\n\n${s.text}`
    else messages.push({ role: s.role, text: s.text, at: 0 })
  }
  return messages
}

async function agyList(home, since) {
  const db = await openAgy(home)
  if (!db) return []
  try {
    const rows = db.prepare("SELECT conversation_id AS id, title, preview, step_count AS steps, last_modified_time AS at, workspace_uris AS ws, parent_conversation_id AS parent FROM conversation_summaries WHERE killed = 0 ORDER BY last_modified_time DESC").all()
    const out = []
    for (const r of rows) {
      const at = Date.parse(String(r.at).replace(' ', 'T').replace(/(\.\d{3})\d+/, '$1')) || 0
      if (at < since || r.parent || r.steps < 2) continue
      const first = db.prepare('SELECT user_body AS b, user_step_byte_offsets AS uo FROM conversations_fts WHERE conversation_id = ? AND chunk_index = 0').get(r.id)
      const firstText = first ? splitSteps(first.b, first.uo)[0]?.text ?? '' : ''
      if (ownAgy(firstText) || ownAgy(r.title)) continue
      let cwd = null
      try {
        cwd = fileUri(JSON.parse(r.ws || '[]')[0])
      } catch {}
      out.push({ engine: 'antigravity', id: r.id, cwd, title: oneLine(r.title || firstText || 'Antigravity conversation'), at, messages: r.steps })
    }
    return out
  } finally {
    db.close()
  }
}

// ---- The commands ----

const mtime = (f) => {
  try {
    return fs.statSync(f).mtimeMs
  } catch {
    return 0
  }
}

/** Newest first, each session once: the same Claude Code session can sit in several project folders (the desktop
 *  app's scratch workspaces copy it), and only its newest copy counts. Pure. */
export function newestOnce(list) {
  const sorted = [...list].sort((a, b) => b.at - a.at)
  const seen = new Set()
  return sorted.filter((s) => {
    const key = `${s.engine}:${s.id}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

/** Every session of the last `days` days on this computer, newest first (at most 300). */
export async function listSessions({ home = os.homedir(), days = 90, now = Date.now() } = {}) {
  const since = now - days * 864e5
  const out = []
  for (const f of claudeFiles(home)) {
    const at = mtime(f)
    if (at < since) continue
    const r = readClaude(headTail(f), path.basename(f, '.jsonl'))
    if (r) out.push({ ...r.meta, at: Math.max(r.meta.at, at), messages: undefined })
  }
  for (const f of codexFiles(home, since)) {
    const r = readCodex(await codexHead(f))
    if (r) out.push({ ...r.meta, at: Math.max(r.meta.at, mtime(f)), messages: undefined })
  }
  out.push(...(await agyList(home, since)))
  return newestOnce(out).slice(0, MAX_LIST)
}

/** One session with its messages (the last 80, each cut at 6000 characters); null when it is not there. */
export async function showSession(engine, id, { home = os.homedir() } = {}) {
  if (!/^[\w-]{8,80}$/.test(id ?? '')) return null
  let r = null
  if (engine === 'claude') {
    // The newest copy, when the desktop app copied the session into several folders.
    const f = claudeFiles(home)
      .filter((x) => path.basename(x, '.jsonl') === id)
      .sort((a, b) => mtime(b) - mtime(a))[0]
    r = f ? readClaude(readLines(f), id) : null
  } else if (engine === 'codex') {
    const f = codexFiles(home, 0).find((x) => rolloutStem(x).endsWith(id))
    r = f ? readCodex(await codexEntries(f)) : null
  } else if (engine === 'antigravity') {
    const db = await openAgy(home)
    if (db) {
      try {
        const meta = (await agyList(home, 0)).find((m) => m.id === id)
        if (meta) r = { meta, messages: agyMessages(db, id) }
      } finally {
        db.close()
      }
    }
  }
  if (!r) return null
  const messages = r.messages.slice(-MAX_MESSAGES).map((m) => ({ ...m, text: clip(m.text) }))
  return { ...r.meta, home, messages, cut: Math.max(0, r.messages.length - messages.length) }
}

/** `taskdesk sessions list|show …` (JSON always). */
export async function sessionsCommand(argv) {
  const [sub, a, b] = argv
  const days = Number(argv[argv.indexOf('--days') + 1])
  if (sub === 'list') {
    const list = await listSessions({ days: argv.includes('--days') && days > 0 ? days : 90 })
    console.log(JSON.stringify({ home: os.homedir(), sessions: list }))
    return
  }
  if (sub === 'show') {
    if (!ENGINES.includes(a)) throw new Error(`taskdesk sessions show <${ENGINES.join('|')}> <id>`)
    const s = await showSession(a, b)
    if (!s) {
      console.log(JSON.stringify({ error: 'No such session on this computer.' }))
      process.exitCode = 1
      return
    }
    console.log(JSON.stringify(s))
    return
  }
  throw new Error('taskdesk sessions list [--days N] | show <engine> <id>')
}
