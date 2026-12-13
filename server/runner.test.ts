// The runner in multiplayer against a fake sudo and a fake run-as wrapper (no root, no systemd, no Claude Code):
// a turn runs as the task's owner in the task's unit, the token goes in on stdin (never argv), the account is
// recorded, a teammate's reply is labelled, per-person settings and places, the agent tools in process, and the
// single-user paths (normalized 'bob' events, LOCAL_CTX) stay as they were.
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import { until } from './testuntil.ts';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-runner-'));
const data = path.join(dir, 'data');
const log = path.join(dir, 'log');
const work = path.join(dir, 'work');
for (const d of [data, log, work]) fs.mkdirSync(d);
// Keys exported in the shell that runs the tests would go along as the session's secrets (runas.ts SECRET_KEYS).
for (const k of ['GH_TOKEN', 'ANTHROPIC_API_KEY', 'CODEX_API_KEY']) delete process.env[k];
process.env.TASKDESK_DATA = data;
process.env.HOME = dir; // the service user's ~/.claude (old sessions)
process.env.TASKDESK_PEOPLE_HOME = log;
process.env.TASKDESK_MODE = 'server';
process.env.TASKDESK_CRASH_RETRIES = '0'; // the fake Claude Code exits with a bare code 1: show the error at once
process.env.TASKDESK_ACCOUNT_USAGE = 'off'; // no checks against Claude with the fake tokens
process.env.TASKDESK_ACCOUNT_TEST_TOKEN = 'tok-test-123';
process.env.TASKDESK_ACCOUNT_TEST_EMAIL = 'team@example.com';
process.env.TASKDESK_ACCOUNT_TEST_SHARED = '*';
// Kim's own account, whose organization turned Claude Code off: the fake Claude Code says so and exits.
process.env.TASKDESK_ACCOUNT_XORG_TOKEN = 'tok-xorg-456';
process.env.TASKDESK_ACCOUNT_XORG_EMAIL = 'kim.org@example.com';
process.env.TASKDESK_ACCOUNT_XORG_OWNER = 'kim';
fs.writeFileSync(path.join(dir, 'sudo'), `#!/bin/bash\n[ "$1" = -n ] || exit 1\nshift\nexec "$@"\n`, { mode: 0o755 });
// The wrapper: records the command line and the secrets of each start, then fails like a missing Claude Code.
fs.writeFileSync(
  path.join(dir, 'taskdesk-as'),
  `#!/bin/bash
L="$(dirname "$0")/log"
cmd=$1; shift
if [ "$cmd" = stop ]; then echo "$*" >> "$L/stop"; exit 0; fi
user=$1 mode=$2 unit=$3; shift 3
# incognito-put (the box modes: runas.ts reads this file to see that the wrapper has them)
if [ "$mode" = incognito-put ]; then
  while [ "$1" != -- ]; do shift; done; shift
  mkdir -p "$L/box"; exec cat > "$L/box/$1"
fi
if [ "$mode" = pty ]; then
  while [ "$1" != -- ]; do shift; done; shift
  mkdir -p "$L/$user"; HOME="$L/$user" exec /bin/bash "$@"
fi
if [ "$mode" = codex ]; then
  case "$*" in *"login status") echo "Logged in using ChatGPT"; exit 0;; esac
  # A Codex turn that works until the test lets it go (hang-codex): each start is counted.
  if [ -e "$L/hang-codex" ]; then
    echo "$unit" >> "$L/codex-starts"
    while [ ! -e "$L/release-codex" ]; do sleep 0.05; done
    exit 1
  fi
fi
printf '%s\\n' "$user" "$mode" "$unit" "$@" > "$L/$unit.args"
n=0
while [ $# -gt 0 ] && [ "$1" != -- ]; do [ "$1" = --secrets ] && n=$2; shift; done
: > "$L/$unit.secrets"
for ((i = 0; i < n; i++)); do IFS= read -r line; echo "$line" >> "$L/$unit.secrets"; done
if [ "$mode" = kit ] && [ "$2" = codex-usage ]; then
  shift
  HOME="$L/$user" CODEX_HOME="$L/$user/.codex" exec '${process.execPath}' '${path.resolve(import.meta.dirname, '../kit/bin/taskdesk')}' "$@"
fi
if [ "$mode" = codex ] && [ "$2" = app-server ] && [ -f "$L/$user/app-server.cjs" ]; then
  exec '${process.execPath}' "$L/$user/app-server.cjs"
fi
if [ "$mode" = codex ] && [ -f "$L/$unit.events" ]; then
  cat > /dev/null
  mv "$L/$unit.next-app-server" "$L/$user/app-server.cjs"
  cat "$L/$unit.events"
  exit 0
fi
if grep -q tok-xorg "$L/$unit.secrets"; then
  echo "$unit" >> "$L/xorg-runs"
  echo '{"type":"assistant","message":{"id":"m1","type":"message","role":"assistant","model":"x","content":[{"type":"text","text":"Your organization has disabled Claude subscription access for Claude Code · Use an Anthropic API key instead, or ask your admin to enable access"}],"stop_reason":null,"usage":{}},"parent_tool_use_id":null,"session_id":"s1","uuid":"u1"}'
  exit 1
fi
if [ -e "$L/busy-$unit" ]; then
  echo "Failed to start transient service unit: Unit $unit.service was already loaded or has a fragment file." >&2
  exit 1
fi
# What the session was told (a test that needs it): the SDK's stream on stdin, until it closes or a second passes.
[ -e "$L/read-stdin" ] && timeout 1 cat >> "$L/$unit.stdin"
echo "no claude here" >&2
exit 1
`,
  { mode: 0o755 },
);
process.env.TASKDESK_RUNAS_SUDO = path.join(dir, 'sudo');
process.env.TASKDESK_RUNAS_WRAPPER = path.join(dir, 'taskdesk-as');
process.env.TASKDESK_CLAUDE = path.join(dir, 'taskdesk-as');

const person = (id: string, name: string, admin: boolean) => ({ id, name, logins: [`${id}@example.com`], linuxUser: `td-${id}`, admin, git: { name, email: `${id}@example.com` }, gateway: { port: 1 }, accountOrder: [], allowAgentWake: 'notify' });
fs.writeFileSync(path.join(data, 'people.json'), JSON.stringify({ people: [person('sam', 'Sam', true), person('kim', 'Kim', false)] }));
fs.writeFileSync(path.join(data, 'settings.json'), JSON.stringify({ name: 'Server' }));

const store = await import('./store.ts');
const { send, stop } = await import('./runner.ts');
const { unitForTask } = await import('./runas.ts');
const settings = await import('./settings.ts');
const places = await import('./places.ts');
const { agentCtx, callApi, ownerName, taskdeskTools } = await import('./tools.ts');

// Removed at exit: the store may still write its files after the last test. A turn's fake CLI can still be writing then
// (seen on a Mac), and a temp folder left behind must not fail the file.
process.on('exit', () => {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {}
});

const ownTask = (owner: string) => store.createTask({ prompt: 'p', cwd: work, model: 'opus', owner, createdBy: { kind: 'person', person: owner } });

test('a turn runs as the owner in the task unit; the token goes on stdin; the account is recorded', async () => {
  const task = ownTask('sam');
  await send(task.id, 'hello', 'continue', 'person', undefined, { person: 'sam' });
  const unit = unitForTask(task.id);
  const args = fs.readFileSync(path.join(log, `${unit}.args`), 'utf8').split('\n');
  assert.deepEqual(args.slice(0, 3), ['td-sam', 'claude', unit]);
  assert.ok(args.includes('--cwd') && args.includes(work));
  assert.ok(!args.join(' ').includes('tok-test-123'), 'no token in argv');
  assert.equal(fs.readFileSync(path.join(log, `${unit}.secrets`), 'utf8'), 'CLAUDE_CODE_OAUTH_TOKEN=tok-test-123\n');
  const t = store.getTask(task.id)!;
  assert.equal(t.account, 'test', 'the id of the account in the registry (from TASKDESK_ACCOUNT_TEST_TOKEN)');
  assert.equal(t.pending, 'error', 'the fake Claude Code fails: the task shows the error');
  const ev = store.getEvents(task.id).find((e) => e.kind === 'user');
  assert.ok(ev?.kind === 'user' && ev.by === 'person' && ev.person === 'sam');
});

test('a unit still running from before (its name is taken) is stopped, so the next start gets a free unit', async () => {
  const task = ownTask('sam');
  const unit = unitForTask(task.id);
  fs.writeFileSync(path.join(log, `busy-${unit}`), '');
  const before = fs.existsSync(path.join(log, 'stop')) ? fs.readFileSync(path.join(log, 'stop'), 'utf8') : '';
  await send(task.id, 'hello', 'continue', 'person', undefined, { person: 'sam' });
  const stops = () => (fs.existsSync(path.join(log, 'stop')) ? fs.readFileSync(path.join(log, 'stop'), 'utf8') : '').slice(before.length).split('\n');
  for (let i = 0; i < 100 && !stops().includes(unit); i++) await new Promise((r) => setTimeout(r, 20));
  assert.ok(stops().includes(unit), 'the busy unit was stopped');
  fs.rmSync(path.join(log, `busy-${unit}`));
  if (!before) fs.rmSync(path.join(log, 'stop'), { force: true }); // later tests count the stops from none
});

