// Automatic re-login (relogin.ts): who does it, one task per person, at most one run per account per RETRY_MS, off
// switch. The run itself is the agent's (reloginRunPrompt); no Claude Code runs here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-relogin-'));
process.env.TASKDESK_DATA = path.join(dir, 'data');
process.env.HOME = dir;
process.env.TASKDESK_MODE = 'server';
process.env.TASKDESK_CLAUDE = path.join(dir, 'no-claude');
process.env.TASKDESK_PEOPLE_HOME = path.join(dir, 'home');
fs.mkdirSync(path.join(dir, 'data', 'events'), { recursive: true });
const person = (id: string, name: string, admin: boolean) => ({
  id,
  name,
  logins: [`${id}@example.com`],
  linuxUser: `td-${id}`,
  admin,
  git: { name, email: `${id}@example.com` },
  gateway: { port: 7400 },
  accountOrder: [],
  allowAgentWake: 'no',
});
fs.writeFileSync(path.join(process.env.TASKDESK_DATA, 'people.json'), JSON.stringify({ people: [person('ann', 'Ann', true), person('bob', 'Bob', false)] }));

const store = await import('./store.ts');
const { requestRelogin, reloginPerson, RETRY_MS } = await import('./relogin.ts');

const sent: { taskId: string; text: string }[] = [];
const deliver = (taskId: string, text: string) => void sent.push({ taskId, text });

test('who signs in again: the owner when a person, else the first admin', () => {
  assert.equal(reloginPerson('bob'), 'bob');
  assert.equal(reloginPerson('company'), 'ann');
  assert.equal(reloginPerson('nobody'), 'ann');
  // The person whose task hit it (or who asked) wins: a company account goes to them, not to the admin.
  assert.equal(reloginPerson('company', 'bob'), 'bob');
  assert.equal(reloginPerson('company', 'ghost'), 'ann');
});

test('a rejected account gets one run in the person\'s re-login task, then waits RETRY_MS', () => {
  const now = 1_000_000_000_000;
  const id = requestRelogin({ id: 'acme', email: 'claude@acme.test', owner: 'company' }, deliver, { now });
  assert.ok(id);
  const t = store.getTask(id!)!;
  assert.equal(t.title, 'Claude account re-login');
  assert.equal(t.owner, 'ann');
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /claude@acme\.test/);
  assert.match(sent[0].text, /\/api\/accounts\/add/);
  // Again within RETRY_MS: nothing (no loop on a sign-in that keeps failing) …
  assert.equal(requestRelogin({ id: 'acme', email: 'claude@acme.test', owner: 'company' }, deliver, { now: now + 60_000 }), null);
  assert.equal(sent.length, 1);
  // … unless asked (POST /api/accounts/:id/relogin), and after RETRY_MS. Same task each time.
  assert.equal(requestRelogin({ id: 'acme', email: 'claude@acme.test', owner: 'company' }, deliver, { now: now + 60_000, force: true }), id);
  assert.equal(requestRelogin({ id: 'acme', email: 'claude@acme.test', owner: 'company' }, deliver, { now: now + 60_000 + RETRY_MS }), id);
  assert.equal(sent.length, 3);
  // Another person's own account: their own task.
  const bobs = requestRelogin({ id: 'bob-own', email: 'bob@acme.test', owner: 'bob' }, deliver, { now });
  assert.notEqual(bobs, id);
  assert.equal(store.getTask(bobs!)!.owner, 'bob');
  // A company account hit by Bob's task: Bob's task, not the admin's.
  assert.equal(requestRelogin({ id: 'acme-2', email: 'claude-2@acme.test', owner: 'company' }, deliver, { now, person: 'bob' }), bobs);
});

test('TASKDESK_RELOGIN=off turns it off', () => {
  process.env.TASKDESK_RELOGIN = 'off';
  try {
    assert.equal(requestRelogin({ id: 'other', email: 'x@acme.test', owner: 'company' }, deliver, { force: true }), null);
  } finally {
    delete process.env.TASKDESK_RELOGIN;
  }
});

test('without cua_mac or with the Mac offline the run tries again at most three times in a row', async () => {
  const { reloginRunPrompt } = await import('./prompts.ts');
  const text = reloginRunPrompt('claude@acme.test');
  assert.match(text, /Try the sign-in of claude@acme\.test again \(retry 1 of 3\)/);
  assert.match(text, /After retry 3 of 3, set none/);
});
