// SMS codes from the iPhone: a request per task + site, approval only with a code, one fill per approval, the code
// never in the agent's text, and the time limits.
import { after, test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.TASKDESK_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'td-sms-'));
const sms = await import('./smscode.ts');
const flow = await import('./smsflow.ts');
import type { FillRequest } from './loginfill.ts';

// The module's timers are unref'd (they never hold the service open): keep the loop alive while a call waits.
const keep = setInterval(() => {}, 1_000);
after(() => clearInterval(keep));

const CODE = '482913';
const ctx = { person: 'alice', taskId: 't1', taskTitle: 'TK login', name: 'Alice' };
let url = 'https://login.tk.de/auth/sms';
let fills: FillRequest[] = [];
const deps = (waitMs = 50) => ({
  tab: async () => ({ profile: 'default', targetId: 'T', url, title: 'TK' }) as never,
  fill: async (_p: string, _t: string, req: FillRequest) => {
    fills.push(req);
    return { ok: true, host: new URL(url).hostname, filled: ['otp' as const], fields: { username: false, password: false, otp: true }, submitted: req.submit };
  },
  waitMs,
});

beforeEach(() => {
  sms._resetSms();
  fills = [];
  url = 'https://login.tk.de/auth/sms';
});

test('asks, waits, and types the approved code once', async () => {
  const p = flow.smsCode(ctx, { reason: 'Sign in to TK', from: 'TK' }, deps(2_000));
  await new Promise((r) => setTimeout(r, 20));
  const [req] = sms.smsView('alice');
  assert.equal(req.state, 'pending');
  assert.equal(req.site, 'tk.de');
  assert.equal(req.from, 'TK');
  assert.ok(!('code' in req));
  sms.approveSms('alice', req.id, { code: '482 913', sender: 'TK', via: 'automation' });
  const out = await p;
  assert.ok(!out.isError, out.text);
  assert.ok(!out.text.includes(CODE), 'the agent never sees the code');
  assert.equal(fills.length, 1);
  assert.equal(fills[0].otp, CODE);
  // The site's own frames may hold the field (a code box in a dialog's iframe on another subdomain).
  assert.deepEqual(fills[0].hosts, ['tk.de']);
  assert.equal(fills[0].tabHost, undefined);
  assert.equal(sms.smsView('alice')[0].state, 'used');
  // Used up: a second call asks again.
  const again = await flow.smsCode(ctx, { reason: 'Sign in to TK' }, deps());
  assert.ok(again.waiting);
  assert.equal(fills.length, 1);
});

test('without an answer the call returns waiting; a later call fills', async () => {
  const out = await flow.smsCode(ctx, { reason: 'Sign in to TK' }, deps());
  assert.ok(out.waiting);
  assert.equal(flow.smsWaited(out.waiting!), false);
  sms.approveSms('alice', out.waiting!, { code: CODE });
  const next = await flow.smsCode(ctx, {}, deps());
  assert.ok(!next.isError, next.text);
  assert.equal(fills[0].otp, CODE);
});

test('the same task and site share one open request', async () => {
  const a = await flow.smsCode(ctx, { reason: 'one' }, deps());
  const b = await flow.smsCode(ctx, { reason: 'two' }, deps());
  assert.equal(a.waiting, b.waiting);
  assert.equal(sms.smsView('alice').length, 1);
});

test('needs a reason, https and a real site', async () => {
  assert.ok((await flow.smsCode(ctx, {}, deps())).isError);
  url = 'http://login.tk.de/';
  assert.ok((await flow.smsCode(ctx, { reason: 'x y z' }, deps())).isError);
  url = 'https://127.0.0.1/';
  assert.ok((await flow.smsCode(ctx, { reason: 'x y z' }, deps())).isError);
});

test('a tab on another site gets nothing, and the code stays for the right one', async () => {
  const out = await flow.smsCode(ctx, { reason: 'Sign in to TK' }, deps());
  sms.approveSms('alice', out.waiting!, { code: CODE });
  url = 'https://evil.example/tk.de';
  const wrong = await flow.smsCode(ctx, {}, deps());
  assert.ok(wrong.waiting || wrong.isError);
  assert.equal(fills.length, 0);
  url = 'https://login.tk.de/auth/sms';
  assert.ok(!(await flow.smsCode(ctx, {}, deps())).isError);
  assert.equal(fills[0].otp, CODE);
});

