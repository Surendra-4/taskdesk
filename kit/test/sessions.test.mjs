import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { listSessions, ownAgy, readClaude, readCodex, showSession, splitSteps } from '../lib/sessions.mjs'

const j = (o) => JSON.stringify(o)

function fakeHome() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'td-sessions-'))
  const proj = path.join(home, '.claude', 'projects', '-Users-a-app')
  fs.mkdirSync(proj, { recursive: true })
  const at = new Date().toISOString()
  fs.writeFileSync(path.join(proj, 'aaaaaaaa-1111.jsonl'), [
    j({ type: 'user', entrypoint: 'cli', cwd: '/Users/a/app', timestamp: at, message: { role: 'user', content: 'Build the login page' } }),
    j({ type: 'user', entrypoint: 'cli', cwd: '/Users/a/app', timestamp: at, message: { role: 'user', content: '<command-name>/clear</command-name>' } }),
    j({ type: 'assistant', cwd: '/Users/a/app', timestamp: at, message: { role: 'assistant', content: [{ type: 'text', text: 'On it.' }, { type: 'tool_use', name: 'Bash' }] } }),
    j({ type: 'assistant', cwd: '/Users/a/app', timestamp: at, message: { role: 'assistant', content: [{ type: 'text', text: 'Done.' }] } }),
    j({ type: 'custom-title', customTitle: 'Login page' }),
  ].join('\n'))
  // Taskdesk's own (Agent SDK): left out.
  fs.writeFileSync(path.join(proj, 'bbbbbbbb-2222.jsonl'), j({ type: 'user', entrypoint: 'sdk-ts', cwd: '/Users/a/app', timestamp: at, message: { role: 'user', content: 'x' } }))
  const cx = path.join(home, '.codex', 'sessions', '2026', '12', '12')
  fs.mkdirSync(cx, { recursive: true })
  fs.writeFileSync(path.join(cx, 'rollout-x-cccccccc-3333.jsonl'), [
    j({ type: 'session_meta', timestamp: at, payload: { id: 'cccccccc-3333', cwd: '/Users/a/api', originator: 'codex_cli_rs' } }),
    j({ type: 'response_item', timestamp: at, payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<environment_context>x</environment_context>' }] } }),
    j({ type: 'response_item', timestamp: at, payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Add rate limits' }] } }),
    j({ type: 'response_item', timestamp: at, payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Added.' }] } }),
  ].join('\n'))
  fs.writeFileSync(path.join(cx, 'rollout-y-dddddddd-4444.jsonl'), j({ type: 'session_meta', timestamp: at, payload: { id: 'dddddddd-4444', originator: 'codex_exec', source: 'exec' } }))
  return home
}

async function addAgy(home) {
  const { DatabaseSync } = await import('node:sqlite')
  const dir = path.join(home, '.gemini', 'antigravity-cli')
  fs.mkdirSync(dir, { recursive: true })
  const db = new DatabaseSync(path.join(dir, 'conversation_summaries.db'))
  db.exec(`CREATE TABLE conversation_summaries (conversation_id text, title text, preview text, step_count integer, last_modified_time datetime, workspace_uris text, parent_conversation_id text DEFAULT '', killed numeric DEFAULT false);
    CREATE TABLE conversations_fts (conversation_id, chunk_index, user_body, agent_body, user_step_byte_offsets, agent_step_byte_offsets);`)
  const t = new Date().toISOString().replace('T', ' ').replace('Z', '+00:00')
  const ins = db.prepare('INSERT INTO conversation_summaries (conversation_id, title, preview, step_count, last_modified_time, workspace_uris) VALUES (?, ?, ?, ?, ?, ?)')
  ins.run('eeeeeeee-5555', 'Trip plan', '', 4, t, j(['file:///Users/a/trips']))
  ins.run('ffffffff-6666', 'orchestrator', '', 2, t, '[]')
  const fts = db.prepare('INSERT INTO conversations_fts VALUES (?, ?, ?, ?, ?, ?)')
  const u = 'Plan Lisbonöö' + 'And hotels'
  fts.run('eeeeeeee-5555', 0, u, 'Here is a plan', j([[0, 0], [2, Buffer.byteLength('Plan Lisbonöö')]]), j([[1, 0]]))
  fts.run('ffffffff-6666', 0, 'You are the Taskdesk orchestrator.', '{}', j([[0, 0]]), j([[1, 0]]))
  db.close()
}

test('Claude Code: the person\'s own sessions with title, folder and messages; SDK sessions left out', () => {
  const r = readClaude(fs.readFileSync(path.join(fakeHome(), '.claude/projects/-Users-a-app/aaaaaaaa-1111.jsonl'), 'utf8').split('\n'), 'aaaaaaaa-1111')
  assert.equal(r.meta.title, 'Login page')
  assert.equal(r.meta.cwd, '/Users/a/app')
  assert.deepEqual(r.messages.map((m) => [m.role, m.text]), [['user', 'Build the login page'], ['assistant', 'On it.\n\nDone.']])
  assert.equal(readClaude([j({ type: 'user', entrypoint: 'sdk-ts', message: { content: 'x' } })], 'x'), null)
})

test('Codex: CLI context lines and exec runs left out', () => {
  assert.equal(readCodex([j({ type: 'session_meta', payload: { id: 'x', originator: 'codex_sdk_ts' } }), j({ type: 'response_item', payload: { type: 'message', role: 'user', content: 'hi' } })]), null)
})

test('agy steps split by byte offsets (UTF-8) and own calls recognised', () => {
  assert.deepEqual(splitSteps('aöb', j([[0, 0], [2, 3]])), [{ step: 0, text: 'aö' }, { step: 2, text: 'b' }])
  assert.equal(ownAgy('You are the Taskdesk orchestrator.'), true)
  assert.equal(ownAgy('Plan a trip'), false)
})

test('agy offsets and bodies stored as bytes (BLOB) split the same; more own calls recognised', () => {
  const b = (t) => new Uint8Array(Buffer.from(t, 'utf8'))
  assert.deepEqual(splitSteps(b('aöb'), b(j([[0, 0], [2, 3]]))), [{ step: 0, text: 'aö' }, { step: 2, text: 'b' }])
  assert.equal(ownAgy('You summarize task requests in one plain sentence.'), true)
  assert.equal(ownAgy('Reply with exactly: Signed in to Antigravity.'), true)
  assert.equal(ownAgy('You pick the working folder for a new task of a coding agent.'), true)
  assert.equal(ownAgy('You summarized my notes wrong'), false)
})

test('Codex: compressed rollouts (.jsonl.zst) are listed and shown; the list reads only their head', async () => {
  const home = fakeHome()
  const cx = path.join(home, '.codex', 'sessions', '2026', '11', '20')
  fs.mkdirSync(cx, { recursive: true })
  const at = '2026-11-20T09:00:00.000Z'
  const rollout = (id, text, pad = 0) => [
    // Codex puts its whole base instructions into the first line: the head must reach past them.
    j({ type: 'session_meta', timestamp: at, payload: { id, cwd: '/Users/a/web', originator: 'codex-tui', base_instructions: { text: 'x'.repeat(40_000) } } }),
    j({ type: 'response_item', timestamp: at, payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } }),
    j({ type: 'response_item', timestamp: at, payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Done.' }] } }),
    // Tool output that makes the decompressed rollout far larger than the head the list reads.
    ...Array.from({ length: pad }, (_, i) => j({ type: 'response_item', timestamp: at, payload: { type: 'function_call_output', output: `${i} ${'y'.repeat(4000)}` } })),
    j({ type: 'response_item', timestamp: '2026-11-21T18:30:00.000Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Last answer.' }] } }),
  ].join('\n')
  const last = new Date('2026-11-21T18:30:00.000Z')
  const big = path.join(cx, 'rollout-2026-11-20T10-00-00-gggggggg-7777.jsonl.zst')
  fs.writeFileSync(big, zlib.zstdCompressSync(Buffer.from(rollout('gggggggg-7777', 'Fix the footer', 400))))
  fs.utimesSync(big, last, last)
  // Caught while Codex compresses it: both files there, listed once.
  const plain = path.join(cx, 'rollout-2026-11-20T11-00-00-hhhhhhhh-8888.jsonl')
  fs.writeFileSync(plain, rollout('hhhhhhhh-8888', 'Tidy the CSS'))
  fs.writeFileSync(`${plain}.zst`, zlib.zstdCompressSync(Buffer.from(rollout('hhhhhhhh-8888', 'Tidy the CSS'))))
  for (const f of [plain, `${plain}.zst`]) fs.utimesSync(f, last, last)

  const list = await listSessions({ home, now: last.getTime() + 864e5 })
  const codex = list.filter((s) => s.engine === 'codex')
  assert.deepEqual(codex.map((s) => s.id).sort(), ['cccccccc-3333', 'gggggggg-7777', 'hhhhhhhh-8888'])
  const g = codex.find((s) => s.id === 'gggggggg-7777')
  assert.equal(g.title, 'Fix the footer')
  assert.equal(g.cwd, '/Users/a/web')
  assert.equal(g.at, last.getTime(), 'a compressed rollout is as new as its last entry (its mtime), not its head')

  const shown = await showSession('codex', 'gggggggg-7777', { home })
  assert.deepEqual(shown.messages.map((m) => m.text), ['Fix the footer', 'Done.\n\nLast answer.'])
  assert.equal((await showSession('codex', 'hhhhhhhh-8888', { home })).title, 'Tidy the CSS')
})

test('list and show across all three stores', async () => {
  const home = fakeHome()
  await addAgy(home)
  const list = await listSessions({ home })
  assert.deepEqual(list.map((s) => s.engine + ':' + s.id).sort(), ['antigravity:eeeeeeee-5555', 'claude:aaaaaaaa-1111', 'codex:cccccccc-3333'])
  const agy = await showSession('antigravity', 'eeeeeeee-5555', { home })
  assert.equal(agy.cwd, '/Users/a/trips')
  assert.deepEqual(agy.messages.map((m) => [m.role, m.text]), [['user', 'Plan Lisbonöö'], ['assistant', 'Here is a plan'], ['user', 'And hotels']])
  const cx = await showSession('codex', 'cccccccc-3333', { home })
  assert.deepEqual(cx.messages.map((m) => m.text), ['Add rate limits', 'Added.'])
  assert.equal(await showSession('claude', '../etc/passwd', { home }), null)
})

test('Claude Code: a session copied into several folders (the desktop app\'s scratch workspaces) is listed once', async () => {
  const home = fakeHome()
  const src = path.join(home, '.claude/projects/-Users-a-app/aaaaaaaa-1111.jsonl')
  for (const ws of ['-scratch-1', '-scratch-2', '-scratch-3']) {
    const dir = path.join(home, '.claude', 'projects', ws)
    fs.mkdirSync(dir, { recursive: true })
    fs.copyFileSync(src, path.join(dir, 'aaaaaaaa-1111.jsonl'))
  }
  const list = await listSessions({ home })
  assert.equal(list.filter((s) => s.id === 'aaaaaaaa-1111').length, 1)
  assert.equal((await showSession('claude', 'aaaaaaaa-1111', { home })).title, 'Login page')
})
