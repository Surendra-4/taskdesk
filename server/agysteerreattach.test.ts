// An Antigravity turn with mid-turn steering under the relay: once the primary session/prompt settles while a steered
// prompt is still in flight, detach() must drop promptId so recover() adopts only the still-open steered prompt(s)
// instead of deadlocking on an already-answered primary request id (also across a second restart).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { until } from './testuntil.ts';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-agy-steer-reattach-'));
const data = path.join(dir, 'data');
const log = path.join(dir, 'log');
const work = path.join(dir, 'work');
for (const d of [data, log, work]) fs.mkdirSync(d);
process.env.TASKDESK_DATA = data;
process.env.HOME = dir;
process.env.TASKDESK_PEOPLE_HOME = log;
process.env.TASKDESK_MODE = 'server';
process.env.TASKDESK_ACCOUNT_USAGE = 'off';
process.env.TASKDESK_STEER_DELAY_MS = '0';
delete process.env.TASKDESK_RELAY;

fs.writeFileSync(path.join(dir, 'sudo'), `#!/bin/bash\n[ "$1" = -n ] || exit 1\nshift\nexec "$@"\n`, { mode: 0o755 });
const relayFile = path.join(dir, 'taskdesk-relay.mjs');
fs.writeFileSync(relayFile, '');

// Fake agy 1.5.21 ACP process supporting concurrent steered session/prompt calls.
const fakeAgy = path.join(dir, 'fake-agy.mjs');
fs.writeFileSync(
  fakeAgy,
  `import fs from 'node:fs';
import readline from 'node:readline';
const L = process.env.FAKE_LOG;
const out = (m) => process.stdout.write(JSON.stringify(m) + '\\n');
let primaryId = null;
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line);
  if (m.method === 'initialize') {
    out({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: 1, agentInfo: { version: '1.5.21' } } });
  } else if (m.method === 'session/new') {
    out({ jsonrpc: '2.0', id: m.id, result: { sessionId: 'agy-steer-1' } });
  } else if (m.method === 'session/resume') {
    out({ jsonrpc: '2.0', id: m.id, result: { sessionId: m.params.sessionId } });
  } else if (m.method === 'session/prompt') {
    const text = (m.params.prompt || []).map((p) => p.text || '').join('');
    fs.appendFileSync(L + '/prompts', JSON.stringify({ id: m.id, sessionId: m.params.sessionId, text }) + '\\n');
    if (text.includes('Reply with the JSON object only')) {
      out({ jsonrpc: '2.0', method: 'session/update', params: { update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '{"action":"escalate","reason":"done"}' } } } });
      out({ jsonrpc: '2.0', id: m.id, result: { stopReason: 'end_turn' } });
      return;
    }
    if (text.includes('primary hold')) {
      primaryId = m.id;
      out({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: m.params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Primary started.' } } } });
      fs.writeFileSync(L + '/primary-ready', String(m.id));
      return;
    }
    if (text.includes('steered hold') && primaryId !== null) {
      // Finish the primary prompt while leaving this steered prompt open for detach/reattach.
      out({ jsonrpc: '2.0', id: primaryId, result: { stopReason: 'end_turn', usage: { totalTokens: 100 } } });
      primaryId = null;
      fs.writeFileSync(L + '/steered-open', JSON.stringify({ id: m.id, sessionId: m.params.sessionId }));
      return;
    }
    out({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: m.params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Resumed fallback ok.' } } } });
    out({ jsonrpc: '2.0', id: m.id, result: { stopReason: 'end_turn' } });
  } else if (m.id !== undefined) {
    out({ jsonrpc: '2.0', id: m.id, result: {} });
  }
});
`,
);

// Fake attach process: driven by $L/attach-script.json ({ emit: [...], stayOpen?: boolean }).
const fakeAttach = path.join(dir, 'fake-attach.mjs');
fs.writeFileSync(
  fakeAttach,
  `import fs from 'node:fs';
const L = process.env.FAKE_LOG;
const script = JSON.parse(fs.readFileSync(L + '/attach-script.json', 'utf8'));
for (const m of script.emit || []) process.stdout.write(JSON.stringify(m) + '\\n');
if (script.marker) fs.writeFileSync(L + '/' + script.marker, '1');
process.stdin.resume();
`,
);

