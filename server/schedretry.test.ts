// A scheduled run in the task's own session (a job without `fresh`, like the nightly care job, retro.ts) that Taskdesk
// goes on with by itself is still the job's run (#2852): after a retry (later, Task.runOn) and after the next account
// (at once). A quiet end then stays in Workflows and counts for the job. Fake sudo and run-as wrapper as in runner.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { until } from './testuntil.ts';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-schedretry-'));
const data = path.join(dir, 'data');
const log = path.join(dir, 'log');
const work = path.join(dir, 'work');
for (const d of [data, log, work]) fs.mkdirSync(d);
for (const k of ['GH_TOKEN', 'ANTHROPIC_API_KEY', 'CODEX_API_KEY']) delete process.env[k];
process.env.TASKDESK_DATA = data;
process.env.HOME = dir;
process.env.TASKDESK_PEOPLE_HOME = log;
process.env.TASKDESK_MODE = 'server';
process.env.TASKDESK_ACCOUNT_USAGE = 'off';
process.env.TASKDESK_ACCOUNT_TEST_TOKEN = 'tok-test-123';
process.env.TASKDESK_ACCOUNT_TEST_EMAIL = 'team@example.com';
process.env.TASKDESK_ACCOUNT_TEST_SHARED = '*';
// Kim's own account, whose organization turned Claude Code off: the next account goes on at once.
process.env.TASKDESK_ACCOUNT_XORG_TOKEN = 'tok-xorg-456';
process.env.TASKDESK_ACCOUNT_XORG_EMAIL = 'kim.org@example.com';
process.env.TASKDESK_ACCOUNT_XORG_OWNER = 'kim';
fs.writeFileSync(path.join(dir, 'sudo'), `#!/bin/bash\n[ "$1" = -n ] || exit 1\nshift\nexec "$@"\n`, { mode: 0o755 });
fs.writeFileSync(
  path.join(dir, 'taskdesk-as'),
  `#!/bin/bash
L="$(dirname "$0")/log"
# Capability markers: --shared-from) --relay) (relay-modes)
cmd=$1; shift
if [ "$cmd" = stop ]; then exit 0; fi
shift 3
args=" $* "
n=0 secrets=
while [ $# -gt 0 ] && [ "$1" != -- ]; do [ "$1" = --secrets ] && n=$2; shift; done
for ((i = 0; i < n; i++)); do IFS= read -r line; secrets="$secrets $line"; done
case "$args" in *" --max-turns=1 "*|*" -- list "*|*" -- memory "*) cat > /dev/null & echo "no claude here" >&2; exit 1;; esac
case "$secrets" in *tok-xorg*)
  echo '{"type":"assistant","message":{"id":"m1","type":"message","role":"assistant","model":"x","content":[{"type":"text","text":"Your organization has disabled Claude subscription access for Claude Code · Use an Anthropic API key instead, or ask your admin to enable access"}],"stop_reason":null,"usage":{}},"parent_tool_use_id":null,"session_id":"s1","uuid":"u1"}'
  exit 1;;
esac
# The first start after the test asks for it: the session is gone (Taskdesk tries again 2 s later).
if [ -e "$L/lost" ]; then
  rm "$L/lost"
  timeout 1 cat > /dev/null
  echo "No conversation found with session ID: s-old" >&2
  exit 1
fi
# Else the run works and ends quietly: read the prompt, replay it (ack), answer "Quiet: nothing new.".
uuid=
while IFS= read -r -t 5 line; do
  case "$line" in *'"type":"user"'*) uuid=$(printf '%s' "$line" | sed -n 's/.*"uuid":"\\([^"]*\\)".*/\\1/p'); break;; esac
done
echo '{"type":"system","subtype":"init","session_id":"s-main","mcp_servers":[],"tools":[],"model":"x","cwd":"/","permissionMode":"default","apiKeySource":"none","slash_commands":[],"output_style":"default","uuid":"i1"}'
echo '{"type":"user","message":{"role":"user","content":"x"},"parent_tool_use_id":null,"session_id":"s-main","isReplay":true,"uuid":"'"$uuid"'"}'
echo '{"type":"assistant","message":{"id":"m2","type":"message","role":"assistant","model":"x","content":[{"type":"text","text":"Checked everything.\\nQuiet: nothing new."}],"stop_reason":"end_turn","usage":{"input_tokens":1,"output_tokens":1}},"parent_tool_use_id":null,"session_id":"s-main","uuid":"a-'"$RANDOM"'"}'
echo '{"type":"result","subtype":"success","is_error":false,"duration_ms":1,"duration_api_ms":1,"num_turns":1,"result":"Checked everything.\\nQuiet: nothing new.","stop_reason":"end_turn","session_id":"s-main","total_cost_usd":0,"usage":{"input_tokens":1,"output_tokens":1,"cache_creation_input_tokens":0,"cache_read_input_tokens":0},"modelUsage":{},"permission_denials":[],"uuid":"r-'"$RANDOM"'"}'
exit 0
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
const { runJobNow } = await import('./runner.ts');
process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));

const cases = [
  { how: 'a retry after a lost session', owner: 'sam', went: /Trying again in 2 s/ },
  { how: 'the next account after an account problem', owner: 'kim', went: /Account switched from kim\.org@example\.com to team@example\.com/ },
  { how: 'a move off a removed provider', owner: 'sam', provider: 'openrouter', went: /Moved from openrouter to Claude/ },
];
for (const c of cases) {
  test(`a scheduled run without fresh that goes on after ${c.how} is still the job's run (#2852)`, async () => {
    const task = store.createTask({ prompt: 'p', cwd: work, model: 'opus', owner: c.owner, provider: c.provider });
    store.updateTask(task.id, { status: 'input', pending: null, workflow: { jobs: [{ id: 'j1', cron: '30 3 * * *', prompt: 'NIGHTLY: look at the day', nextRunAt: Date.now() + 3_600_000 }] } });
    if (c.how.includes('lost session')) fs.writeFileSync(path.join(log, 'lost'), '');
    assert.equal(runJobNow(task.id, 'j1'), null);
    const evs = () => store.getEvents(task.id);
    const quiet = () => evs().some((e) => e.kind === 'assistant' && /Quiet: nothing new/.test(e.text));
    await until('the run went on and ended', () => quiet() && store.getTask(task.id)!.status === 'input', 30_000);
    assert.ok(evs().some((e) => (e.kind === 'status' || e.kind === 'activity') && c.went.test(e.text)), `it went on after ${c.how}`);
    const t = store.getTask(task.id)!;
    const job = t.workflow!.jobs[0];
    assert.equal(t.pending, null, 'a quiet end stays in Workflows, not under Needs you');
    assert.equal(job.tally?.quiet, 1, 'the quiet run counts for the job');
    assert.match(job.last?.text ?? '', /Quiet: nothing new/, "the job's last run is this one");
    assert.equal(evs().filter((e) => e.kind === 'orchestrator').length, 0, 'no orchestrator after a scheduled run');
    assert.equal(t.runOn ?? null, null);
  });
}
