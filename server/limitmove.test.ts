// A move the person makes at a usage limit (the limit banner's "Continue on …", the model picker: POST
// /api/tasks/:id/model) is for the limit only: the task goes back to the subscription it left once that has room
// (backOf and returnFromLimit in runner.ts), as with the automatic moves (#2885). Single-user mode. No agent runs:
// OpenRouter's turn stops at once on its missing key, Claude's on the missing Claude Code.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { Task } from './store.ts';
import { until } from './testuntil.ts';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-limitmove-'));
const data = path.join(dir, 'data');
process.env.TASKDESK_DATA = data;
process.env.HOME = dir;
process.env.TASKDESK_CLAUDE = path.join(dir, 'no-claude');
process.env.TASKDESK_CODEX_SYSTEM_CHECK = process.execPath; // Codex looks installed, so it has room once not limited
delete process.env.TASKDESK_MODE;
delete process.env.OPENAI_API_KEY; // a key would make Codex pay per use
fs.mkdirSync(path.join(data, 'events'), { recursive: true });
const CODEX = { id: 'codex', kind: 'codex', name: 'OpenAI Codex', models: ['gpt-test'] };
const OPENROUTER = { id: 'openrouter', kind: 'openrouter', name: 'OpenRouter', key: 'OPENROUTER_API_KEY', models: ['vendor/test-model'] };
fs.writeFileSync(path.join(data, 'providers.json'), JSON.stringify([CODEX, OPENROUTER]));

const store = await import('./store.ts');
const { isRunning, returnFromLimit } = await import('./runner.ts');
const { register } = await import('./routes/tasks.ts');
const { Router } = await import('./routes/router.ts');
const { LOCAL_CTX } = await import('./ctx.ts'); // the person's own request in single-user mode

let api: http.Server;
let base = '';
before(async () => {
  const router = new Router();
  register(router);
  api = http.createServer((req, res) => void router.handle(LOCAL_CTX, req, res, new URL(req.url ?? '/', 'http://localhost')));
  await new Promise<void>((r) => api.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(api.address() as { port: number }).port}`;
});
after(() => {
  api?.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

/** A task on `provider` (undefined: Claude) with `model`, plus any other fields. */
function taskOn(provider: string | undefined, model: string, fields: Partial<Task> = {}) {
  const t = store.createTask({ prompt: 'p', cwd: dir, model });
  store.updateTask(t.id, { provider, model, status: 'input', ...fields });
  return t.id;
}
const atLimit = (provider: string | undefined, model: string, fields: Partial<Task> = {}) => taskOn(provider, model, { pending: 'limit', ...fields });

async function move(id: string, provider: string, model: string) {
  const r = await fetch(`${base}/api/tasks/${id}/model`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ provider, model }) });
  assert.equal(r.status, 200, await r.clone().text());
}
/** returnFromLimit skips a task while its turn runs: wait for the turn the move started to end. */
const turnEnded = (id: string) => until(`the turn of ${id} ended`, () => !isRunning(id));
/** The turn on the new provider ended and the task waits for a reply (here that turn stops on a missing key and
 *  waits at the limit again; returnFromLimit would then start a turn on the home, a real agent on this computer). */
async function betweenTurns(id: string) {
  await turnEnded(id);
  store.updateTask(id, { pending: 'reply' });
}
const done = async (id: string) => {
  await turnEnded(id);
  store.deleteTask(id);
};
/** The text of the task's last provider row in the chat. */
const lastModelRow = (id: string) => store.getEvents(id).flatMap((e) => (e.kind === 'activity' && e.act === 'provider' ? [e.text] : [])).at(-1);

test('codex at its limit to openrouter names codex and goes back to it', async () => {
  const id = atLimit('codex', 'gpt-test');
  await move(id, 'openrouter', 'vendor/test-model');
  assert.deepEqual(store.getTask(id)!.limitFrom, { provider: 'codex', model: 'gpt-test' });
  assert.equal(lastModelRow(id), 'Model: test-model · OpenRouter; back to OpenAI Codex when it has room');
  await betweenTurns(id);
  returnFromLimit();
  const t = store.getTask(id)!;
  assert.deepEqual({ provider: t.provider, model: t.model }, { provider: 'codex', model: 'gpt-test' });
  await done(id);
});

test('claude at its limit on this computer saves the reset time', async () => {
  const id = atLimit(undefined, 'opus', { limitResetsAt: 1_900_000_000_000 });
  await move(id, 'openrouter', 'vendor/test-model');
  assert.deepEqual(store.getTask(id)!.limitFrom, { provider: 'claude', model: 'opus', until: 1_900_000_000_000 });
  await done(id);
});

test('no home: a pick outside a limit, a pay-per-use provider, a removed provider', async () => {
  const cases = [
    taskOn('openrouter', 'vendor/test-model', { limitFrom: { provider: 'codex', model: 'gpt-test' } }),
    atLimit('openrouter', 'vendor/test-model'),
    atLimit('gone-provider', 'x'),
  ];
  for (const id of cases) {
    await move(id, 'claude', 'opus');
    assert.equal(store.getTask(id)!.limitFrom, null);
    assert.equal(lastModelRow(id), 'Model: Opus 5.5');
    await done(id);
  }
});
