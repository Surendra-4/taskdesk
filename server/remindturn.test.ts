// An agent's own wake-up in a real turn: the agent sets a reminder with a follow-up (task_action remind with text, or
// api POST /api/tasks/self/remind with a reply) and ends the turn with report_done, as the re-login run's prompt asks
// ("set a retry in an hour and end … POST /api/tasks/self/remind with {…} … End with report_done …"). The done report
// must not end that reminder (store.ts updateTask), or the agent is never woken; an error that ends the turn after it
// still does.
// Runs the real runner (settleTurn) against a fake sudo, a fake run-as wrapper and a fake Claude Code that calls the
// task's taskdesk tools in process, like questionturn.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { until } from './testuntil.ts';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-remindturn-'));
const data = path.join(dir, 'data');
const log = path.join(dir, 'log');
const work = path.join(dir, 'work');
for (const d of [data, log, work]) fs.mkdirSync(d);
process.env.TASKDESK_DATA = data;
process.env.HOME = dir;
process.env.TASKDESK_PEOPLE_HOME = log;
process.env.TASKDESK_MODE = 'server';
process.env.TASKDESK_ACCOUNT_USAGE = 'off';
process.env.TASKDESK_ACCOUNT_TEST_TOKEN = 'tok-test-123';
process.env.TASKDESK_ACCOUNT_TEST_EMAIL = 'team@example.com';
process.env.TASKDESK_ACCOUNT_TEST_SHARED = '*';
process.env.TASKDESK_JUDGE_TIMEOUT_MS = '800';
process.env.TASKDESK_PUSH = '0';
fs.writeFileSync(path.join(dir, 'sudo'), `#!/bin/bash\n[ "$1" = -n ] || exit 1\nshift\nexec "$@"\n`, { mode: 0o755 });

