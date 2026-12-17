// The server's security hardening from the app (serversecurity.ts, /api/server-security in routes/update.ts): the
// service only leaves a plain word for root and reads root's status file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-security-'));
const data = path.join(dir, 'data');
fs.mkdirSync(path.join(data, 'events'), { recursive: true });
process.env.TASKDESK_DATA = data;
process.env.HOME = dir;
process.env.TASKDESK_MODE = 'server';
process.env.TASKDESK_MOBILE = '0';
process.env.TASKDESK_BROWSER = 'off';
process.env.TASKDESK_RETRO = 'off';
process.env.TASKDESK_CLAUDE = path.join(dir, 'no-claude');
const STATUS = path.join(dir, 'status.json');
process.env.TASKDESK_SECURITY_STATUS = STATUS;
const person = (id: string, admin: boolean) => ({ id, name: id, linuxUser: `td-${id}`, admin, git: { name: id, email: `${id}@example.com` }, gateway: { port: 7400 }, accountOrder: [], allowAgentWake: 'no' });
fs.writeFileSync(path.join(data, 'people.json'), JSON.stringify({ people: [person('ann', true), person('bob', false)] }));

const s = await import('./serversecurity.ts');
const { callApi } = await import('./tools.ts');
const ctx = (p: string) => ({ person: p, actor: { kind: 'person' as const, person: p } });
const agentOf = (p: string) => ({ person: p, actor: { kind: 'agent' as const, taskId: 't1', person: p } });

test('parseSecurity: missing = not installed; odd values left out; seconds become ms', () => {
  assert.deepEqual(s.parseSecurity(null), { installed: false });
  assert.deepEqual(s.parseSecurity('not json'), { installed: true });
  const p = s.parseSecurity(JSON.stringify({ state: 'weird', action: 'rm -rf', at: 1700000000, network: 'mesh', firewall: 'yes', updates: true, ssh: 'public', revertAt: 1700000600000, ports: [{ proto: 'tcp', port: 22, addr: '0.0.0.0', exposure: 'open', what: 'sshd' }, { proto: 'icmp', port: 1, exposure: 'open' }, { proto: 'udp', port: 70000, exposure: 'open' }] }));
  assert.equal(p.state, undefined);
  assert.equal(p.action, undefined);
  assert.equal(p.at, 1700000000000);
  assert.equal(p.firewall, undefined);
  assert.equal(p.updates, true);
  assert.equal(p.revertAt, 1700000600000);
  assert.deepEqual(p.ports, [{ proto: 'tcp', port: 22, addr: '0.0.0.0', exposure: 'open', what: 'sshd' }]);  assert.equal(p.network, 'mesh');
  assert.equal(s.parseSecurity(JSON.stringify({ network: 'tailscale' })).network, undefined, 'only the Taskdesk network');
});

test('securityRequest and securityDone', () => {
  assert.equal(s.securityRequest({ action: 'apply' }), 'apply');
  assert.equal(s.securityRequest({ action: 'apply', closeSsh: true }), 'apply-close-ssh');
  assert.equal(s.securityRequest({ action: 'check' }), 'check');
  assert.equal(s.securityRequest({ action: 'undo' }), 'undo');
  assert.match(s.securityRequest({ action: 'apply-close-ssh' }), /action must be/);
  assert.match(s.securityRequest({ action: 'undo', closeSsh: true }), /apply only/);
  assert.match(s.securityRequest({ action: 'apply', closeSsh: 'yes' }), /true or false/);
  assert.equal(s.securityDone({ installed: true, hardened: true, firewall: true, updates: true }), true);
  assert.equal(s.securityDone({ installed: true, hardened: true, firewall: false, updates: true }), false);
});

