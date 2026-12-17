// A snoozed Inbox conversation whose mail comes back into the Gmail inbox: the thread comes back and its linked
// session's reminder is cleared too, so the task does not stay hidden in Scheduled/Reminders.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-mirror-snooze-'));
fs.mkdirSync(path.join(dir, 'data', 'events'), { recursive: true });
process.env.TASKDESK_DATA = path.join(dir, 'data');
process.env.HOME = dir;
process.env.TASKDESK_MOBILE = '0';
process.env.TASKDESK_INBOX_SYNC = 'off';
process.env.TASKDESK_CLAUDE = path.join(dir, 'no-claude');
process.env.TASKDESK_KIT_SECRETS = 'file';

const inbox = await import('./inbox.ts');
const store = await import('./store.ts');

test('a snoozed thread back in the Gmail inbox clears its session reminder too', () => {
  const src = inbox.addSource(null, { channel: 'email', account: 'me@example.com', connector: 'google-mirror' }).source;
  const t = inbox.upsertThread(null, { source: src.id, ext: 'mirror1', subject: 'Offer', people: ['Ann'], messages: [{ id: 'm1', from: 'Ann', at: 1000, text: 'Offer?' }] });
  const task = store.createTask({ prompt: 'x', cwd: dir, model: 'm', channel: 'inbox', title: 'Ann' });
  store.updateTask(task.id, { status: 'input', listed: true });
  inbox.linkThreadTask(null, t.id, task.id);
  const until = Date.now() + 6 * 3600_000;
  const afterSnooze = inbox.updateThread(null, t.id, { snoozeUntil: until, state: 'done' }, 'person');
  inbox.snoozeSession(afterSnooze);
  assert.equal(store.getTask(task.id)?.remindAt, until, 'snoozing sets the session reminder');

  const r = inbox.applyMirror(null, src.id, { inbox: ['mirror1'], unread: [], complete: true }, Date.now() + 1000);
  const th = inbox.findThread(null, t.id)!;
  const tk = store.getTask(task.id)!;
  assert.equal(r.changed, 1);
  assert.equal(th.snoozeUntil, undefined, 'the thread comes back');
  assert.equal(th.state, 'needs');
  assert.equal(tk.remindAt ?? null, null, 'the session reminder is cleared');
  assert.ok(r.back.some((x) => x.id === t.id));
});