// Fake Claude Code: the first message names the scenario; the fake makes that scenario's tool calls one after another
// (each through the SDK's in-process taskdesk server), then ends the turn, or ends it with an error (SCENARIO-ERROR).
// A message that names a POST /api/tasks/self/remind call with its body (the re-login run's prompt) gets that very call.
const fake = path.join(dir, 'fake-claude.mjs');
fs.writeFileSync(
  fake,
  `import readline from 'node:readline';
import { createHash } from 'node:crypto';
const unit = process.env.FAKE_UNIT;
const judge = unit.startsWith('td-judge-');
const out = (m) => process.stdout.write(JSON.stringify(m) + '\\n');
const h = createHash('sha256').update(unit + Date.now()).digest('hex');
const sid = [h.slice(0, 8), h.slice(8, 12), '4' + h.slice(13, 16), '8' + h.slice(17, 20), h.slice(20, 32)].join('-');
let started = false;
const end = (error) => {
  if (!error) out({ type: 'assistant', message: { id: 'mz', type: 'message', role: 'assistant', model: 'x', content: [{ type: 'text', text: 'Done for now.' }], stop_reason: 'end_turn', usage: { input_tokens: 10, output_tokens: 5 } }, parent_tool_use_id: null, session_id: sid, uuid: 'u-mz' });
  out({ type: 'result', subtype: error ? 'error_max_turns' : 'success', is_error: !!error, ...(error ? {} : { result: 'Done for now.' }), session_id: sid, total_cost_usd: 0, duration_ms: 1, duration_api_ms: 1, num_turns: 1, usage: {}, modelUsage: {}, permission_denials: [], uuid: 'r1' });
  process.exit(0);
};
let calls = [], waiting = null, n = 0, error = false;
function next() {
  const c = calls.shift();
  if (!c) return end(error);
  n++;
  out({ type: 'assistant', message: { id: 'm' + n, type: 'message', role: 'assistant', model: 'x', content: [{ type: 'tool_use', id: 'tu' + n, name: 'mcp__taskdesk__' + c.name, input: c.args }], stop_reason: 'tool_use', usage: { input_tokens: 10, output_tokens: 5 } }, parent_tool_use_id: null, session_id: sid, uuid: 'u-m' + n });
  waiting = { id: 'c-' + n, tu: 'tu' + n };
  out({ type: 'control_request', request_id: waiting.id, request: { subtype: 'mcp_message', server_name: 'taskdesk', message: { jsonrpc: '2.0', id: 100 + n, method: 'tools/call', params: { name: c.name, arguments: c.args } } } });
}
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line);
  if (m.type === 'control_response' && waiting && m.response?.request_id === waiting.id) {
    out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: waiting.tu, content: 'ok' }] }, parent_tool_use_id: null, session_id: sid, uuid: 'tr' + n });
    waiting = null;
    return next();
  }
  if (m.type === 'control_request') return out({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: {} } });
  if (m.type !== 'user' || started) return;
  started = true;
  out({ type: 'system', subtype: 'init', session_id: sid, mcp_servers: [], tools: [], model: 'x', cwd: process.cwd(), permissionMode: 'bypassPermissions', apiKeySource: 'none', slash_commands: [], output_style: 'default', uuid: 'i-' + unit });
  if (judge) return;
  out({ ...m, session_id: sid, isReplay: true });
  const msg = JSON.stringify(m.message);
  const said = typeof m.message.content === 'string' ? m.message.content : m.message.content.map((c) => c.text ?? '').join('');
  const named = said.match(/POST \\/api\\/tasks\\/self\\/remind with (\\{[^}]*\\})/);
  const at = Date.now() + 3600000;
  const remind = { name: 'task_action', args: { action: 'remind', until: at, text: 'The computer was offline. Try the sign-in again.' } };
  const viaApi = { name: 'api', args: { method: 'POST', path: '/api/tasks/self/remind', body: { until: at, reply: 'Try the sign-in again.' } } };
  const bare = { name: 'task_action', args: { action: 'remind', until: at } };
  const done = { name: 'report_done', args: { summary: 'The computer is offline: I try again in an hour.' } };
  if (named) calls = [{ name: 'api', args: { method: 'POST', path: '/api/tasks/self/remind', body: JSON.parse(named[1]) } }, done];
  else if (msg.includes('SCENARIO-API')) calls = [viaApi, done];
  else if (msg.includes('SCENARIO-ERROR')) (calls = [remind, done]), (error = true);
  else if (msg.includes('SCENARIO-BARE')) calls = [bare, done];
  else calls = [remind, done]; // SCENARIO-TEXT
  next();
});
setInterval(() => {}, 1 << 30);
`,
);
fs.writeFileSync(
  path.join(dir, 'taskdesk-as'),
  `#!/bin/bash
L='${log}'
cmd=$1; shift
if [ "$cmd" = stop ]; then
  [ -f "$L/$1.pid" ] && kill -TERM "$(cat "$L/$1.pid")" 2>/dev/null
  exit 0
fi
user=$1 mode=$2 unit=$3; shift 3
n=0
while [ $# -gt 0 ] && [ "$1" != -- ]; do [ "$1" = --secrets ] && n=$2; shift; done
for ((i = 0; i < n; i++)); do IFS= read -r line; done
[ "$1" = -- ] && shift
export HOME='${dir}'
if [ "$1" = -c ] || [ "$1" = bash ]; then exec /bin/bash "$@"; fi
echo $$ > "$L/$unit.pid"
FAKE_UNIT=$unit exec '${process.execPath}' '${fake}'
`,
  { mode: 0o755 },
);
process.env.TASKDESK_RUNAS_SUDO = path.join(dir, 'sudo');
process.env.TASKDESK_RUNAS_WRAPPER = path.join(dir, 'taskdesk-as');
process.env.TASKDESK_CLAUDE = path.join(dir, 'taskdesk-as');

const person = { id: 'sam', name: 'Sam', logins: ['sam@example.com'], linuxUser: 'td-sam', admin: true, git: { name: 'sam', email: 'sam@example.com' }, gateway: { port: 1 }, accountOrder: [], allowAgentWake: 'notify' };
fs.writeFileSync(path.join(data, 'people.json'), JSON.stringify({ people: [person] }));
fs.writeFileSync(path.join(data, 'settings.json'), JSON.stringify({ name: 'Server' }));

const store = await import('./store.ts');
const { send, isRunning, fireReminders } = await import('./runner.ts');
const { viewOf } = await import('../web/view.ts');
const { requestRelogin } = await import('./relogin.ts');
const { saveSettings } = await import('./settings.ts');
// No "Report this error?" card: an open card ends a reminder by itself (syncAsking), and here only the result may.
saveSettings({ bugOffers: false }, 'sam');