test('a teammate replies: the event names them, the turn still runs as the owner', async () => {
  const task = ownTask('sam');
  await settings.asPerson('kim', () => send(task.id, 'from kim', 'continue', 'person'));
  const ev = store.getEvents(task.id).find((e) => e.kind === 'user');
  assert.ok(ev?.kind === 'user' && ev.by === 'person' && ev.person === 'kim');
  assert.equal(fs.readFileSync(path.join(log, `${unitForTask(task.id)}.args`), 'utf8').split('\n')[0], 'td-sam');
});

test('a task without an owner does not run', async () => {
  const task = store.createTask({ prompt: 'p', cwd: work, model: 'opus' });
  await send(task.id, 'hi', 'continue');
  assert.ok(!fs.existsSync(path.join(log, `${unitForTask(task.id)}.args`)));
  const err = store.getEvents(task.id).find((e) => e.kind === 'error');
  assert.ok(err?.kind === 'error' && /no owner/.test(err.text));
});

test('an account its organization turned off is skipped: the task goes on with the next account and the list says why', async () => {
  const accounts = await import('./accounts.ts');
  const kimCtx = { person: 'kim', actor: { kind: 'person' as const, person: 'kim' } };
  const task = ownTask('kim');
  await send(task.id, 'hello', 'continue', 'person', undefined, { person: 'kim' });
  assert.equal(fs.readFileSync(path.join(log, 'xorg-runs'), 'utf8').trim().split('\n').length, 1, 'the blocked account ran once');
  const t = store.getTask(task.id)!;
  assert.equal(t.account, 'test', 'the second turn ran on the next account of Kim\'s order');
  const evs = store.getEvents(task.id);
  const sw = evs.find((e) => e.kind === 'activity' && e.act === 'account');
  assert.ok(sw?.kind === 'activity');
  assert.equal(sw.text, 'Account switched from kim.org@example.com to team@example.com: Your organization has disabled Claude subscription access for Claude Code');
  assert.equal(t.pending, 'error', 'the next account\'s turn fails like any other turn here (no Claude Code): a task error, no account problem');
  let list = await accounts.listAccountsFor(kimCtx);
  const xorg = list.find((a) => a.id === 'xorg')!;
  assert.equal(xorg.problem, 'Your organization has disabled Claude subscription access for Claude Code');
  assert.equal(xorg.active, false, 'Kim\'s new tasks skip it');
  assert.equal(list.find((a) => a.id === 'test')!.problem, null, 'a task error does not mark the account');

  // Skipped from now on: a new turn goes straight to the next account.
  await send(task.id, 'again', 'continue', 'person', undefined, { person: 'kim' });
  assert.equal(fs.readFileSync(path.join(log, 'xorg-runs'), 'utf8').trim().split('\n').length, 1, 'no second try on the blocked account');

  // Its owner checks it again: tried on the next turn (and blocked again, since it still fails).
  accounts.checkAccountAgain(kimCtx, 'xorg');
  list = await accounts.listAccountsFor(kimCtx);
  assert.equal(list.find((a) => a.id === 'xorg')!.problem, null);
  // Another person's agent may not; the agent of sam's own task acts for sam (agents do every app action without a click).
  assert.throws(() => accounts.checkAccountAgain({ person: 'sam', actor: { kind: 'agent' as const, taskId: 'x', person: 'kim' } }, 'xorg'), /signed-in person/);

  // A turn that works clears the mark.
  accounts.accountProblemHit('xorg', { reason: 'Your organization has disabled Claude subscription access for Claude Code', auth: false }, 'kim');
  assert.notEqual((await accounts.listAccountsFor(kimCtx)).find((a) => a.id === 'xorg')!.problem, null);
  accounts.accountWorked('xorg');
  assert.equal((await accounts.listAccountsFor(kimCtx)).find((a) => a.id === 'xorg')!.problem, null);
});

test('other providers are refused in multiplayer', async () => {
  const task = store.createTask({ prompt: 'p', cwd: work, model: 'x', provider: 'openrouter', owner: 'sam' });
  await send(task.id, 'hi', 'continue');
  // The provider is not configured here, so it is the removed-provider error; either way nothing ran.
  assert.ok(!fs.existsSync(path.join(log, `${unitForTask(task.id)}.args`)));
  assert.equal(store.getTask(task.id)!.pending, 'limit');
  store.deleteTask(task.id);
});

test('a removed provider waits with a hint instead of an error (#1369)', async () => {
  const task = store.createTask({ prompt: 'p', cwd: work, model: 'x', provider: 'gone-provider', owner: 'sam' });
  await send(task.id, 'hi', 'continue');
  assert.ok(!fs.existsSync(path.join(log, `${unitForTask(task.id)}.args`)), 'nothing ran');
  const t = store.getTask(task.id)!;
  assert.equal(t.status, 'input');
  assert.equal(t.pending, 'limit', 'waiting, not Error');
  const evs = store.getEvents(task.id);
  const hint = evs.find((e) => e.kind === 'status');
  assert.ok(hint?.kind === 'status' && /was removed/.test(hint.text) && /Pick another model/.test(hint.text), 'plain hint as the status line');
  assert.ok(!evs.some((e) => e.kind === 'error'), 'no red error line');
  assert.ok(!evs.some((e) => e.kind === 'ask' && e.proposal?.kind === 'bug'), 'no bug-report card for a setup state');
  store.deleteTask(task.id);
});

