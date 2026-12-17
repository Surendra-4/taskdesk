// Antigravity sometimes fails a turn before the model ran ("⚠ agent executor error: generating and executing:
// serializing trajectory: maxMessageTokens must be positive, got 0") and still ends the turn normally.
// The runner retries on the same session at most twice; if it still fails, it treats the failure as a turn error.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-agy-start-retry-'));
const data = path.join(dir, 'data');
const log = path.join(dir, 'log');
const work = path.join(dir, 'work');
for (const d of [data, log, work]) fs.mkdirSync(d);
process.env.TASKDESK_DATA = data;
process.env.HOME = dir;
process.env.TASKDESK_PEOPLE_HOME = log;
process.env.TASKDESK_MODE = 'server';
process.env.TASKDESK_ACCOUNT_USAGE = 'off';
process.env.TASKDESK_RELAY = 'off';

fs.writeFileSync(path.join(dir, 'sudo'), `#!/bin/bash\n[ "$1" = -n ] || exit 1\nshift\nexec "$@"\n`, { mode: 0o755 });

const ERR = '⚠ agent executor error: generating and executing: serializing trajectory: maxMessageTokens must be positive, got 0';

const fakeAgy = path.join(dir, 'fake-agy.mjs');
fs.writeFileSync(
  fakeAgy,
  `import fs from 'node:fs';
import readline from 'node:readline';
const L = process.env.FAKE_LOG;
const ERR = ${JSON.stringify(ERR)};
const out = (m) => process.stdout.write(JSON.stringify(m) + '\\n');
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line);
  if (m.method === 'initialize') out({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: 1 } });
  else if (m.method === 'session/new') out({ jsonrpc: '2.0', id: m.id, result: { sessionId: 'judge-1' } });
  else if (m.method === 'session/resume') out({ jsonrpc: '2.0', id: m.id, result: { sessionId: m.params.sessionId } });
  else if (m.method === 'session/prompt') {
    const sid = m.params.sessionId;
    if (sid === 'judge-1') {
      out({ jsonrpc: '2.0', method: 'session/update', params: { update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '{"action":"escalate","reason":"done"}' } } } });
      out({ jsonrpc: '2.0', id: m.id, result: { stopReason: 'end_turn' } });
      return;
    }
    const text = (m.params.prompt || []).map((p) => p.text || '').join('');
    const countFile = L + '/count-' + sid;
    const n = (fs.existsSync(countFile) ? Number(fs.readFileSync(countFile, 'utf8')) : 0) + 1;
    fs.writeFileSync(countFile, String(n));
    fs.appendFileSync(L + '/prompts-' + sid, JSON.stringify({ n, text }) + '\\n');
    const failUntil = sid === 'agy-transient' ? 1 : 99;
    const reply = n <= failUntil ? ERR : 'Answered on retry.';
    out({ jsonrpc: '2.0', method: 'session/update', params: { update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: reply } } } });
    out({ jsonrpc: '2.0', id: m.id, result: { stopReason: 'end_turn' } });
  } else if (m.method === 'session/close') out({ jsonrpc: '2.0', id: m.id, result: {} });
});
`,
);

fs.writeFileSync(
  path.join(dir, 'taskdesk-as'),
  `#!/bin/bash
L='${log}'
cmd=$1; shift
[ "$cmd" = stop ] && exit 0
user=$1 mode=$2 unit=$3; shift 3
while [ $# -gt 0 ] && [ "$1" != -- ]; do shift; done
[ "$1" = -- ] && shift
[ "$mode" = pty ] && exec bash "$@"
FAKE_LOG=$L exec '${process.execPath}' '${fakeAgy}'
`,
  { mode: 0o755 },
);
process.env.TASKDESK_RUNAS_SUDO = path.join(dir, 'sudo');
process.env.TASKDESK_RUNAS_WRAPPER = path.join(dir, 'taskdesk-as');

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
const { send } = await import('./runner.ts');
import { until } from './testuntil.ts';

process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));

test('Antigravity start failure (maxMessageTokens) retries automatically on the same session and succeeds', { timeout: 30_000 }, async () => {
  const t = store.createTask({
    prompt: 'release question',
    cwd: work,
    model: '',
    provider: 'antigravity',
    owner: 'sam',
    createdBy: { kind: 'person', person: 'sam' },
  });
  store.updateTask(t.id, { sessionId: 'agy-transient', sessionProvider: 'antigravity' });

  await send(t.id, 'how should we do the release?', 'continue', 'person', undefined, { person: 'sam' });

  await until('retry succeeded', () => {
    const task = store.getTask(t.id);
    const evs = store.getEvents(t.id);
    return !task?.busy && evs.some((e) => e.kind === 'assistant' && e.text.includes('Answered on retry.'));
  });

  const evs = store.getEvents(t.id);
  assert.ok(evs.some((e) => e.kind === 'status' && e.text.includes('Trying again (1/2)')));
  assert.deepEqual(evs.filter((e) => e.kind === 'error'), []);
  const prompts = fs.readFileSync(path.join(log, 'prompts-agy-transient'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { n: number; text: string });
  assert.equal(prompts.length, 2);
  assert.match(prompts[1].text, /maxMessageTokens must be positive, got 0/);
});

test('Antigravity start failure stops after 2 retries and surfaces a turn error', { timeout: 30_000 }, async () => {
  const t = store.createTask({
    prompt: 'persistent failure',
    cwd: work,
    model: '',
    provider: 'antigravity',
    owner: 'sam',
    createdBy: { kind: 'person', person: 'sam' },
  });
  store.updateTask(t.id, { sessionId: 'agy-persistent', sessionProvider: 'antigravity' });

  await send(t.id, 'still broken', 'continue', 'person', undefined, { person: 'sam' });

  await until('retries exhausted with error', () => {
    const task = store.getTask(t.id);
    return !task?.busy && task?.pending === 'error';
  });

  const evs = store.getEvents(t.id);
  assert.ok(evs.some((e) => e.kind === 'status' && e.text.includes('Trying again (1/2)')));
  assert.ok(evs.some((e) => e.kind === 'status' && e.text.includes('Trying again (2/2)')));
  assert.ok(evs.some((e) => e.kind === 'error' && e.text.includes('maxMessageTokens must be positive, got 0')));
  const prompts = fs.readFileSync(path.join(log, 'prompts-agy-persistent'), 'utf8').trim().split('\n');
  assert.equal(prompts.length, 3);
});
