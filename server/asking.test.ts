// Task.asking: a card that waits for the person puts the task under Needs input, also while its agent still works
// (a split proposal, a question card from before); answered, closed or still with the orchestrator, it does not.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-asking-'));
fs.mkdirSync(path.join(dir, 'data', 'events'), { recursive: true });
process.env.TASKDESK_DATA = path.join(dir, 'data');
process.env.HOME = dir;
process.env.TASKDESK_MOBILE = '0';
process.env.TASKDESK_CLAUDE = path.join(dir, 'no-claude');

const store = await import('./store.ts');
const { proposeSplit } = await import('./streams.ts');
const { viewOf } = await import('./push.ts');

const card = { kind: 'ask' as const, question: 'Q?', options: [], links: [], commands: [] };

test('a split card while the agent works keeps it in Working; once the agent stops it is under Needs input', () => {
  const t = store.createTask({ prompt: 'p', cwd: dir, model: 'm' });
  store.updateTask(t.id, { status: 'working', busy: true, pending: null });
  assert.equal(viewOf(store.getTask(t.id)!), 'working');
  assert.equal(proposeSplit(store.getTask(t.id)!, { title: 'Other', brief: 'b', reason: 'r' }).ok, true);
  assert.equal(viewOf(store.getTask(t.id)!), 'working');
  store.updateTask(t.id, { status: 'input', busy: false, pending: 'reply' });
  assert.equal(store.getTask(t.id)!.asking, true);
  assert.equal(viewOf(store.getTask(t.id)!), 'input');
  const ask = store.getEvents(t.id).find((e) => e.kind === 'ask')!;
  store.patchEvent(t.id, ask.id, { answered: true });
  assert.equal(store.getTask(t.id)!.asking, false);
});

test('a card the orchestrator still decides on, or a closed one, does not count', () => {
  const t = store.createTask({ prompt: 'p', cwd: dir, model: 'm' });
  store.updateTask(t.id, { status: 'working', busy: true, pending: null });
  const ev = store.addEvent(t.id, { ...card, deciding: true });
  assert.equal(!!store.getTask(t.id)!.asking, false);
  store.patchEvent(t.id, ev.id, { deciding: false });
  assert.equal(store.getTask(t.id)!.asking, true);
  store.patchEvent(t.id, ev.id, { answered: true, closed: 'No longer needed.' });
  assert.equal(store.getTask(t.id)!.asking, false);
  // An answer-only turn opens the card again.
  store.patchEvent(t.id, ev.id, { answered: false, closed: undefined });
  assert.equal(store.getTask(t.id)!.asking, true);
});

test('a new card on a task in Later brings it back to Needs input; one already open when it was put away does not', () => {
  const t = store.createTask({ prompt: 'p', cwd: dir, model: 'm' });
  store.updateTask(t.id, { status: 'input', pending: 'done', remindAt: Date.now() + 3_600_000 });
  assert.equal(viewOf(store.getTask(t.id)!), 'reminders');
  const ev = store.addEvent(t.id, card);
  assert.equal(store.getTask(t.id)!.remindAt, null);
  assert.equal(viewOf(store.getTask(t.id)!), 'input');
  // Put away (H) with that card still open: it stays in Later.
  store.updateTask(t.id, { remindAt: Date.now() + 3_600_000 });
  store.patchEvent(t.id, ev.id, { mac: {} });
  assert.equal(viewOf(store.getTask(t.id)!), 'reminders');
});