test('only the owner approves, only a code-like value, deny ends it', () => {
  const { req } = sms.requestSms({ ...ctx, reason: 'r', site: 'tk.de', host: 'login.tk.de' });
  assert.throws(() => sms.approveSms('bob', req.id, { code: CODE }));
  assert.throws(() => sms.approveSms('alice', req.id, { code: '12' }));
  assert.throws(() => sms.approveSms('alice', req.id, { code: '<script>' }));
  sms.denySms('alice', req.id);
  assert.equal(sms.getSms(req.id)?.state, 'denied');
  assert.throws(() => sms.approveSms('alice', req.id, { code: CODE }));
});

test('an open request waits for the person, the approved code runs out', () => {
  const t0 = Date.now();
  const { req } = sms.requestSms({ ...ctx, reason: 'r', site: 'tk.de', host: 'login.tk.de' }, t0);
  // Hours later it is still open and can be approved.
  sms.sweepSms(t0 + 6 * 3600_000);
  assert.equal(sms.getSms(req.id)?.state, 'pending');
  assert.equal(sms.smsView('alice', t0 + 6 * 3600_000)[0].until, 0);
  sms.denySms('alice', req.id);
  const { req: b } = sms.requestSms({ ...ctx, reason: 'r', site: 'tk.de', host: 'login.tk.de' }, t0);
  sms.approveSms('alice', b.id, { code: CODE }, t0);
  assert.ok(sms.approvedSms('t1', 'tk.de', t0 + 1000));
  sms.sweepSms(t0 + sms.CODE_MS + 1);
  assert.equal(sms.getSms(b.id)?.state, 'expired');
  assert.equal(sms.takeCode(b.id), null);
});

test('an open request stays open across a restart; an approved code does not', () => {
  const { req } = sms.requestSms({ ...ctx, reason: 'r', site: 'tk.de', host: 'login.tk.de' });
  const { req: b } = sms.requestSms({ ...ctx, taskId: 't2', reason: 'r', site: 'tk.de', host: 'login.tk.de' });
  sms.approveSms('alice', b.id, { code: CODE });
  const file = path.join(process.env.TASKDESK_DATA!, 'sms-requests.json');
  assert.ok(!fs.readFileSync(file, 'utf8').includes(CODE), 'the code is never on disk');
  sms._reloadSms();
  assert.equal(sms.getSms(req.id)?.state, 'pending');
  assert.equal(sms.getSms(b.id)?.state, 'expired');
  assert.equal(sms.takeCode(b.id), null);
  // Approved after the restart: the code goes to the fill as before.
  sms.approveSms('alice', req.id, { code: CODE });
  assert.equal(sms.takeCode(req.id), CODE);
});

test('the task archived or handed over closes its open request', () => {
  const { req } = sms.requestSms({ ...ctx, reason: 'r', site: 'tk.de', host: 'login.tk.de' });
  assert.equal(sms.endTaskSms('t1'), 1);
  assert.equal(sms.getSms(req.id)?.state, 'expired');
  assert.throws(() => sms.approveSms('alice', req.id, { code: CODE }));
});