fs.writeFileSync(
  path.join(dir, 'taskdesk-as'),
  `#!/bin/bash
# --relay is for the modes claude, codex, agy and acp-* (relay-modes) (relay-acp)
L='${log}'
cmd=$1; shift
if [ "$cmd" = attach ]; then
  echo "attach $*" >> "$L/calls"
  FAKE_LOG=$L exec '${process.execPath}' '${fakeAttach}'
fi
if [ "$cmd" = stop ] || [ "$cmd" = status ]; then echo "$cmd $*" >> "$L/calls"; exit 0; fi
echo "start $*" >> "$L/calls"
user=$1 mode=$2 unit=$3; shift 3
while [ $# -gt 0 ] && [ "$1" != -- ]; do shift; done
[ "$1" = -- ] && shift
[ "$mode" = pty ] && exec bash "$@"
[ "$1" != acp ] && exit 0
FAKE_LOG=$L exec '${process.execPath}' '${fakeAgy}'
`,
  { mode: 0o755 },
);
process.env.TASKDESK_RUNAS_SUDO = path.join(dir, 'sudo');
process.env.TASKDESK_RUNAS_WRAPPER = path.join(dir, 'taskdesk-as');
process.env.TASKDESK_RUNAS_RELAY = relayFile;

const person = (id: string, name: string) => ({
  id,
  name,
  logins: [`${id}@example.com`],
  linuxUser: `td-${id}`,
  admin: true,
  git: { name, email: `${id}@example.com` },
  gateway: { port: 1 },
  accountOrder: [],
  allowAgentWake: 'notify',
});
fs.writeFileSync(path.join(data, 'people.json'), JSON.stringify({ people: [person('sam', 'Sam')] }));
fs.writeFileSync(path.join(data, 'settings.json'), JSON.stringify({ name: 'Server' }));
fs.writeFileSync(path.join(data, 'providers.json'), JSON.stringify([{ id: 'antigravity', kind: 'antigravity', name: 'Google Antigravity', models: [] }]));

const store = await import('./store.ts');
const { recover } = await import('./runner.ts');
const { unitForTask } = await import('./runas.ts');
process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));

