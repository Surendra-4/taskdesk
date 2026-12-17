// Taking back a queued message: only its author, the task's owner, or their own agent; another task's agent gets 403.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-cancelq-guards-'));
const data = path.join(dir, 'data');
fs.mkdirSync(path.join(data, 'events'), { recursive: true });
process.env.TASKDESK_DATA = data;
process.env.TASKDESK_MODE = 'server';
process.env.TASKDESK_MOBILE = '0';
process.env.HOME = dir;
process.env.TASKDESK_CLAUDE = path.join(dir, 'no-claude');

const store = await import('./store.ts');
const { callApi } = await import('./tools.ts');

test('another task agent cannot cancel a queued message; its own agent and person can', async () => {
  const task = store.createTask({ prompt: 'work', cwd: dir, model: 'opus', title: 'Local' });
  store.updateTask(task.id, { status: 'working', busy: true });
  const ev = store.addEvent(task.id, { kind: 'user', text: 'Queued', by: 'person', mode: 'continue', queued: true });
  const foreign = { person: null, actor: { kind: 'system' as const }, via: 'other-task' };
  assert.equal((await callApi(foreign, 'POST', `/api/tasks/${task.id}/cancel-queued`, { eventId: ev.id })).status, 403);
  assert.equal(store.rawEvents(task.id).find((e) => e.id === ev.id)?.kind === 'user' && !(store.rawEvents(task.id).find((e) => e.id === ev.id) as { hidden?: unknown }).hidden, true);
  const own = { person: null, actor: { kind: 'system' as const }, via: task.id };
  assert.equal((await callApi(own, 'POST', `/api/tasks/${task.id}/cancel-queued`, { eventId: ev.id })).status, 200);
  assert.equal((store.rawEvents(task.id).find((e) => e.id === ev.id) as { hidden?: unknown }).hidden, 'cancelled');
});