test('the route: admins only, never without the root side, the request is one word in the data folder', async () => {
  assert.deepEqual((await callApi(ctx('ann'), 'GET', '/api/server-security')).body, { installed: false });
  assert.equal((await callApi(ctx('ann'), 'POST', '/api/server-security', { action: 'apply' })).status, 409, 'not installed: nothing to start it');
  fs.writeFileSync(STATUS, JSON.stringify({ state: 'done', action: 'check', network: 'mesh', firewall: false }));
  assert.equal((await callApi(ctx('bob'), 'POST', '/api/server-security', { action: 'apply' })).status, 403);
  assert.equal((await callApi(ctx('bob'), 'GET', '/api/server-security')).status, 403);
  assert.equal((await callApi(ctx('ann'), 'POST', '/api/server-security', { action: 'nuke' })).status, 400);
  // The admin's agent may harden (apply, check) ...
  const store = await import('./store.ts');
  const t = store.createTask({ prompt: 'Set up', cwd: dir, model: 'opus', owner: 'ann' } as never);
  const agent = { person: 'ann', actor: { kind: 'agent' as const, taskId: t.id, person: 'ann' } };
  const r = await callApi(agent, 'POST', '/api/server-security', { action: 'apply' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(fs.readFileSync(path.join(data, 'security', 'request'), 'utf8'), 'apply\n');
  assert.equal((r.body as { pending: string }).pending, 'apply');
  assert.deepEqual(fs.readdirSync(path.join(data, 'security')), ['request'], 'no temp file left');
  fs.rmSync(path.join(data, 'security', 'request'));
  // ... but closing SSH, undo and confirm are the person's click: the agent only gets a card up (once).
  const close = await callApi(agent, 'POST', '/api/server-security', { action: 'apply', closeSsh: true });
  assert.equal(close.status, 202, JSON.stringify(close.body));
  assert.ok(!fs.existsSync(path.join(data, 'security', 'request')), 'nothing asked of root yet');
  assert.match(String((await callApi(agent, 'POST', '/api/server-security', { action: 'undo' })).body && ((await callApi(agent, 'POST', '/api/server-security', { action: 'undo' })).body as { note: string }).note), /still open/);
  assert.equal((await callApi({ ...agentOf('ann'), via: { taskId: 'x' } } as never, 'POST', '/api/server-security', { action: 'undo' })).status, 403);
  const card = store.getEvents(t.id).find((e) => e.kind === 'ask' && (e as { proposal?: { kind: string } }).proposal?.kind === 'security') as { id: string; options: { reply: string }[] };
  assert.ok(card);
  // The agent cannot answer its own card; the person's click asks root.
  assert.equal((await callApi(agent, 'POST', `/api/tasks/${t.id}/reply`, { text: 'security-yes', askId: card.id })).status, 403);
  assert.ok(!fs.existsSync(path.join(data, 'security', 'request')));
  const yes = await callApi(ctx('ann'), 'POST', `/api/tasks/${t.id}/reply`, { text: 'security-yes', askId: card.id });
  assert.equal(yes.status, 200, JSON.stringify(yes.body));
  assert.equal(fs.readFileSync(path.join(data, 'security', 'request'), 'utf8'), 'apply-close-ssh\n');
  // The person themselves asks directly.
  assert.equal((await callApi(ctx('ann'), 'POST', '/api/server-security', { action: 'confirm' })).status, 200);
  assert.equal(fs.readFileSync(path.join(data, 'security', 'request'), 'utf8'), 'confirm\n');
});

test('the setup item: n/a without the root side, open until hardened, done after', async () => {
  fs.rmSync(STATUS, { force: true });
  const items = async () => ((await callApi(ctx('ann'), 'GET', '/api/setup-items')).body as { items: { id: string; state: string }[] }).items.find((i) => i.id === 'security');
  const a = await items();
  assert.ok(a, 'the item shows on a server');
  fs.writeFileSync(STATUS, JSON.stringify({ state: 'done', firewall: false }));
  const b = await items();
  assert.notEqual(b!.state, 'done');
  fs.writeFileSync(STATUS, JSON.stringify({ state: 'done', hardened: true, firewall: true, updates: true }));
  assert.equal((await items())!.state, 'done');
});

test('a card answered yes before the root side is set up stays open (409), nothing asked of root', async () => {
  const store = await import('./store.ts');
  fs.rmSync(STATUS, { force: true });
  fs.rmSync(path.join(data, 'security', 'request'), { force: true });
  const t = store.createTask({ prompt: 'Harden', cwd: dir, model: 'opus', owner: 'ann' } as never);
  const agent = { person: 'ann', actor: { kind: 'agent' as const, taskId: t.id, person: 'ann' } };
  assert.equal((await callApi(agent, 'POST', '/api/server-security', { action: 'apply', closeSsh: true })).status, 202);
  const card = store.getEvents(t.id).find((e) => e.kind === 'ask' && (e as { proposal?: { kind: string } }).proposal?.kind === 'security') as { id: string; answered?: boolean };
  const yes = await callApi(ctx('ann'), 'POST', `/api/tasks/${t.id}/reply`, { text: 'security-yes', askId: card.id });
  assert.equal(yes.status, 409, JSON.stringify(yes.body));
  assert.ok(!fs.existsSync(path.join(data, 'security', 'request')));
  const after = store.getEvents(t.id).find((e) => e.id === card.id) as { answered?: boolean };
  assert.ok(!after.answered, 'the card stays open');
});