const newTask = (title: string) => {
  const t = store.createTask({ prompt: 'p', cwd: work, model: 'opus', owner: 'sam', title, createdBy: { kind: 'person', person: 'sam' } });
  store.updateTask(t.id, { status: 'input', pending: 'done' });
  return t;
};
/** Sends the scenario's first message and waits until the turn is over (the result is in). */
async function turn(id: string, text: string, pending: 'done' | 'error') {
  await send(id, text, 'continue', 'system');
  await until(`the turn ends with pending ${pending}`, () => !isRunning(id) && !store.getTask(id)?.busy && store.getTask(id)?.pending === pending, 20_000, { poll: 50, detail: () => JSON.stringify(store.getTask(id)) });
  return store.getTask(id)!;
}
/** What fireReminders hands this task's agent when its reminder is due (nothing is sent for real). */
function dueMessages(taskId: string, at: number) {
  const sent: unknown[][] = [];
  fireReminders(at, (async (...a: unknown[]) => void sent.push(a)) as never);
  return sent.filter((a) => a[0] === taskId);
}

test("the agent's own wake-up with text survives its done report; when due, the agent goes on", async () => {
  const t = newTask('Wake-up with text');
  const before = Date.now();
  const after = await turn(t.id, 'SCENARIO-TEXT', 'done');
  assert.ok(after.remindAt && after.remindAt >= before + 3_590_000, 'the reminder stays');
  assert.deepEqual(after.remindThen, { reply: 'The computer was offline. Try the sign-in again.' });
  assert.equal(viewOf(after), 'reminders', 'the task waits in Later with its done card');
  const sent = dueMessages(t.id, after.remindAt!);
  assert.equal(sent.length, 1, 'when due, the agent goes on');
  assert.equal(sent[0][0], t.id);
  assert.match(String(sent[0][1]), /Try the sign-in again\.$/);
});

test('the same through api POST /api/tasks/self/remind with a reply', async () => {
  const t = newTask('Wake-up through api');
  const after = await turn(t.id, 'SCENARIO-API', 'done');
  assert.ok(after.remindAt);
  assert.deepEqual(after.remindThen, { reply: 'Try the sign-in again.' });
  assert.equal(viewOf(after), 'reminders');
});

test('an error that ends the turn after its done report ends the reminder: the task needs the person now', async () => {
  const t = newTask('Error after done');
  const after = await turn(t.id, 'SCENARIO-ERROR', 'error');
  assert.equal(after.remindAt, null);
  assert.equal(after.remindThen, undefined);
  assert.equal(viewOf(after), 'input');
  assert.equal(store.getEvents(t.id).some((e) => e.kind === 'ask' && !e.answered), false, 'no card did it: the error did');
});

test('a reminder without text only brings the task back: a done report still ends it (#101)', async () => {
  const t = newTask('Bare reminder');
  const after = await turn(t.id, 'SCENARIO-BARE', 'done');
  assert.equal(after.remindAt, null);
  assert.equal(viewOf(after), 'input');
});

test("the re-login run's retry, the very call its prompt names, survives its done report and fires when due", async () => {
  const id = requestRelogin({ id: 'acc1', email: 'team@example.com', owner: 'sam' }, (taskId, text) => send(taskId, text, 'continue', 'system'), { force: true, person: 'sam' })!;
  assert.ok(id);
  await until('the re-login run started', () => isRunning(id) || store.getTask(id)?.busy, 10_000, { poll: 50 });
  await until('the re-login run ended', () => !isRunning(id) && !store.getTask(id)?.busy && store.getTask(id)?.status === 'input', 20_000, { poll: 50 });
  const t = store.getTask(id)!;
  assert.equal(t.pending, 'done');
  assert.ok(t.remindAt && Math.abs(t.remindAt - (Date.now() + 3600_000)) < 120_000, 'the retry is set for an hour from now');
  assert.deepEqual(t.remindThen, { reply: 'Try the sign-in of team@example.com again' });
  const sent = dueMessages(id, t.remindAt!);
  assert.equal(sent.length, 1);
  assert.match(String(sent[0][1]), /Try the sign-in of team@example\.com again$/);
});
