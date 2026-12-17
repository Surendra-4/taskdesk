// Shared server, a turn that works (a long Bash call). The person sends a message with a file, then a short text right
// after it (the web and the phone apps send one after the other; the reply route answers before the message is
// delivered). deliver() (runner.ts) copies the message's files into the owner's home (uploadsForSession ->
// shareUploads, a process run as the owner) before it puts the message into the session; the text must wait for it,
// so the agent reads them in the order the chat shows (#276, #4216).
//
// Faked: sudo, the run-as wrapper (runs the real copy script with bash; `hold-upload` makes the copy wait until
// `release-upload` exists, like a big file or a busy server) and Claude Code (logs what it reads; a message that comes
// while its Bash call runs waits in its queue, logged "queued:", and is read when the call ends, in arrival order).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { until } from './testuntil.ts';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-uploadorder-'));
const data = path.join(dir, 'data');
const log = path.join(dir, 'log');
const work = path.join(dir, 'work');
for (const d of [path.join(data, 'events'), log, work]) fs.mkdirSync(d, { recursive: true });
for (const k of ['TASKDESK_SOCKET', 'TASKDESK_ADMIN_SOCKET', 'ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN']) delete process.env[k];
process.env.TASKDESK_DATA = data;
process.env.HOME = dir;
process.env.TASKDESK_PEOPLE_HOME = log;
process.env.TASKDESK_MODE = 'server';
process.env.TASKDESK_MOBILE = '0';
process.env.TASKDESK_CRASH_RETRIES = '0';
process.env.TASKDESK_ACCOUNT_USAGE = 'off';
process.env.TASKDESK_ACCOUNT_TEST_TOKEN = 'tok-test-123';
process.env.TASKDESK_ACCOUNT_TEST_EMAIL = 'team@example.com';
process.env.TASKDESK_ACCOUNT_TEST_SHARED = '*';
process.env.TASKDESK_JUDGE_TIMEOUT_MS = '500';
fs.writeFileSync(path.join(dir, 'sudo'), '#!/bin/bash\n[ "$1" = -n ] || exit 1\nshift\nexec "$@"\n', { mode: 0o755 });
const fakeClaude = path.join(dir, 'fake-claude.mjs');
fs.writeFileSync(
  fakeClaude,
  `import fs from 'node:fs';
import readline from 'node:readline';
const L = process.env.FAKE_LOG, unit = process.env.FAKE_UNIT;
const ev = (s) => fs.appendFileSync(L + '/' + unit + '.events', s.replace(/\\n/g, ' ') + '\\n');
const out = (m) => process.stdout.write(JSON.stringify(m) + '\\n');
const sid = 's-' + unit;
const msg = (role, content) => ({ type: role, message: { id: 'm-' + Math.random(), type: 'message', role, model: 'x', content, stop_reason: null, usage: {} }, parent_tool_use_id: null, session_id: sid, uuid: 'u-' + Math.random() });
const read = (m) => { out({ type: 'user', message: m.message, session_id: sid, parent_tool_use_id: null, uuid: m.uuid, isReplay: true }); ev('read:' + m.message.content); };
let busy = false;
const queued = [];
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line);
  if (m.type === 'control_request' && m.request?.subtype === 'initialize') out({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: { commands: [], models: [], account: {}, output_style: 'default', available_output_styles: [] } } });
  else if (m.type === 'control_request') out({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: {} } });
  else if (m.type === 'user' && busy) { queued.push(m); ev('queued:' + m.message.content); }
  else if (m.type === 'user') {
    busy = true;
    out({ type: 'system', subtype: 'init', session_id: sid, mcp_servers: [], tools: [], model: 'x', cwd: process.cwd(), permissionMode: 'bypassPermissions', apiKeySource: 'none', slash_commands: [], output_style: 'default', uuid: 'i-' + Math.random() });
    read(m);
    out(msg('assistant', [{ type: 'tool_use', id: 'tool-1', name: 'Bash', input: { command: 'npm test' } }]));
    const timer = setInterval(() => {
      if (!fs.existsSync(L + '/' + unit + '.release')) return;
      clearInterval(timer);
      out(msg('user', [{ type: 'tool_result', tool_use_id: 'tool-1', content: 'ok' }]));
      for (const q of queued.splice(0)) read(q);
      out(msg('assistant', [{ type: 'text', text: 'done' }]));
      busy = false;
      out({ type: 'result', subtype: 'success', is_error: false, duration_ms: 1, duration_api_ms: 1, num_turns: 1, result: 'done', session_id: sid, total_cost_usd: 0, usage: {}, uuid: 'r-' + Math.random() });
    }, 20);
  }
});
process.stdin.on('end', () => process.exit(0));
`,
);
fs.writeFileSync(
  path.join(dir, 'taskdesk-as'),
  `#!/bin/bash
L='${log}'
cmd=$1; shift
[ "$cmd" = start ] || exit 0
user=$1 mode=$2 unit=$3; shift 3
case "$unit" in td-judge-*) exit 0 ;; esac
n=0
while [ $# -gt 0 ] && [ "$1" != -- ]; do [ "$1" = --secrets ] && n=$2; shift; done
shift
for ((i = 0; i < n; i++)); do IFS= read -r _; done
if [ "$mode" = pty ]; then
  case "$unit" in td-up-*) if [ -e "$L/hold-upload" ]; then touch "$L/upload-held"; while [ ! -e "$L/release-upload" ]; do sleep 0.02; done; fi ;; esac
  exec bash "$@"
fi
FAKE_UNIT=$unit FAKE_LOG=$L exec '${process.execPath}' '${fakeClaude}'
`,
  { mode: 0o755 },
);
process.env.TASKDESK_RUNAS_SUDO = path.join(dir, 'sudo');
process.env.TASKDESK_RUNAS_WRAPPER = path.join(dir, 'taskdesk-as');
process.env.TASKDESK_CLAUDE = path.join(dir, 'taskdesk-as');
const person = (id: string, name: string) => ({ id, name, logins: [`${id}@example.com`], linuxUser: `td-${id}`, admin: true, git: { name, email: `${id}@example.com` }, gateway: { port: 1 }, accountOrder: [], allowAgentWake: 'notify' });
fs.writeFileSync(path.join(data, 'people.json'), JSON.stringify({ people: [person('sam', 'Sam'), person('tess', 'Tess')] }));
fs.writeFileSync(path.join(data, 'settings.json'), JSON.stringify({ name: 'Server' }));