test('a new result or error clears a reminder; an existing result can be put in Later', () => {
  const t = store.createTask({ prompt: 'p', cwd: dir, model: 'm' });
  store.updateTask(t.id, { status: 'working', busy: true, pending: null, remindAt: Date.now() + 3_600_000 });
  assert.equal(viewOf(store.getTask(t.id)!), 'working');
  store.updateTask(t.id, { status: 'input', busy: false, pending: 'done' });
  assert.equal(store.getTask(t.id)!.remindAt, null);
  assert.equal(viewOf(store.getTask(t.id)!), 'input');
  store.updateTask(t.id, { remindAt: Date.now() + 3_600_000 });
  store.updateTask(t.id, { pending: 'done', costUsd: 2 });
  assert.equal(viewOf(store.getTask(t.id)!), 'reminders', 'already done when put away');
  store.updateTask(t.id, { pending: 'reply' });
  assert.equal(viewOf(store.getTask(t.id)!), 'reminders', 'a plain reply stays in Later');
  store.updateTask(t.id, { pending: 'error' });
  assert.equal(viewOf(store.getTask(t.id)!), 'input');
});

test('a done report keeps a reminder with a follow-up for the agent; an error still ends it', () => {
  const later = Date.now() + 3_600_000;
  const t = store.createTask({ prompt: 'p', cwd: dir, model: 'm' });
  store.updateTask(t.id, { status: 'working', busy: true, pending: null, remindAt: later, remindThen: { reply: 'Try again' } });
  store.updateTask(t.id, { status: 'input', busy: false, pending: 'done' });
  assert.equal(store.getTask(t.id)!.remindAt, later, 'the agent goes on then');
  assert.deepEqual(store.getTask(t.id)!.remindThen, { reply: 'Try again' });
  assert.equal(viewOf(store.getTask(t.id)!), 'reminders');
  const u = store.createTask({ prompt: 'p', cwd: dir, model: 'm' });
  store.updateTask(u.id, { status: 'working', busy: true, pending: null, remindAt: later, remindThen: { reply: 'Try again' } });
  store.updateTask(u.id, { status: 'input', busy: false, pending: 'error' });
  assert.equal(store.getTask(u.id)!.remindAt, null, 'an error needs the person now');
  assert.equal(store.getTask(u.id)!.remindThen, undefined, 'and takes the follow-up with it');
  assert.equal(viewOf(store.getTask(u.id)!), 'input');
  // The same turn reports done (the reminder stays), then ends with an error: that error needs the person too.
  const v = store.createTask({ prompt: 'p', cwd: dir, model: 'm' });
  store.updateTask(v.id, { status: 'working', busy: true, pending: null, remindAt: later, remindThen: { reply: 'Try again' } });
  store.updateTask(v.id, { pending: 'done' });
  assert.equal(store.getTask(v.id)!.remindAt, later);
  store.updateTask(v.id, { status: 'input', busy: false, pending: 'error' });
  assert.equal(store.getTask(v.id)!.remindAt, null, 'an error after the done report ends it');
  assert.equal(viewOf(store.getTask(v.id)!), 'input');
  // A task that already showed an error keeps it in Later when put away (only a new result ends the reminder).
  store.updateTask(v.id, { remindAt: later });
  store.updateTask(v.id, { pending: 'error' });
  assert.equal(store.getTask(v.id)!.remindAt, later, 'the same error again is nothing new');
});

test('viewAt: a task keeps its place while it stays in a list and moves to the top when it comes into another', async () => {
  const t = store.createTask({ prompt: 'p', cwd: dir, model: 'm' });
  store.updateTask(t.id, { status: 'working', busy: true, pending: null });
  const since = store.getTask(t.id)!.viewAt!;
  await new Promise((r) => setTimeout(r, 5));
  store.updateTask(t.id, { costUsd: 1, busy: false });
  assert.equal(store.getTask(t.id)!.viewAt, since, 'still Working: same place');
  store.updateTask(t.id, { status: 'input', pending: 'done' });
  assert.ok(store.getTask(t.id)!.viewAt! > since, 'into Needs input: newest');
  const back = Date.now() + 60_000;
  store.updateTask(t.id, { remindAt: back });
  const hidden = store.getTask(t.id)!.viewAt!;
  await new Promise((r) => setTimeout(r, 5));
  store.updateTask(t.id, { remindAt: null });
  assert.ok(store.getTask(t.id)!.viewAt! > hidden, 'back from a reminder: newest');
});