test('at most a few requests per task in 10 minutes, and at most MAX_OPEN_PER_TASK open ones (the oldest closes)', async () => {
  const base = Date.now();
  for (let i = 0; i < sms.MAX_REQUESTS_10MIN; i++) sms.requestSms({ ...ctx, reason: 'r', site: `s${i}.de`, host: `s${i}.de` }, base + i);
  assert.throws(() => sms.requestSms({ ...ctx, reason: 'r', site: 'more.de', host: 'more.de' }, base + 10), /10 minutes/);
  // The tool says so instead of throwing.
  url = 'https://login.more.de/sms';
  const out = await flow.smsCode(ctx, { reason: 'one more' }, deps());
  assert.equal(out.isError, true);
  assert.match(out.text, /10 minutes/);
  // Spread over hours the open ones stay, up to the cap: then the oldest closes as replaced.
  sms._resetSms();
  const ids: string[] = [];
  for (let i = 0; i <= sms.MAX_OPEN_PER_TASK; i++) ids.push(sms.requestSms({ ...ctx, reason: 'r', site: `o${i}.de`, host: `o${i}.de` }, base + i * 11 * 60_000).req.id);
  assert.equal(sms.getSms(ids[0])?.state, 'expired');
  assert.equal(sms.getSms(ids[0])?.endedBy, 'replaced');
  assert.equal(ids.filter((id) => sms.getSms(id)?.state === 'pending').length, sms.MAX_OPEN_PER_TASK);
});

test('a fill that typed nothing keeps the code for the next call', async () => {
  const out = await flow.smsCode(ctx, { reason: 'Sign in to TK' }, deps());
  sms.approveSms('alice', out.waiting!, { code: CODE });
  // Kept, not sent again: no second "sent from the phone" row or message to the agent (tools.ts).
  const changes: string[] = [];
  sms.onSmsChange((_r, change) => changes.push(change));
  const none = { ...deps(), fill: async (_p: string, _t: string, req: FillRequest) => {
    fills.push(req);
    return { ok: false, host: 'login.tk.de', filled: [], fields: { username: false, password: false, otp: false }, submitted: false, error: 'nofields' as const };
  } };
  const miss = await flow.smsCode(ctx, {}, none);
  assert.ok(miss.isError);
  assert.match(miss.text, /still waits/);
  assert.equal(sms.smsView('alice')[0].state, 'approved');
  assert.deepEqual(changes, ['used', 'returned']);
  const hit = await flow.smsCode(ctx, {}, deps());
  assert.ok(!hit.isError, hit.text);
  assert.equal(fills.at(-1)!.otp, CODE);
  assert.equal(sms.smsView('alice')[0].state, 'used');
});

test('a returned code still ends at its time limit', () => {
  const t0 = Date.now();
  const { req } = sms.requestSms({ person: 'alice', taskId: 't1', taskTitle: 'x', reason: 'Sign in', site: 'tk.de', host: 'login.tk.de' }, t0);
  sms.approveSms('alice', req.id, { code: CODE }, t0);
  assert.equal(sms.takeCode(req.id), CODE);
  assert.equal(sms.returnCode(req.id, CODE, t0 + sms.CODE_MS + 1), false);
  assert.equal(sms.smsView('alice')[0].state, 'used');
});

test('a task that ends while a fill runs does not get its code back', async () => {
  await flow.smsCode(ctx, { reason: 'Sign in to TK' }, deps());
  const [req] = sms.smsView('alice');
  sms.approveSms('alice', req.id, { code: CODE });
  // The task is handed over (or archived) while the fill looks for a field, and the fill finds none.
  const ends = { ...deps(), fill: async () => (sms.endTaskSms('t1'), { ok: false, filled: [], fields: { username: false, password: false, otp: false }, submitted: false }) };
  const out = await flow.smsCode(ctx, {}, ends as never);
  assert.ok(out.isError);
  assert.match(out.text, /used up/);
  assert.equal(sms.approvedSms('t1', 'tk.de'), undefined);
  assert.deepEqual(sms.heldCodes(), []);
});

test('smsView keeps open requests ahead of 20 newer ended ones', () => {
  const t0 = Date.now();
  const { req: open } = sms.requestSms({ ...ctx, taskId: 'open-task', reason: 'r', site: 'tk.de', host: 'login.tk.de' }, t0);
  for (let i = 1; i <= 20; i++) {
    const { req } = sms.requestSms({ ...ctx, taskId: `ended-${i}`, reason: 'r', site: 'tk.de', host: 'login.tk.de' }, t0 + i);
    sms.denySms('alice', req.id);
  }
  const view = sms.smsView('alice', t0 + 25);
  assert.equal(view.length, 20);
  assert.equal(view[0].id, open.id);
  assert.equal(view[0].state, 'pending');
});