test('Antigravity detach after primary prompt resolves while steered prompt stays open reattaches without hanging', { timeout: 30_000 }, async () => {
  const t = store.createTask({ prompt: 'p', cwd: work, model: '', provider: 'antigravity', owner: 'sam', createdBy: { kind: 'person', person: 'sam' } });
  store.flushTasks();

  execFileSync(process.execPath, ['--input-type=module', '-e', `
    import fs from 'node:fs';
    import { send, drain } from './runner.ts';
    import * as store from './store.ts';
    import { until } from './testuntil.ts';
    const L = ${JSON.stringify(log)};
    const id = ${JSON.stringify(t.id)};
    void send(id, 'primary hold', 'continue', 'person', undefined, { person: 'sam' });
    await until('primary prompt sent', () => fs.existsSync(L + '/primary-ready'), 15_000);
    await send(id, 'steered hold', 'continue', 'person', undefined, { person: 'sam' });
    await until('steered prompt open and primary resolved', () => fs.existsSync(L + '/steered-open'), 15_000);
    // ackAll() clears queued on the steered message right after primary prompt settles and promptId is cleared.
    await until('primary settled in acpTurn', () => {
      const ev = store.getEvents(id).find((e) => e.kind === 'user' && e.text === 'steered hold');
      return !!ev && ev.kind === 'user' && !ev.queued;
    }, 15_000);
    const res = await drain(5000);
    if (res.detached !== 1) throw new Error('expected 1 detached, got ' + JSON.stringify(res));
    process.exit(0);
  `], { cwd: import.meta.dirname, timeout: 30_000 });

  const steered = JSON.parse(fs.readFileSync(path.join(log, 'steered-open'), 'utf8')) as { id: number; sessionId: string };
  const savedTasks = JSON.parse(fs.readFileSync(path.join(data, 'tasks.json'), 'utf8')) as Array<typeof t & { relay?: { engine?: { promptId?: number; steeredPromptIds?: number[] } } }>;
  const saved = savedTasks.find((x) => x.id === t.id);
  assert.ok(saved?.relay?.engine, 'expected relay engine snapshot');
  assert.equal(saved.relay.engine.promptId, undefined, 'resolved primary promptId must not be snapshotted');
  assert.deepEqual(saved.relay.engine.steeredPromptIds, [steered.id], 'still-open steered prompt id must be snapshotted');

  // Reattach emits ONLY the steered prompt completion (never the already-resolved primary id).
  fs.writeFileSync(
    path.join(log, 'attach-script.json'),
    JSON.stringify({
      emit: [
        { jsonrpc: '2.0', method: 'session/update', params: { sessionId: steered.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Steered turn finished cleanly.' } } } },
        { jsonrpc: '2.0', id: steered.id, result: { stopReason: 'end_turn', usage: { totalTokens: 55 } } },
      ],
    }),
  );
  store.updateTask(t.id, saved);
  recover();

  await until('reattached steered turn finished', () => {
    const cur = store.getTask(t.id);
    const evs = store.getEvents(t.id);
    return !cur?.busy && evs.some((e) => e.kind === 'assistant' && e.text.includes('Steered turn finished cleanly.'));
  }, 15_000);
  assert.deepEqual(store.getEvents(t.id).filter((e) => e.kind === 'error'), []);
});

test('Antigravity second detach during acpReattach drops primary promptId once primary settles', { timeout: 30_000 }, async () => {
  const t = store.createTask({ prompt: 'p2', cwd: work, model: '', provider: 'antigravity', owner: 'sam', createdBy: { kind: 'person', person: 'sam' } });
  const unit = unitForTask(t.id);
  store.updateTask(t.id, {
    busy: true,
    status: 'working',
    sessionId: 'agy-double-1',
    sessionProvider: 'antigravity',
    relay: {
      unit,
      offset: 200,
      pending: [],
      at: Date.now(),
      run: { mode: 'continue', fresh: false, scheduled: false, tools: [], live: [], idle: false, account: null, toolEvents: [], unread: [], outcome: { ask: null, done: null, lastText: '', error: null, aborted: false, limit: null } },
      engine: { kind: 'antigravity', sessionId: 'agy-double-1', promptId: 4, steeredPromptIds: [5], nextId: 6, text: '', servers: ['taskdesk'] },
    } as never,
  });
  store.flushTasks();

  // First reattach resolves primary id 4, then emits a tool update (processed strictly in order after id 4) while leaving steered id 5 open.
  fs.writeFileSync(
    path.join(log, 'attach-script.json'),
    JSON.stringify({
      emit: [
        { jsonrpc: '2.0', id: 4, result: { stopReason: 'end_turn' } },
        { jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'agy-double-1', update: { sessionUpdate: 'tool_call', toolCallId: 'tc-after-4', title: 'after-primary', status: 'in_progress' } } },
      ],
    }),
  );

  execFileSync(process.execPath, ['--input-type=module', '-e', `
    import { recover, drain } from './runner.ts';
    import * as store from './store.ts';
    import { until } from './testuntil.ts';
    const id = ${JSON.stringify(t.id)};
    recover();
    await until('primary completion processed before second drain', () => store.getEvents(id).some((e) => e.kind === 'tool'), 15_000);
    const res = await drain(5000);
    if (res.detached !== 1) throw new Error('expected 1 detached on second restart, got ' + JSON.stringify(res));
    process.exit(0);
  `], { cwd: import.meta.dirname, timeout: 30_000 });

  const savedTasks = JSON.parse(fs.readFileSync(path.join(data, 'tasks.json'), 'utf8')) as Array<typeof t & { relay?: { engine?: { promptId?: number; steeredPromptIds?: number[] } } }>;
  const saved = savedTasks.find((x) => x.id === t.id);
  assert.ok(saved?.relay?.engine, 'expected second relay snapshot');
  assert.equal(saved.relay.engine.promptId, undefined, 'primary promptId settled during first reattach must not be snapshotted again');
  assert.deepEqual(saved.relay.engine.steeredPromptIds, [5], 'remaining steered prompt id must still be snapshotted');
  store.updateTask(t.id, { busy: false, status: 'archived', relay: null });
});

test('recover: Antigravity snapshot with neither promptId nor steeredPromptIds falls back to resumeAfterRestart', { timeout: 20_000 }, async () => {
  const t = store.createTask({ prompt: 'p3', cwd: work, model: '', provider: 'antigravity', owner: 'sam', createdBy: { kind: 'person', person: 'sam' } });
  const unit = unitForTask(t.id);
  store.updateTask(t.id, {
    busy: true,
    status: 'working',
    sessionId: 'agy-empty-1',
    sessionProvider: 'antigravity',
    relay: {
      unit,
      offset: 300,
      pending: [],
      at: Date.now(),
      run: { mode: 'continue', fresh: false, scheduled: false, tools: [], live: [], idle: false, account: null, toolEvents: [], unread: [], outcome: { ask: null, done: null, lastText: '', error: null, aborted: false, limit: null } },
      engine: { kind: 'antigravity', sessionId: 'agy-empty-1', nextId: 6, text: '', servers: ['taskdesk'] },
    } as never,
  });

  recover();
  await until('fallback resume finished', () => {
    const cur = store.getTask(t.id);
    const evs = store.getEvents(t.id);
    return !cur?.busy && evs.some((e) => e.kind === 'assistant' && e.text.includes('Resumed fallback ok.'));
  }, 15_000);
});
