// Live accesses and End now in the app (liveaccess.ts, routes/approvals.ts): the list of what still runs (a protected
// account's access, approved website logins, a computer grant), the person's own End now for each, and that an agent
// (the `api` tool, a task's via) can read the list but never end anything. A single-user install: person ''.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-liveaccess-'));
const data = path.join(dir, 'data');
fs.mkdirSync(path.join(data, 'events'), { recursive: true });
process.env.TASKDESK_DATA = data;
process.env.HOME = dir;
process.env.TASKDESK_MOBILE = '0';
process.env.TASKDESK_CLAUDE = path.join(dir, 'no-claude');
// A computer grant approved earlier (for every task, 2 hours): the server's own record of it.
const macGrant = { id: 'mac_0123456789ab', person: '', taskId: 't-mac', taskTitle: 'Build the app', mac: 'mac-1', scopes: ['shell', 'session', 'tools'], minutes: 30, reason: 'xcodebuild', createdAt: Date.now() - 60_000, state: 'active', until: Date.now() + 2 * 3600_000, allTasks: true, by: 'phone', rev: 1 };
fs.writeFileSync(path.join(data, 'mac-guard.json'), JSON.stringify([macGrant]));

const v = await import('./vault.ts');
const sl = await import('./sitelogins.ts');
const guard = await import('./macguard.ts');
const { callApi } = await import('./tools.ts');
const { LOCAL_CTX } = await import('./ctx.ts');

type Live = import('./liveaccess.ts').LiveAccess;
const TOKEN = 'eyJ0eXAiOiJKV1QiLCJhbGciOiJSUzI1NiJ9.fake-access-token';
const viaTask: import('./ctx.ts').Ctx = { ...LOCAL_CTX, via: 'task-1' };
const taskAgent: import('./ctx.ts').Ctx = { person: null, actor: { kind: 'agent', taskId: 'task-1', person: '' } } as never;
const live = async (ctx = LOCAL_CTX) => ((await callApi(ctx, 'GET', '/api/approvals/live')).body as { live: Live[] }).live;
const end = (kind: string, id: string, ctx = LOCAL_CTX) => callApi(ctx, 'POST', '/api/approvals/end', { kind, id });

// A protected account's access the phone approved, and an open request that waits for it.
const acc = v._addAccount('', 'microsoft', 'someone@example.com');
const accGrant = v.request({ person: '', taskId: 't-mail', taskTitle: 'Read the mail', account: acc, reason: 'Find the letter', minutes: 15 });
v.approve('', accGrant.id, TOKEN, 3600, 'Mail.Read');
const open = v.request({ person: '', taskId: 't-other', taskTitle: 'Other', account: acc, reason: 'Another look', minutes: 15 });
// A key that asks you, approved on the computer (the grant object is the store's own: made live here).
const key = sl.requestSecret({ person: '', taskId: 't-key', taskTitle: 'Deploy', reason: 'deploy key', item: { vault: 'ops', id: 'item1', name: 'Deploy key' }, site: 'deploy.example.com' });
Object.assign(key, { state: 'active', until: Date.now() + 3600_000, by: 'mac' });

test('the list shows each live access with what it opens, never a token; an open request is not in it', async () => {
  const l = await live();
  assert.deepEqual(l.map((a) => a.kind).sort(), ['account', 'computer', 'login']);
  const a = l.find((x) => x.kind === 'account')!;
  assert.equal(a.id, accGrant.id);
  assert.equal(a.what, 'read');
  assert.equal(a.taskTitle, 'Read the mail');
  assert.ok(!l.some((x) => x.id === open.id), 'a request is not live');
  const k = l.find((x) => x.kind === 'login')!;
  assert.equal(k.what, 'key');
  assert.equal(k.by, 'mac');
  const c = l.find((x) => x.kind === 'computer')!;
  assert.equal(c.taskId, '', 'a grant for every task names no task');
  assert.deepEqual(c.scopes, ['shell', 'session', 'tools']);
  assert.ok(!JSON.stringify(l).includes(TOKEN));
  // An agent may read it (it ends nothing).
  assert.equal((await live(viaTask)).length, 3);
});

test('an agent never ends an access: neither through the api tool nor as a task agent', async () => {
  for (const ctx of [viaTask, taskAgent]) {
    const r = await end('account', accGrant.id, ctx);
    assert.equal(r.status, 403);
    assert.match(String((r.body as { error: string }).error), /Only the person/);
  }
  assert.equal(v.getGrant(accGrant.id)?.state, 'active');
  assert.equal(v.accessOf(accGrant.id)?.token, TOKEN, 'the access still works');
});

test("the person's End now ends each kind at once, and only a live one", async () => {
  let r = await end('account', accGrant.id);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(v.getGrant(accGrant.id)?.state, 'ended');
  assert.equal(v.getGrant(accGrant.id)?.endedBy, 'app');
  assert.equal(v.accessOf(accGrant.id), null, 'the token is gone');
  assert.equal((r.body as { live: Live[] }).live.length, 2);

  r = await end('login', key.id);
  assert.equal(r.status, 200);
  assert.equal(sl.getLoginGrant(key.id)?.state, 'ended');
  assert.equal(sl.getLoginGrant(key.id)?.endedBy, 'app');

  // The computer is not connected: the server stops attaching the grant at once (it drops it there at its hello).
  r = await end('computer', macGrant.id);
  assert.equal(r.status, 200);
  assert.equal(guard.getMacGrant(macGrant.id)?.state, 'ended');
  assert.equal(guard.getMacGrant(macGrant.id)?.endedBy, 'app');
  assert.deepEqual(await live(), []);

  // Again, a wrong kind, an open request: refused, nothing decided.
  assert.equal((await end('account', accGrant.id)).status, 400);
  assert.equal((await end('login', open.id)).status, 400);
  assert.equal((await end('account', open.id)).status, 400);
  assert.equal(v.getGrant(open.id)?.state, 'pending', 'an open request stays for the phone to decide');
  assert.equal((await end('account', '')).status, 400);
});