const store = await import('./store.ts');
const { send, stop, isRunning } = await import('./runner.ts');
const { unitForTask } = await import('./runas.ts');
// After the imports: their own exit handlers (a last usage write) run before this one.
process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));
const SAM = { person: 'sam' };

const lines = (unit: string, kind: 'read' | 'queued') => {
  const f = path.join(log, `${unit}.events`);
  if (!fs.existsSync(f)) return [];
  return fs.readFileSync(f, 'utf8').split('\n').filter((l) => l.startsWith(`${kind}:`)).map((l) => l.slice(kind.length + 1));
};
/** A task of Sam whose agent works on its first message (a long Bash call). */
async function working() {
  const t = store.createTask({ prompt: 'p', cwd: work, model: 'opus', owner: 'sam', createdBy: { kind: 'person', person: 'sam' } });
  const unit = unitForTask(t.id);
  void send(t.id, 'Run the test suite', 'continue', 'person', undefined, SAM);
  await until('the agent works on the first message', () => lines(unit, 'read').length === 1);
  return { id: t.id as string, unit };
}
const upload = (name: string) => {
  const file = path.join(data, 'uploads', 'people', 'sam', name, 'error.png');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, 'png');
  return file;
};
const first = (texts: string[]) => texts.map((t) => (t.startsWith('Here is the error') ? 'Here is the error' : t));

test('a text sent right after a message with a file reaches the agent after it (the file copy takes a moment)', async () => {
  const { id, unit } = await working();
  const file = upload('d1');
  fs.writeFileSync(path.join(log, 'hold-upload'), '');
  void send(id, `Here is the error: ${file}`, 'continue', 'person', undefined, SAM);
  await until('the file is being copied to the owner', () => fs.existsSync(path.join(log, 'upload-held')));
  let textSent = false;
  const text = send(id, 'Fix this one first', 'continue', 'person', undefined, SAM).then(() => void (textSent = true));
  // The text waits behind the file message while its file is copied. Without that wait its send would be done by now:
  // a text without files reaches the session with no I/O after its chat row (uploadsForSession has nothing to copy),
  // so once the row is in the chat and the loop has turned once, an unordered send has settled.
  await until('the text is in the chat', () => store.getEvents(id).some((e: { kind: string; text?: string }) => e.kind === 'user' && e.text === 'Fix this one first'), 10_000, { poll: 1 });
  await new Promise((r) => setImmediate(r));
  assert.equal(textSent, false, 'the text reached the session while the file message was still being copied');
  assert.deepEqual(lines(unit, 'queued'), []);
  fs.writeFileSync(path.join(log, 'release-upload'), '');
  await text;
  await until('the file message is in the session', () => lines(unit, 'queued').length === 2);
  for (const f of ['hold-upload', 'upload-held', 'release-upload']) fs.rmSync(path.join(log, f), { force: true });
  fs.writeFileSync(path.join(log, `${unit}.release`), '');
  await until('the agent read both', () => lines(unit, 'read').length === 3);
  const chat = store.getEvents(id).flatMap((e) => (e.kind === 'user' ? [e.text] : []));
  const read = lines(unit, 'read').slice(1);
  console.log('chat order :', JSON.stringify(first(chat)));
  console.log('agent read :', JSON.stringify(first(read)));
  stop(id);
  await until('the turn ended', () => !isRunning(id));
  assert.deepEqual(first(read), ['Here is the error', 'Fix this one first']);
});

test('the same with no hold at all: the copy is a process run as the owner, the text needs none', async () => {
  const { id, unit } = await working();
  const file = upload('d2');
  void send(id, `Here is the error: ${file}`, 'continue', 'person', undefined, SAM);
  await until('the file message is in the chat', () => store.getEvents(id).some((e: { kind: string; text?: string }) => e.kind === 'user' && e.text?.startsWith('Here is the error')), 10_000, { poll: 1 });
  await send(id, 'Fix this one first', 'continue', 'person', undefined, SAM);
  await until('both are in the session', () => lines(unit, 'queued').length === 2);
  fs.writeFileSync(path.join(log, `${unit}.release`), '');
  await until('the agent read both', () => lines(unit, 'read').length === 3);
  const read = lines(unit, 'read').slice(1);
  console.log('agent read :', JSON.stringify(first(read)));
  stop(id);
  await until('the turn ended', () => !isRunning(id));
  assert.deepEqual(first(read), ['Here is the error', 'Fix this one first']);
});

test('exit', () => {
  // The runner keeps timers of its own (as in server/voicestop.test.ts).
  setTimeout(() => process.exit(0), 100);
});