test('a shared server: OpenRouter and Codex run as the owner with their own key as a secret', async () => {
  fs.writeFileSync(path.join(data, 'providers.json'), JSON.stringify([
    { id: 'or-test', kind: 'openrouter', name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api', key: 'OPENROUTER_API_KEY', models: ['z-ai/glm-5.4'] },
    { id: 'codex-test', kind: 'codex', name: 'OpenAI Codex', key: 'OPENAI_API_KEY', models: [''] },
  ]));
  const { writeProviderKey } = await import('./tokenstore.ts');
  const before = process.env.TASKDESK_SECRETS_DIR;
  process.env.TASKDESK_SECRETS_DIR = path.join(dir, 'secrets');
  writeProviderKey('sam', 'OPENROUTER_API_KEY', 'or-sam-secret');
  writeProviderKey('sam', 'OPENAI_API_KEY', 'oa-sam-secret');
  process.env.TASKDESK_CODEX_SYSTEM_CHECK = process.execPath;
  try {
    const or = store.createTask({ prompt: 'p', cwd: work, model: 'z-ai/glm-5.4', provider: 'or-test', owner: 'sam', createdBy: { kind: 'person', person: 'sam' } });
    await send(or.id, 'hi', 'continue');
    const unit = unitForTask(or.id);
    const args = fs.readFileSync(path.join(log, `${unit}.args`), 'utf8');
    assert.match(args, /ANTHROPIC_BASE_URL.*openrouter\.ai/, 'the endpoint goes in through the settings');
    assert.ok(!args.includes('or-sam-secret'), 'the key is never in argv');
    assert.match(fs.readFileSync(path.join(log, `${unit}.secrets`), 'utf8'), /^ANTHROPIC_API_KEY=or-sam-secret$/m);
    assert.doesNotMatch(fs.readFileSync(path.join(log, `${unit}.secrets`), 'utf8'), /CLAUDE_CODE_OAUTH_TOKEN/, 'no Claude token for another provider');

    const cx = store.createTask({ prompt: 'p', cwd: work, model: '', provider: 'codex-test', owner: 'sam', createdBy: { kind: 'person', person: 'sam' } });
    await send(cx.id, 'hi', 'continue');
    // The Codex SDK started codexas.ts, which ran the CLI through the wrapper as sam (mode codex, the task's unit).
    const cxUnit = unitForTask(cx.id);
    const cxArgs = fs.readFileSync(path.join(log, `${cxUnit}.args`), 'utf8').split('\n');
    assert.deepEqual(cxArgs.slice(0, 3), ['td-sam', 'codex', cxUnit]);
    assert.ok(cxArgs.slice(cxArgs.indexOf('--')).includes('exec'), 'codex exec after --');
    assert.match(fs.readFileSync(path.join(log, `${cxUnit}.secrets`), 'utf8'), /^CODEX_API_KEY=oa-sam-secret$/m, 'only sam\'s own key, on stdin');
    assert.ok(!cxArgs.join(' ').includes('oa-sam-secret'), 'the key is never in argv');
    // Nothing private in argv (every local user can read it): the connector token travels as a secret, the
    // instructions in the first message on stdin.
    const { mcpTokenFor } = await import('./authz.ts');
    assert.ok(!cxArgs.join(' ').includes(mcpTokenFor(cx.id)), 'the task token is never in argv');
    assert.match(fs.readFileSync(path.join(log, `${cxUnit}.secrets`), 'utf8'), /^TASKDESK_MCP_TOKEN=/m);
    assert.ok(!cxArgs.some((a) => a.startsWith('developer_instructions')), 'no instructions in argv');
    assert.ok(cxArgs.some((a) => /env_http_headers/.test(a)), 'the token header comes from the env');
  } finally {
    fs.rmSync(path.join(data, 'providers.json'), { force: true });
    delete process.env.TASKDESK_CODEX_SYSTEM_CHECK;
    if (before === undefined) delete process.env.TASKDESK_SECRETS_DIR;
    else process.env.TASKDESK_SECRETS_DIR = before;
  }
});

test('a reply while a Codex turn works waits for the next turn: no second session next to the running one', { timeout: 30_000 }, async () => {
  fs.writeFileSync(path.join(data, 'providers.json'), JSON.stringify([{ id: 'codex-busy', kind: 'codex', name: 'OpenAI Codex', key: 'OPENAI_API_KEY', models: [''] }]));
  const { writeProviderKey } = await import('./tokenstore.ts');
  const before = process.env.TASKDESK_SECRETS_DIR;
  process.env.TASKDESK_SECRETS_DIR = path.join(dir, 'secrets');
  writeProviderKey('sam', 'OPENAI_API_KEY', 'oa-sam-secret');
  process.env.TASKDESK_CODEX_SYSTEM_CHECK = process.execPath;
  fs.writeFileSync(path.join(log, 'hang-codex'), '');
  const starts = () => (fs.existsSync(path.join(log, 'codex-starts')) ? fs.readFileSync(path.join(log, 'codex-starts'), 'utf8').trim().split('\n') : []);
  try {
    const cx = store.createTask({ prompt: 'p', cwd: work, model: '', provider: 'codex-busy', owner: 'sam', createdBy: { kind: 'person', person: 'sam' } });
    const first = send(cx.id, 'first', 'continue');
    for (let i = 0; i < 200 && !starts().length; i++) await new Promise((r) => setTimeout(r, 25));
    assert.equal(starts().length, 1, 'the first turn runs');
    await send(cx.id, 'second, while it works', 'continue', 'person', undefined, { person: 'sam' });
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(starts().length, 1, 'no second turn while the first one works');
    assert.ok(!fs.existsSync(path.join(log, 'stop')) || !fs.readFileSync(path.join(log, 'stop'), 'utf8').includes(unitForTask(cx.id)), 'the running turn was not stopped');
    // Switching the task's provider to Claude mid-turn must not fool deliver() into starting a second turn
    // alongside the running Codex turn when a phone approval or reply arrives.
    store.updateTask(cx.id, { provider: undefined });
    await send(cx.id, '[Taskdesk: Sam approved read only access to google-x. Call its tools again now.]', 'continue', 'system');
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(starts().length, 1, 'no second turn after provider switch while Codex still works');
    assert.ok(!fs.existsSync(path.join(log, 'stop')) || !fs.readFileSync(path.join(log, 'stop'), 'utf8').includes(unitForTask(cx.id)), 'the running Codex turn was still not stopped');
    store.updateTask(cx.id, { provider: 'codex-busy' });
    fs.writeFileSync(path.join(log, 'release-codex'), '');
    await first;
  } finally {
    fs.writeFileSync(path.join(log, 'release-codex'), '');
    for (const f of ['hang-codex', 'codex-starts']) fs.rmSync(path.join(log, f), { force: true });
    fs.rmSync(path.join(data, 'providers.json'), { force: true });
    delete process.env.TASKDESK_CODEX_SYSTEM_CHECK;
    if (before === undefined) delete process.env.TASKDESK_SECRETS_DIR;
    else process.env.TASKDESK_SECRETS_DIR = before;
  }
});

test('Codex records each model response for the task owner, including on resume', async (t) => {
  const { loadRows } = await import('./usagelog.ts');
  const provider = { id: 'codex-usage', kind: 'codex', name: 'Codex', models: [''] };
  const providersFile = path.join(data, 'providers.json');
  const previousProviders = fs.existsSync(providersFile) ? fs.readFileSync(providersFile) : undefined;
  fs.writeFileSync(providersFile, JSON.stringify([provider]));
  t.after(() => previousProviders ? fs.writeFileSync(providersFile, previousProviders) : fs.rmSync(providersFile, { force: true }));
  const previousCheck = process.env.TASKDESK_CODEX_SYSTEM_CHECK;
  process.env.TASKDESK_CODEX_SYSTEM_CHECK = process.execPath;
  t.after(() => {
    if (previousCheck === undefined) delete process.env.TASKDESK_CODEX_SYSTEM_CHECK;
    else process.env.TASKDESK_CODEX_SYSTEM_CHECK = previousCheck;
  });
  // Closing each app-server stops its unit asynchronously. Give those stops their own wrapper log.
  const fixture = fs.mkdtempSync(path.join(dir, 'codex-usage-'));
  const log = path.join(fixture, 'log');
  fs.mkdirSync(log);
  const previousWrapper = process.env.TASKDESK_RUNAS_WRAPPER!;
  const wrapper = path.join(fixture, 'taskdesk-as');
  fs.copyFileSync(previousWrapper, wrapper);
  process.env.TASKDESK_RUNAS_WRAPPER = wrapper;
  t.after(() => { process.env.TASKDESK_RUNAS_WRAPPER = previousWrapper; });

  const task = store.createTask({ prompt: 'p', cwd: work, model: '', provider: provider.id, owner: 'sam' });
  const threadId = randomUUID();
  const home = path.join(log, 'td-sam');
  const sessionDir = path.join(home, '.codex', 'sessions', '2026', '01', '01');
  fs.mkdirSync(sessionDir, { recursive: true });
  const file = path.join(sessionDir, `rollout-2026-01-01T10-00-00-${threadId}.jsonl`);
  const started = Date.now();
  const turns = [[['gpt-test', 100, 30, 5, 8], ['gpt-small', 20, 0, 0, 2]], [['gpt-test', 60, 20, 0, 4]]] as const;
  let input = 0, cached = 0, written = 0, output = 0;
  for (const responses of turns) {
    const turnId = randomUUID();
    for (const [model, input_tokens, cached_input_tokens, cache_write_input_tokens, output_tokens] of responses) {
      input += input_tokens;
      cached += cached_input_tokens;
      written += cache_write_input_tokens;
      output += output_tokens;
      const usage = { input_tokens, cached_input_tokens, cache_write_input_tokens, output_tokens, reasoning_output_tokens: 1, total_tokens: input_tokens + output_tokens };
      const payload = { thread_id: threadId, turn_id: turnId, response_id: randomUUID(), model, usage };
      fs.appendFileSync(file, JSON.stringify({ timestamp: new Date().toISOString(), type: 'token_usage_record', payload }) + '\n');
    }
    fs.writeFileSync(path.join(log, `${unitForTask(task.id)}.next-app-server`), `
      const reply = (data) => console.log(JSON.stringify(data));
      require('node:readline').createInterface({input: process.stdin}).on('line', line => {
        const {id, method, params} = JSON.parse(line);
        if (method === 'initialize') reply({id, result: {}});
        if (params?.threadId !== ${JSON.stringify(threadId)}) return;
        if (method === 'thread/resume') {
          reply({id, result: {thread: {id: params.threadId, path: ${JSON.stringify(file)}}}});
          reply({method: 'thread/tokenUsage/updated', params: {threadId: params.threadId, tokenUsage: {last: {totalTokens: 10}, modelContextWindow: 100}}});
        }
        if (method === 'thread/turns/list') reply({id, result: {data: [{id: ${JSON.stringify(turnId)}, status: 'completed'}]}});
      });
    `);
    // Codex exec prints cumulative thread totals, so these cannot stand in for individual responses.
    const events = [
      { type: 'thread.started', thread_id: threadId },
      { type: 'turn.started' },
      { type: 'item.completed', item: { type: 'agent_message', id: 'i1', text: 'Done' } },
      { type: 'turn.completed', usage: { input_tokens: input, cached_input_tokens: cached, cache_write_input_tokens: written, output_tokens: output, reasoning_output_tokens: 1 } },
    ];
    fs.writeFileSync(path.join(log, `${unitForTask(task.id)}.events`), events.map(e => JSON.stringify(e)).join('\n') + '\n');
    await send(task.id, 'hello', 'wait');
    assert.equal(store.getTask(task.id)?.sessionId, threadId);
  }
  const rows = loadRows(started).filter(r => r.task === task.id);
  assert.deepEqual(rows.map(r => [r.p, r.k, r.v, r.m, r.i, r.cr, r.cw, r.o]), [
    ['sam', 'task', 'codex', 'gpt-test', 65, 30, 5, 8],
    ['sam', 'task', 'codex', 'gpt-small', 20, 0, 0, 2],
    ['sam', 'task', 'codex', 'gpt-test', 40, 20, 0, 4],
  ]);
});

test('Send now works on non-Claude engines: stops the running step and delivers the queued message at once', { timeout: 30_000 }, async () => {
  const { sendNow } = await import('./runner.ts');
  fs.writeFileSync(path.join(data, 'providers.json'), JSON.stringify([{ id: 'codex-sendnow', kind: 'codex', name: 'OpenAI Codex', key: 'OPENAI_API_KEY', models: [''] }]));
  const { writeProviderKey } = await import('./tokenstore.ts');
  const before = process.env.TASKDESK_SECRETS_DIR;
  process.env.TASKDESK_SECRETS_DIR = path.join(dir, 'secrets');
  writeProviderKey('sam', 'OPENAI_API_KEY', 'oa-sam-secret');
  process.env.TASKDESK_CODEX_SYSTEM_CHECK = process.execPath;
  fs.writeFileSync(path.join(log, 'hang-codex'), '');
  fs.rmSync(path.join(log, 'release-codex'), { force: true });
  const starts = () => (fs.existsSync(path.join(log, 'codex-starts')) ? fs.readFileSync(path.join(log, 'codex-starts'), 'utf8').trim().split('\n') : []);
  try {
    const cx = store.createTask({ prompt: 'p', cwd: work, model: '', provider: 'codex-sendnow', owner: 'sam', createdBy: { kind: 'person', person: 'sam' } });
    const first = send(cx.id, 'first', 'continue');
    await until('the first Codex turn started', () => starts().length);
    assert.equal(starts().length, 1);
    await send(cx.id, 'urgent message', 'continue', 'person', undefined, { person: 'sam' });
    const queuedEv = store.getEvents(cx.id).find((e) => e.kind === 'user' && e.text === 'urgent message');
    assert.ok(queuedEv && queuedEv.kind === 'user' && queuedEv.queued, 'message is queued while non-Claude engine runs');
    // Allow the next turn to finish once the current step is aborted.
    fs.writeFileSync(path.join(log, 'release-codex'), '');
    await sendNow(cx.id, queuedEv.id);
    await first;
    assert.ok(starts().length >= 2, 'Send now immediately started the next turn on the non-Claude engine');
    const afterEv = store.getEvents(cx.id).find((e) => e.id === queuedEv.id);
    assert.ok(afterEv && afterEv.kind === 'user' && !afterEv.queued, 'sent-now message is no longer queued');
    assert.ok(store.getEvents(cx.id).some((e) => e.kind === 'activity' && e.text.includes('Sent now')), 'activity row recorded');
  } finally {
    fs.writeFileSync(path.join(log, 'release-codex'), '');
    for (const f of ['hang-codex', 'codex-starts']) fs.rmSync(path.join(log, f), { force: true });
    fs.rmSync(path.join(data, 'providers.json'), { force: true });
    delete process.env.TASKDESK_CODEX_SYSTEM_CHECK;
    if (before === undefined) delete process.env.TASKDESK_SECRETS_DIR;
    else process.env.TASKDESK_SECRETS_DIR = before;
  }
});

test('answering a card while a non-Claude engine is still finishing its post-card turn hands off immediately without queuing', { timeout: 30_000 }, async () => {
  fs.writeFileSync(path.join(data, 'providers.json'), JSON.stringify([{ id: 'codex-card', kind: 'codex', name: 'OpenAI Codex', key: 'OPENAI_API_KEY', models: [''] }]));
  const { writeProviderKey } = await import('./tokenstore.ts');
  const before = process.env.TASKDESK_SECRETS_DIR;
  process.env.TASKDESK_SECRETS_DIR = path.join(dir, 'secrets');
  writeProviderKey('sam', 'OPENAI_API_KEY', 'oa-sam-secret');
  process.env.TASKDESK_CODEX_SYSTEM_CHECK = process.execPath;
  fs.writeFileSync(path.join(log, 'hang-codex'), '');
  fs.rmSync(path.join(log, 'release-codex'), { force: true });
  const starts = () => (fs.existsSync(path.join(log, 'codex-starts')) ? fs.readFileSync(path.join(log, 'codex-starts'), 'utf8').trim().split('\n') : []);
  try {
    const cx = store.createTask({ prompt: 'p', cwd: work, model: '', provider: 'codex-card', owner: 'sam', createdBy: { kind: 'person', person: 'sam' } });
    const first = send(cx.id, 'first', 'continue');
    await until('the first Codex turn started', () => starts().length);
    assert.equal(starts().length, 1);
    // Simulate a card shown by the running turn before the agent finishes its closing step.
    const ask = store.addEvent(cx.id, { kind: 'ask', question: 'Coffee or tea?', options: [{ label: 'Coffee' }, { label: 'Tea' }], links: [], commands: [] });
    fs.writeFileSync(path.join(log, 'release-codex'), '');
    await send(cx.id, 'Coffee', 'continue', 'person', ask.id, { person: 'sam' });
    const answerEv = store.getEvents(cx.id).find((e) => e.kind === 'user' && e.text === 'Coffee');
    assert.ok(answerEv && answerEv.kind === 'user' && !answerEv.queued, 'card answer is not left queued');
    await first;
    assert.ok(starts().length >= 2, 'post-card turn handed off immediately to the next turn');
  } finally {
    fs.writeFileSync(path.join(log, 'release-codex'), '');
    for (const f of ['hang-codex', 'codex-starts']) fs.rmSync(path.join(log, f), { force: true });
    fs.rmSync(path.join(data, 'providers.json'), { force: true });
    delete process.env.TASKDESK_CODEX_SYSTEM_CHECK;
    if (before === undefined) delete process.env.TASKDESK_SECRETS_DIR;
    else process.env.TASKDESK_SECRETS_DIR = before;
  }
});

test('rewindPreview and rewind work on Antigravity (conversation rewind via session reset)', async () => {
  const { rewindPreview, rewind } = await import('./runner.ts');
  fs.writeFileSync(path.join(data, 'providers.json'), JSON.stringify([{ id: 'agy-rw', kind: 'antigravity', name: 'Google Antigravity', models: [''] }]));
  try {
    const t = store.createTask({ prompt: 'p', cwd: work, model: '', provider: 'agy-rw', owner: 'sam', createdBy: { kind: 'person', person: 'sam' } });
    store.updateTask(t.id, { sessionId: 'agy-sess-1', sessionProvider: 'agy-rw' });
    const m1 = store.addEvent(t.id, { kind: 'user', text: 'first question', by: 'person', mode: 'continue' });
    store.addEvent(t.id, { kind: 'assistant', text: 'first answer' });
    const m2 = store.addEvent(t.id, { kind: 'user', text: 'second question', by: 'person', mode: 'continue' });
    store.addEvent(t.id, { kind: 'assistant', text: 'second answer' });
    const prev = await rewindPreview(t.id, m2.id);
    assert.equal(prev.conversation.ok, true);
    assert.equal(prev.files.canRewind, false);
    const res = await rewind(t.id, m2.id, { code: false, conversation: true });
    assert.equal(res.text, 'second question');
    const evs = store.getEvents(t.id);
    assert.ok(evs.some((e) => e.id === m1.id), 'earlier message stays visible');
    assert.ok(!evs.some((e) => e.id === m2.id), 'rewound message is hidden');
    assert.equal(store.getTask(t.id)?.sessionId, null);
    // The next turn starts a new session that hears the conversation before the rewound message.
    assert.equal(store.getTask(t.id)?.lostSession, true);
  } finally {
    fs.rmSync(path.join(data, 'providers.json'), { force: true });
  }
});

test('stop on a task that is not running does nothing', () => {
  stop('nope');
  assert.ok(!fs.existsSync(path.join(log, 'stop')));
});

test('settings and places are per person in scope; the name comes from people.json', () => {
  assert.equal(settings.userName(), 'Server', 'outside any scope: the server settings');
  settings.asPerson('kim', () => {
    assert.equal(settings.userName(), 'Kim');
    settings.saveSettings({ place: 'box' });
    places.savePlace({ name: 'Box', ssh: 'box.example.com' });
  });
  assert.equal(JSON.parse(fs.readFileSync(path.join(data, 'people', 'kim', 'settings.json'), 'utf8')).place, 'box');
  assert.ok(fs.existsSync(path.join(data, 'people', 'kim', 'places.json')));
  assert.equal(settings.getSettings().place, null, 'the server settings did not change');
  assert.deepEqual(places.listPlaces().map((p) => p.id), ['mac'], 'Kim\'s places are not the server\'s');
  assert.deepEqual(settings.asPerson('kim', () => places.listPlaces().map((p) => p.id)), ['mac', 'box']);
  assert.equal(settings.asPerson('sam', () => settings.getSettings().place), null);
  assert.throws(() => settings.asPerson('nobody', () => settings.getSettings()), /Unknown person/);
});

test('agent tools: the owner\'s Ctx, names in descriptions, in-process API calls', async () => {
  const task = ownTask('kim');
  assert.deepEqual(agentCtx(task), { person: 'kim', actor: { kind: 'agent', taskId: task.id, person: 'kim' } });
  assert.equal(ownerName(task), 'Kim');
  const tools = taskdeskTools(task.id, () => ({ ask: null, done: null }));
  assert.match(tools.find((t) => t.name === 'ask_user')!.description, /ask Kim/);
  const list = await tools.find((t) => t.name === 'list_tasks')!.handler({});
  // One line per task: id · status · title · folder · owner.
  const line = (list.content[0].text as string).split('\n').find((l) => l.startsWith(`${task.id} · `));
  assert.match(line ?? '', / · Kim($| · )/);
  const one = await tools.find((t) => t.name === 'list_tasks')!.handler({ query: task.id });
  assert.equal((one.content[0].text as string).split('\n')[0].startsWith(task.id), true);
  // A route that reads settings runs in the owner's scope.
  const r = await callApi(agentCtx(task), 'GET', '/api/places');
  assert.equal(r.status, 200);
  assert.ok((r.body as { id: string }[]).some((p) => p.id === 'box'), 'Kim\'s places');
  const bad = await tools.find((t) => t.name === 'task_action')!.handler({ taskId: '../x', action: 'stop' });
  assert.equal(bad.isError, true);
});

test('an agent starts no task itself: propose_split puts a card in the owner\'s task', async () => {
  const parent = ownTask('kim');
  const tools = taskdeskTools(parent.id, () => ({ ask: null, done: null }));
  assert.ok(!tools.some((t) => t.name === 'new_task'));
  const before = store.listTasks().length;
  const r = await tools.find((t) => t.name === 'propose_split')!.handler({ title: 'Child work', brief: 'child work', reason: 'another area' });
  assert.ok(!r.isError, r.content[0].text);
  assert.equal(store.listTasks().length, before, 'only the card, no task');
  const card = store.getEvents(parent.id).find((e) => e.kind === 'ask' && e.proposal?.kind === 'split');
  assert.ok(card?.kind === 'ask');
  assert.deepEqual(card.proposal, { kind: 'split', title: 'Child work', brief: 'child work' });
  assert.equal(store.getTask(parent.id)?.owner, 'kim');
});

test('old sessions of the service user start fresh as the owner; uploads are copied to the owner', async () => {
  fs.mkdirSync(path.join(dir, '.claude', 'projects', '-old'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.claude', 'projects', '-old', 'old-session.jsonl'), '{}\n');
  const up = path.join(data, 'uploads', 'people', 'sam', '2026-11-19');
  fs.mkdirSync(up, { recursive: true });
  fs.writeFileSync(path.join(up, 'note.txt'), 'secret note');
  // Another person's upload named in the message is not copied: only the owner's and the writer's own files go.
  const other = path.join(data, 'uploads', 'people', 'kim', '2026-11-19');
  fs.mkdirSync(other, { recursive: true });
  fs.writeFileSync(path.join(other, 'theirs.txt'), 'not yours');
  const task = ownTask('sam');
  store.updateTask(task.id, { sessionId: 'old-session' });
  await send(task.id, `look at ${path.join(up, 'note.txt')} and ${path.join(other, 'theirs.txt')} please`, 'continue');
  const argv = fs.readFileSync(path.join(log, `${unitForTask(task.id)}.args`), 'utf8');
  assert.ok(!argv.includes('old-session'), 'no --resume of a session the owner cannot read');
  assert.equal(fs.readFileSync(path.join(log, 'td-sam', 'tmp', 'taskdesk-uploads', '2026-11-19-note.txt'), 'utf8'), 'secret note');
  assert.ok(!fs.existsSync(path.join(log, 'td-sam', 'tmp', 'taskdesk-uploads', '2026-11-19-theirs.txt')), "another person's upload is not copied");
});

test('back on Claude from another provider: a new session with a handover, never --resume of that provider\'s session', async () => {
  // E.g. moved to Antigravity at a Claude limit and back (returnFromLimit): the task still holds agy's session id. On
  // Automatic model (`route`) the turn works on a copy of the task, so clearing the stored id alone is not enough.
  const task = ownTask('sam');
  store.updateTask(task.id, { sessionId: '5e551014-0000-4000-8000-000000000a6e', sessionProvider: 'antigravity', route: { pick: 'opus', reason: 'test', errors: 0, turns: 0 } });
  await send(task.id, 'A Claude account has room again. Continue where you stopped.', 'continue', 'system');
  const argv = fs.readFileSync(path.join(log, `${unitForTask(task.id)}.args`), 'utf8');
  assert.ok(!argv.includes('5e551014-0000-4000-8000-000000000a6e'), 'no --resume of the other engine\'s session');
});

test('a terminal of a task runs as its owner through the wrapper (no token)', async () => {
  const { openTerminal, terminalOwner } = await import('./terminal.ts');
  const task = ownTask('kim');
  const out = await new Promise<{ code: number; output: string }>((resolve) => {
    const id = openTerminal({ cwd: work, taskId: task.id, command: 'echo "home=$HOME token=${CLAUDE_CODE_OAUTH_TOKEN:-none}"', onExit: (code, output) => resolve({ code, output }) });
    assert.equal(terminalOwner(id), 'kim');
  });
  assert.equal(out.code, 0);
  assert.match(out.output, new RegExp(`home=${path.join(log, 'td-kim')} token=none`));
});

test('OpenRouter in-flight 402 counts as short-lived (the task retries on its provider)', async () => {
  const { TRANSIENT_LIMIT } = await import('./runner.ts');
  assert.ok(TRANSIENT_LIMIT.test('402 This request would exceed your available credits given your current in-flight requests. Retry after in-flight requests settle, or add credits.'));
  assert.ok(!TRANSIENT_LIMIT.test('402 Insufficient credits. Add more using https://openrouter.ai/settings/credits'));
});

test('a bare Claude Code crash is tried again twice, an error with a cause is not', async () => {
  const { crashRetryDelay } = await import('./runner.ts');
  const d = (e: string | undefined, n: number) => crashRetryDelay(e, n, 2);
  assert.equal(d('Claude Code process exited with code 1', 1), 30);
  assert.equal(d('Claude Code process exited with code 1', 2), 60);
  assert.equal(d('Claude Code process exited with code 1', 3), null);
  assert.equal(d('Claude Code process terminated by signal SIGKILL', 1), 30);
  assert.equal(d('Claude Code process exited with code 1. stderr: [claude-code:unrecognized_model] {"model":"x"}', 1), null);
  assert.equal(d('ENOSPC: no space left on device, write', 1), null);
  assert.equal(d(undefined, 1), null);
  // The stderr Taskdesk adds to its own spawned sessions (stderrtail.ts): a cause is not retried, a passing one is.
  assert.equal(d('Claude Code process exited with code 1. stderr: Error: EACCES: permission denied', 1), null);
  assert.equal(d('Claude Code process exited with code 1. stderr: API Error: 529 overloaded_error', 1), 30);
  assert.equal(d('Claude Code process exited with code 1. stderr: Failed to start transient service unit: Unit td-x.service was already loaded or has a fragment file.', 1), 30, 'the unit is stopped, the next try is free');
});

test('a missing or too old engine reads as one plain sentence: no retry, no bug report offer (#1720, #2309)', async () => {
  const { turnErrorText, crashRetryDelay } = await import('./runner.ts');
  const { notABug } = await import('./bugreport.ts');
  for (const [sdk, start] of [
    ['Claude Code native binary not found at claude. Please ensure Claude Code is installed via native installer.', /^Claude Code is not installed/],
    ['Unable to locate Codex CLI binaries for aarch64-unknown-linux-musl. Ensure @openai/codex is installed.', /^The Codex CLI is not installed/],
    ['This Claude Code is too old to read MCP servers over stdin, which is how this SDK sends them by default.', /^Claude Code is too old, Taskdesk needs 2\.1\.326/],
  ] as const) {
    const text = turnErrorText(sdk, null);
    assert.match(text, start);
    assert.ok(notABug(text), text);
    assert.equal(crashRetryDelay(text, 1, 2), null);
  }
  assert.equal(turnErrorText('Claude Code process exited with code 1', null), 'Claude Code process exited with code 1');
});

test('keyRefused: another provider refusing its key, not ordinary text or other errors (#875)', async () => {
  const { keyRefused, crashRetryDelay } = await import('./runner.ts');
  const { notABug } = await import('./bugreport.ts');
  const issue = 'Failed to authenticate. API Error: 401 API key is invalid, expired, or revoked.';
  assert.equal(keyRefused([issue, 'Claude Code process exited with code 1']), issue);
  assert.equal(keyRefused([null, 'Claude Code process exited with code 1']), null, 'a bare crash stays a crash');
  assert.ok(keyRefused(['API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}']));
  assert.ok(keyRefused(['API Error: 403 {"error":{"message":"Key not allowed","code":403}}']));
  assert.ok(keyRefused(['Invalid API key · Fix external API key']));
  assert.ok(keyRefused(['some text', 'API Error: 401 Unauthorized']), 'the error is read too');
  assert.equal(keyRefused(['Fixed the 401 handling in the login page.']), null, 'the agent writing about a 401');
  assert.equal(keyRefused(['I checked: the API key is invalid in the old config, so I replaced it.']), null);
  assert.equal(keyRefused(['API Error: 500 Internal server error']), null);
  assert.equal(keyRefused(['API Error: 400 invalid_request_error']), null);
  assert.equal(keyRefused([undefined, '']), null);
  assert.equal(keyRefused(['API Error: 401 ' + 'x'.repeat(400) + ' invalid api key'])!.length, 200);
  // The error the turn ends with: not retried as a crash, no bug-report offer.
  const error = `My endpoint refused the key (${issue.replace(/\.$/, '')}). Check the key in Settings › AI models.`;
  assert.equal(crashRetryDelay(error, 1, 3), null);
  assert.ok(notABug(error));
});

test('removed provider: matched, never a bug report (#1369)', async () => {
  const { REMOVED_PROVIDER } = await import('./runner.ts');
  const { notABug } = await import('./bugreport.ts');
  const error = 'The provider "openrouter" of this task was removed. Pick another model: ⌘K → Change the model of this task.';
  assert.ok(REMOVED_PROVIDER.test(error));
  assert.ok(!REMOVED_PROVIDER.test('The place "x" of this task was removed. Pick another one: ⌘K → Run this task on….'), 'a removed place is another case');
  assert.ok(notABug(error));
  assert.ok(!notABug('The provider "openrouter" of this task failed with code 1.'), 'a real provider crash still reports');
});

test('a lost session and short API or network errors are tried again too', async () => {
  const { crashRetryDelay, SESSION_LOST } = await import('./runner.ts');
  const d = (e: string | undefined, n: number) => crashRetryDelay(e, n, 3);
  const lost = 'Claude Code returned an error result: No conversation found with session ID: a0cfcb56-d0cb-42aa-a1c4-5fa8d64b2816';
  assert.ok(SESSION_LOST.test(lost));
  assert.equal(d(lost, 1), 2, 'at once: the next try starts a new session');
  assert.equal(d(lost, 2), 60);
  assert.equal(d(lost, 4), null);
  assert.equal(d('API Error: 529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}', 1), 30);
  assert.equal(d('API Error: 500 Internal server error', 2), 60);
  assert.equal(d('read ECONNRESET', 1), 30);
  assert.equal(d('fetch failed', 3), 90);
  assert.equal(d('Claude Code returned an error result: Prompt is too long', 1), null);
  assert.equal(d('API Error: 400 invalid_request_error', 1), null);
});

test('a task on the Mac waits for it when the session ended because the Mac was gone', async () => {
  const { macWentAway } = await import('./runner.ts');
  assert.ok(macWentAway('The Mac is not connected.', false));
  assert.ok(macWentAway('The computer is not connected.', false));
  assert.ok(macWentAway('Could not reach the Mac: no answer', true));
  assert.ok(macWentAway('Claude Code process terminated by signal SIGTERM', false), 'the channel dropped with the session');
  assert.ok(!macWentAway('Claude Code process terminated by signal SIGTERM', true), 'a crash while connected: the crash retry');
  assert.ok(macWentAway('Claude Code process exited with code 1. stderr: channel closed', false), 'with the stderr Taskdesk adds');
  assert.ok(!macWentAway('ENOSPC: no space left on device', false));
  assert.ok(!macWentAway(undefined, false));
  assert.ok(macWentAway('Could not create /Users/sam/Source on the Mac: The Mac went offline while it ran.', true), 'the folder step on the Mac');
});

test('failOverAllowed: only a task on the Mac place of a server, never incognito or when turned off', async () => {
  const { failOverAllowed, macFailoverIn } = await import('./runner.ts');
  assert.ok(failOverAllowed({ place: 'my-mac' }, true, {}));
  assert.ok(!failOverAllowed({ place: 'my-mac' }, false, {}), "a Mac's own Taskdesk (also its private sessions) never moves a task");
  assert.ok(!failOverAllowed({ place: 'my-mac', incognito: true }, true, {}));
  assert.ok(!failOverAllowed({ place: 'my-mac' }, true, { TASKDESK_MAC_FAILOVER: '0' }));
  assert.ok(!failOverAllowed({ place: undefined }, true, {}), 'already on the server');
  assert.equal(macFailoverIn(10_000, 90_000), 80_000);
  assert.equal(macFailoverIn(120_000, 90_000), 0);
});

/** Sam's Mac is paired but not connected (as after it went offline). */
const pairSamsMac = () => fs.writeFileSync(path.join(data, 'mac.json'), JSON.stringify({ macs: { sam: { id: 'n-sam', name: "Sam's Mac", pairedAt: 1 } }, pending: {} }));
const settled = async (id: string) => {
  for (let i = 0; i < 200 && (store.getTask(id)?.busy || !fs.existsSync(path.join(log, `${unitForTask(id)}.args`))); i++) await new Promise((r) => setTimeout(r, 25));
};

test('the Mac went offline during a turn: the task waits the grace, then moves to the server and goes on there', async () => {
  const { macFailover } = await import('./runner.ts');
  pairSamsMac();
  process.env.TASKDESK_MAC_GRACE_MS = '600000';
  try {
    const task = store.createTask({ prompt: 'p', cwd: work, model: 'opus', owner: 'sam', createdBy: { kind: 'person', person: 'sam' }, place: 'my-mac' });
    await send(task.id, 'hello', 'continue', 'person', undefined, { person: 'sam' });
    let t = store.getTask(task.id)!;
    assert.equal(t.place, 'my-mac', 'within the grace it stays on the Mac');
    assert.ok(t.macWait, 'it waits for the Mac');
    assert.equal(t.status, 'working');
    assert.ok(!fs.existsSync(path.join(log, `${unitForTask(task.id)}.args`)), 'nothing ran on the server yet');
    assert.ok(store.getEvents(task.id).some((e) => e.kind === 'status' && /not back within 600 s/.test(e.text)));
    // The grace is over and the Mac is still away.
    process.env.TASKDESK_MAC_GRACE_MS = '0';
    macFailover(task.id);
    await settled(task.id);
    t = store.getTask(task.id)!;
    assert.equal(t.place, undefined, 'moved to the server');
    assert.ok(!t.macWait);
    assert.ok(fs.existsSync(path.join(log, `${unitForTask(task.id)}.args`)), 'the turn ran on the server');
    const evs = store.getEvents(task.id);
    assert.ok(evs.some((e) => e.kind === 'activity' && /Moved to .*computer went offline/.test(e.text)));
    assert.ok(evs.some((e) => e.kind === 'status' && /moved to .* and goes on there/.test(e.text)));
    assert.ok(evs.some((e) => e.kind === 'user' && e.by === 'system' && /Your computer went offline/.test(e.text)));
  } finally {
    delete process.env.TASKDESK_MAC_GRACE_MS;
  }
});

test('a new message while the Mac has been away longer than the grace runs on the server at once', async () => {
  pairSamsMac();
  process.env.TASKDESK_MAC_GRACE_MS = '0';
  try {
    const task = store.createTask({ prompt: 'p', cwd: work, model: 'opus', owner: 'sam', createdBy: { kind: 'person', person: 'sam' }, place: 'my-mac' });
    await send(task.id, 'hello', 'continue', 'person', undefined, { person: 'sam' });
    const t = store.getTask(task.id)!;
    assert.equal(t.place, undefined);
    assert.ok(!t.macWait, 'no wait for the Mac');
    assert.ok(fs.existsSync(path.join(log, `${unitForTask(task.id)}.args`)), 'the turn ran on the server');
    assert.ok(!store.getEvents(task.id).some((e) => e.kind === 'error' && /(Mac|computer) is not connected/.test(e.text)));
  } finally {
    delete process.env.TASKDESK_MAC_GRACE_MS;
  }
});

test('neverStarted: a new task whose start a restart cut off (folder or place choice) starts again', async () => {
  const { neverStarted } = await import('./runner.ts');
  const base = { status: 'working' as const, busy: false, sessionId: null, pending: null, queue: [] };
  assert.equal(neverStarted(base), true);
  assert.equal(neverStarted({ ...base, sessionId: 'abc' }), false);
  assert.equal(neverStarted({ ...base, busy: true }), false);
  assert.equal(neverStarted({ ...base, status: 'input' }), false);
  assert.equal(neverStarted({ ...base, pending: 'limit' }), false);
  assert.equal(neverStarted({ ...base, lostSession: true }), false, 'a lost session waits for its retry: the first prompt must not go again');
});

test('waitingForRetry: a task between a lost session and its retry goes on after a restart', async () => {
  const { waitingForRetry } = await import('./runner.ts');
  const base = { status: 'working' as const, busy: false, sessionId: null, lostSession: true, placeWait: null, macWait: null };
  assert.equal(waitingForRetry(base), true);
  assert.equal(waitingForRetry({ ...base, lostSession: null }), false, 'never started: neverStarted starts it');
  assert.equal(waitingForRetry({ ...base, macWait: 1 }), false, 'waits for the computer on purpose');
});

test('cutBetweenTurns: a restart while the orchestrator decided (or the placement ran) does not leave the task working for good', async () => {
  const { cutBetweenTurns } = await import('./runner.ts');
  const base = { status: 'working' as const, busy: false, sessionId: 'abc', placeWait: null, macWait: null };
  assert.equal(cutBetweenTurns(base), true);
  assert.equal(cutBetweenTurns({ ...base, busy: true }), false, 'a turn: resumed as before');
  assert.equal(cutBetweenTurns({ ...base, sessionId: null }), false, 'never started: neverStarted starts it');
  assert.equal(cutBetweenTurns({ ...base, status: 'input' }), false);
  assert.equal(cutBetweenTurns({ ...base, placeWait: { since: 1, reason: 'busy', text: 'x', mode: 'continue' } } as never), false, 'waits for room on purpose');
});

test('an incognito task runs in its box: no Taskdesk prompt, tools or name; Taskdesk\'s own messages become one neutral line', async () => {
  const { boxFor, incognitoAvailable, INCOGNITO_CONTINUE } = await import('./incognito.ts');
  assert.equal(incognitoAvailable(), true);
  // A normal task for comparison: it reads the person's settings (CLAUDE.md, memory, skills).
  const normal = ownTask('sam');
  await send(normal.id, 'hello', 'continue', 'person', undefined, { person: 'sam' });
  assert.match(fs.readFileSync(path.join(log, `${unitForTask(normal.id)}.args`), 'utf8'), /--setting-sources=user,project,local/);

  const up = path.join(data, 'uploads', 'people', 'sam', 'u1');
  fs.mkdirSync(up, { recursive: true });
  fs.writeFileSync(path.join(up, 'note.txt'), 'file text');
  const task = store.createTask({ prompt: 'p', cwd: work, model: 'opus', owner: 'sam', createdBy: { kind: 'person', person: 'sam' }, incognito: true });
  await send(task.id, `read ${path.join(up, 'note.txt')}`, 'continue', 'person', undefined, { person: 'sam' });
  const unit = unitForTask(task.id);
  const raw = fs.readFileSync(path.join(log, `${unit}.args`), 'utf8');
  const args = raw.split('\n');
  assert.deepEqual(args.slice(0, 7), ['td-sam', 'incognito', unit, '--cwd', '/home/user', '--box', boxFor(task.id)]);
  assert.ok(!/report_done|ask_user|Taskdesk|taskdesk|Sam\b/.test(args.slice(7).join('\n').replace(/TASKDESK_|taskdesk-as/g, '')), 'nothing of Taskdesk or the person on the command line');
  assert.ok(!raw.includes(work), 'not the folder of the task on the server');
  assert.ok(!/setting-sources=\w/.test(raw), 'no settings, CLAUDE.md or memory of the person');
  assert.equal(fs.readFileSync(path.join(log, 'box', 'u1-note.txt'), 'utf8'), 'file text', 'the upload went into the box');
  assert.equal(fs.readFileSync(path.join(log, `${unit}.secrets`), 'utf8'), 'CLAUDE_CODE_OAUTH_TOKEN=tok-test-123\n');
  // What Taskdesk says by itself: one neutral line in the chat (and so to the agent).
  await send(task.id, 'The Taskdesk service restarted while you were working. Check where you stopped and continue.', 'continue', 'system');
  const users = store.getEvents(task.id).filter((e) => e.kind === 'user');
  assert.equal(users.at(-1)?.kind === 'user' && users.at(-1)?.text, INCOGNITO_CONTINUE);
  // No place, terminal, command or fork: the task has no folder on the server.
  for (const action of ['place', 'terminal', 'fork', 'command']) {
    const r = await settings.asPerson('sam', () => callApi(agentCtx(task), 'POST', `/api/tasks/${task.id}/${action}`, { place: 'mac' }));
    assert.equal(r.status, 400, action);
  }
});

test('an answer and a message sent while no Claude account is usable reach the agent when the task goes on (#1133)', async () => {
  const accounts = await import('./accounts.ts');
  const { resumeLimited } = await import('./runner.ts');
  // The only account is at its limit for a moment: no session starts, the task waits at the limit. (Before the next
  // test, which leaves the account limited for an hour.)
  accounts.serverLimitHit('test', Date.now() + 300);
  const task = ownTask('sam');
  const card = store.addEvent(task.id, { kind: 'ask', question: 'Keep it or archive it?', options: [{ label: 'Keep' }, { label: 'Archive' }], links: [], commands: [] });
  store.updateTask(task.id, { status: 'input', pending: 'ask' });
  await send(task.id, 'Keep', 'continue', 'person', card.id, { person: 'sam' });
  assert.equal(store.getTask(task.id)!.pending, 'limit');
  const asked = store.getEvents(task.id).find((e) => e.id === card.id);
  assert.ok(asked?.kind === 'ask' && asked.answered, 'the card is answered, so it is not asked again');
  // A plain message during the pause waits too (same bug).
  await send(task.id, 'and also check the logs', 'continue', 'person', undefined, { person: 'sam' });
  assert.equal(store.getTask(task.id)!.pending, 'limit');
  const held = (store.getTask(task.id)!.unread ?? []).map((u) => u.text).join('\n\n');
  assert.ok(held.startsWith('Keep') && held.indexOf('and also check the logs') > 0, 'both wait, in order');

  // The limit is over: the task goes on, and the agent reads the answer and the message first.
  await new Promise((r) => setTimeout(r, 400));
  const unit = unitForTask(task.id);
  fs.writeFileSync(path.join(log, 'read-stdin'), '');
  try {
    assert.equal(resumeLimited({ provider: 'claude', model: 'opus' }, false, 'Taskdesk can go on with a Claude account again. Continue where you stopped.', true), 1);
    for (let i = 0; i < 100 && (store.getTask(task.id)!.busy || !fs.existsSync(path.join(log, `${unit}.stdin`))); i++) await new Promise((r) => setTimeout(r, 50));
  } finally {
    fs.rmSync(path.join(log, 'read-stdin'), { force: true });
  }
  const told = fs.readFileSync(path.join(log, `${unit}.stdin`), 'utf8');
  const keep = told.indexOf('Keep');
  assert.ok(keep >= 0, 'the agent gets the answer');
  assert.ok(told.indexOf('and also check the logs') > keep, 'and the message after it');
  assert.ok(told.indexOf('Continue where you stopped') > keep, 'before the note that it goes on');
  assert.deepEqual(store.getTask(task.id)!.unread ?? [], [], 'read once, then gone');
});

test('all Claude accounts already limited before a turn starts: falls back to a flat-rate provider and remembers limitFrom', async () => {
  const accounts = await import('./accounts.ts');
  fs.writeFileSync(path.join(data, 'providers.json'), JSON.stringify([
    { id: 'codex-fb', kind: 'codex', name: 'OpenAI Codex', key: 'OPENAI_API_KEY', models: [''] },
  ]));
  const beforeSecrets = process.env.TASKDESK_SECRETS_DIR;
  process.env.TASKDESK_SECRETS_DIR = path.join(dir, 'empty-secrets');
  process.env.TASKDESK_CODEX_SYSTEM_CHECK = process.execPath;
  accounts.serverLimitHit('test', Date.now() + 3_600_000);
  try {
    const task = ownTask('sam');
    await send(task.id, 'please help', 'continue', 'person', undefined, { person: 'sam' });
    const after = store.getTask(task.id)!;
    assert.equal(after.provider, 'codex-fb', 'moved to flat-rate Codex instead of parking at NO_ACCOUNT');
    assert.deepEqual(after.limitFrom, { provider: 'claude', model: 'opus' }, 'remembers Claude to return once an account has room');
    const args = fs.readFileSync(path.join(log, `${unitForTask(task.id)}.args`), 'utf8').split('\n');
    assert.deepEqual(args.slice(0, 2), ['td-sam', 'codex'], 'Codex actually ran for sam');

    // Without any ready fallback provider, the task waits in pending: 'limit'.
    fs.rmSync(path.join(data, 'providers.json'), { force: true });
    const stuck = ownTask('sam');
    await send(stuck.id, 'still limited', 'continue', 'person', undefined, { person: 'sam' });
    assert.equal(store.getTask(stuck.id)!.pending, 'limit');
    assert.equal(store.getTask(stuck.id)!.provider, undefined);
    // A real limit (an account there, but limited) keeps the limit text and banner; no account at all: noaccount.test.ts (#1336).
    assert.ok(!store.getTask(stuck.id)!.limitNoModel, 'the usage-limit banner, not "no model connected"');
    const said = store.getEvents(stuck.id).filter((e) => e.kind === 'status').map((e) => (e.kind === 'status' ? e.text : '')).join('\n');
    assert.match(said, /No Claude account is usable right now \(all limited/);

    // Once a flat-rate fallback provider becomes available, resumeOnFallback moves the waiting task onto it.
    fs.writeFileSync(path.join(data, 'providers.json'), JSON.stringify([
      { id: 'codex-fb', kind: 'codex', name: 'OpenAI Codex', key: 'OPENAI_API_KEY', models: [''] },
    ]));
    const { resumeOnFallback } = await import('./runner.ts');
    const resumed = await resumeOnFallback();
    assert.equal(resumed, 1);
    assert.equal(store.getTask(stuck.id)!.provider, 'codex-fb');
    assert.deepEqual(store.getTask(stuck.id)!.limitFrom, { provider: 'claude', model: 'opus' });

    // Every subscription goes back the same way: a task that left Codex at its limit returns once Codex has room.
    const { returnFromLimit } = await import('./runner.ts');
    const left = ownTask('sam');
    store.updateTask(left.id, { provider: undefined, model: 'opus', limitFrom: { provider: 'codex-fb', model: 'gpt-test' } });
    returnFromLimit();
    assert.equal(store.getTask(left.id)!.provider, 'codex-fb', 'back on Codex');
    assert.equal(store.getTask(left.id)!.model, 'gpt-test');
    assert.equal(store.getTask(left.id)!.limitFrom, null);
  } finally {
    fs.rmSync(path.join(data, 'providers.json'), { force: true });
    delete process.env.TASKDESK_CODEX_SYSTEM_CHECK;
    if (beforeSecrets === undefined) delete process.env.TASKDESK_SECRETS_DIR;
    else process.env.TASKDESK_SECRETS_DIR = beforeSecrets;
    accounts.accountWorked('test');
  }
});

test('a task moved to the person\'s computer after a limit does not go back to a provider that cannot run there (#1682)', async () => {
  const { returnFromLimit, fitsPlace } = await import('./runner.ts');
  fs.writeFileSync(path.join(data, 'providers.json'), JSON.stringify([
    { id: 'codex-fb', kind: 'codex', name: 'OpenAI Codex', key: 'OPENAI_API_KEY', models: [''] },
  ]));
  pairSamsMac();
  process.env.TASKDESK_CODEX_SYSTEM_CHECK = process.execPath;
  try {
    const { getProvider } = await import('./providers.ts');
    const codex = getProvider('codex-fb');
    const claude = getProvider('claude');
    assert.equal(codex.kind, 'codex');
    // Read for the owner: the timer that calls returnFromLimit runs with no person in scope.
    assert.equal(fitsPlace(codex, { place: 'my-mac', owner: 'sam' }), false, 'Codex runs only on the server');
    assert.equal(fitsPlace(claude, { place: 'my-mac', owner: 'sam' }), true, 'Claude Code runs on the computer');
    assert.equal(fitsPlace(codex, { place: undefined, owner: 'sam' }), true, 'any provider on the server');
    assert.equal(fitsPlace(claude, { place: 'gone', owner: 'sam' }), false, 'a removed place fits nothing, and does not throw');

    // It left Codex at its limit for Claude, then moved to Sam's computer: Codex has room again, the task stays.
    const task = store.createTask({ prompt: 'p', cwd: work, model: 'opus', owner: 'sam', createdBy: { kind: 'person', person: 'sam' }, place: 'my-mac' });
    store.updateTask(task.id, { provider: undefined, model: 'opus', limitFrom: { provider: 'codex-fb', model: 'gpt-test' } });
    returnFromLimit();
    let t = store.getTask(task.id)!;
    assert.equal(t.provider, undefined, 'still on Claude');
    assert.deepEqual(t.limitFrom, { provider: 'codex-fb', model: 'gpt-test' }, 'remembers Codex for later');

    // Back on the server: it returns to Codex as before.
    store.updateTask(task.id, { place: undefined });
    returnFromLimit();
    t = store.getTask(task.id)!;
    assert.equal(t.provider, 'codex-fb', 'back on Codex');
    assert.equal(t.limitFrom, null);
  } finally {
    fs.rmSync(path.join(data, 'providers.json'), { force: true });
    fs.rmSync(path.join(data, 'mac.json'), { force: true });
    delete process.env.TASKDESK_CODEX_SYSTEM_CHECK;
  }
});

test('uploads are copied to the owner for Codex and Antigravity turns too', async () => {
  fs.writeFileSync(path.join(data, 'providers.json'), JSON.stringify([
    { id: 'codex-up', kind: 'codex', name: 'OpenAI Codex', key: 'OPENAI_API_KEY', models: [''] },
    { id: 'agy-up', kind: 'antigravity', name: 'Google Antigravity', models: ['gemini-4-neon'] },
  ]));
  const { writeProviderKey } = await import('./tokenstore.ts');
  const beforeSecrets = process.env.TASKDESK_SECRETS_DIR;
  process.env.TASKDESK_SECRETS_DIR = path.join(dir, 'secrets');
  writeProviderKey('sam', 'OPENAI_API_KEY', 'oa-sam-secret');
  process.env.TASKDESK_CODEX_SYSTEM_CHECK = process.execPath;
  const up = path.join(data, 'uploads', 'people', 'sam', '2026-12-11');
  fs.mkdirSync(up, { recursive: true });
  const cxFile = path.join(up, 'cx1-shot 1.png');
  const agyFile = path.join(up, 'agy1-shot 2.png');
  fs.writeFileSync(cxFile, 'codex-img');
  fs.writeFileSync(agyFile, 'agy-img');
  const readStdin = path.join(log, 'read-stdin');
  fs.writeFileSync(readStdin, '');
  try {
    const cx = store.createTask({ prompt: 'p', cwd: work, model: '', provider: 'codex-up', owner: 'sam', createdBy: { kind: 'person', person: 'sam' } });
    await send(cx.id, `see ${cxFile} (image #1)`, 'continue');
    const cxCopied = path.join(log, 'td-sam', 'tmp', 'taskdesk-uploads', '2026-12-11-cx1-shot_1.png');
    assert.equal(fs.readFileSync(cxCopied, 'utf8'), 'codex-img');
    const cxStdin = fs.readFileSync(path.join(log, `${unitForTask(cx.id)}.stdin`), 'utf8');
    assert.ok(cxStdin.includes(cxCopied), 'Codex receives the copied upload path');
    assert.ok(!cxStdin.includes(cxFile), 'Codex does not receive the unreadable service upload path');

    const agy = store.createTask({ prompt: 'p', cwd: work, model: 'gemini-4-neon', provider: 'agy-up', owner: 'sam', createdBy: { kind: 'person', person: 'sam' } });
    await send(agy.id, `see ${agyFile} (image #1)`, 'continue');
    const agyCopied = path.join(log, 'td-sam', 'tmp', 'taskdesk-uploads', '2026-12-11-agy1-shot_2.png');
    assert.equal(fs.readFileSync(agyCopied, 'utf8'), 'agy-img');
  } finally {
    fs.rmSync(readStdin, { force: true });
    fs.rmSync(path.join(data, 'providers.json'), { force: true });
    delete process.env.TASKDESK_CODEX_SYSTEM_CHECK;
    if (beforeSecrets === undefined) delete process.env.TASKDESK_SECRETS_DIR;
    else process.env.TASKDESK_SECRETS_DIR = beforeSecrets;
  }
});

test('a workflow state file still in ~/.claude/workflow-state keeps being used; new ones go to ~/.taskdesk', async () => {
  const { statePathOf } = await import('./runner.ts');
  const t = store.createTask({ prompt: 'p', cwd: work, model: '' });
  const home = os.homedir();
  const legacy = path.join(home, '.claude', 'workflow-state', `${t.id}-j1.md`);
  assert.equal(statePathOf(t, 'j1'), `~/.taskdesk/workflow-state/${t.id}-j1.md`);
  fs.mkdirSync(path.dirname(legacy), { recursive: true });
  fs.writeFileSync(legacy, 'state');
  try {
    assert.equal(statePathOf(t, 'j1'), `~/.claude/workflow-state/${t.id}-j1.md`);
  } finally {
    fs.rmSync(legacy, { force: true });
  }
});

test('resumeLimited skips tasks on the person\'s computer when moving to a provider that runs only here (#1551)', async () => {
  const { resumeLimited } = await import('./runner.ts');
  fs.writeFileSync(path.join(data, 'providers.json'), JSON.stringify([
    { id: 'codex-lim', kind: 'codex', name: 'OpenAI Codex', models: ['default'] },
  ]));
  const away = store.createTask({ prompt: 'p', cwd: work, model: 'opus', place: 'my-mac', owner: 'sam', createdBy: { kind: 'person', person: 'sam' } });
  store.updateTask(away.id, { status: 'input', pending: 'limit' });
  try {
    assert.equal(resumeLimited({ provider: 'codex-lim', model: 'default' }, true), 0);
    assert.equal(store.getTask(away.id)!.provider, undefined);
    assert.equal(store.getTask(away.id)!.pending, 'limit');
  } finally {
    store.deleteTask(away.id);
    fs.rmSync(path.join(data, 'providers.json'), { force: true });
  }
});

test('resumeOnFallback never moves a task whose provider was removed (#1369)', async () => {
  fs.writeFileSync(path.join(data, 'providers.json'), JSON.stringify([
    { id: 'codex-fb', kind: 'codex', name: 'OpenAI Codex', key: 'OPENAI_API_KEY', models: [''] },
  ]));
  const beforeSecrets = process.env.TASKDESK_SECRETS_DIR;
  process.env.TASKDESK_SECRETS_DIR = path.join(dir, 'empty-secrets');
  process.env.TASKDESK_CODEX_SYSTEM_CHECK = process.execPath;
  try {
    const task = store.createTask({ prompt: 'p', cwd: work, model: 'x', provider: 'gone-provider', owner: 'sam' });
    store.updateTask(task.id, { status: 'input', pending: 'limit' });
    const { resumeOnFallback } = await import('./runner.ts');
    await resumeOnFallback();
    assert.equal(store.getTask(task.id)!.provider, 'gone-provider', 'stays for the person to pick another model');
    assert.equal(store.getTask(task.id)!.pending, 'limit');
    assert.equal(store.getTask(task.id)!.limitFrom ?? null, null, 'no move recorded');
    store.deleteTask(task.id);
  } finally {
    fs.rmSync(path.join(data, 'providers.json'), { force: true });
    delete process.env.TASKDESK_CODEX_SYSTEM_CHECK;
    if (beforeSecrets === undefined) delete process.env.TASKDESK_SECRETS_DIR;
    else process.env.TASKDESK_SECRETS_DIR = beforeSecrets;
  }
});

test('imageLimit: a model that takes fewer images than the session holds starts a new session, not a refused model', async () => {
  const { imageLimit } = await import('./runner.ts');
  assert.equal(imageLimit(['API Error: 400 This request has more images than the limit of 4. Send fewer images and try again.', 'Claude Code process exited with code 1']), 4);
  assert.equal(imageLimit([null, 'API Error: 400 too many images in request']), 0);
  assert.equal(imageLimit(['I found that the site has more images than the limit of 4.']), null);
  assert.equal(imageLimit(['API Error: 400 invalid model', 'Claude Code process exited with code 1']), null);
});
