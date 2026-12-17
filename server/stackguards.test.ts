// Decision-stack picks/undo/close and card questions are the person's own clicks: agents get 403.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-stackguards-'));
fs.mkdirSync(path.join(dir, 'data', 'events'), { recursive: true });
process.env.TASKDESK_DATA = path.join(dir, 'data');
process.env.HOME = dir;
process.env.TASKDESK_MOBILE = '0';
process.env.TASKDESK_CLAUDE = path.join(dir, 'no-claude');

const store = await import('./store.ts');
const sf = await import('./stackflow.ts');
const { callApi } = await import('./tools.ts');

test('agents cannot pick, undo, close or ask on stack cards; the person still can', async () => {
  const cwd = path.join(dir, 'work');
  fs.mkdirSync(cwd, { recursive: true });
  const task = store.createTask({ prompt: 'Review PRs', cwd, model: 'opus', title: 'Review' });
  const made = sf.changeStack(task.id, {
    title: 'My stack',
    add: [{ id: 'c1', question: 'Merge PR #1?', options: [{ label: 'Merge' }, { label: 'Decline' }] }],
  });
  assert.equal(made.error, undefined, made.text);
  const stack = sf.currentStack(task.id)!;
  const agent = { person: null as string | null, actor: { kind: 'system' as const }, via: task.id };
  for (const [action, body] of [
    ['stack-pick', { stack: stack.id, card: 'c1', option: 0, rev: 1 }],
    ['stack-undo', { stack: stack.id, card: 'c1' }],
    ['stack-close', { stack: stack.id }],
    ['stack-ask', { stack: stack.id, card: 'c1', text: 'Why merge?' }],
    ['explain', { cardId: 'c1', index: 0, text: 'Why?' }],
  ] as [string, Record<string, unknown>][]) {
    assert.equal((await callApi(agent, 'POST', `/api/tasks/${task.id}/${action}`, body)).status, 403, action);
  }
  const person = { person: null as string | null, actor: { kind: 'system' as const } };
  assert.equal((await callApi(person, 'POST', `/api/tasks/${task.id}/stack-ask`, { stack: stack.id, card: 'nope', text: 'Why?' })).status, 400);
});
