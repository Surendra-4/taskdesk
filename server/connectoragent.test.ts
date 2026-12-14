// Shared server: the connector routes (routes/connectors.ts) change the person's connectors only for the person, like
// the level route in logins.ts. A task's agent may read them, but not remove a connector (that drops its level and its
// sealed sign-in), add one, delete keys or rewrite the folder rules; it works with `taskdesk` in its own shell.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { Ctx } from './ctx.ts';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-zz3-'));
const data = path.join(dir, 'data');
const argv = path.join(dir, 'argv');
const FAKE_KIT = `
const fs = require('node:fs');
const [user, ...args] = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(argv)}, user + ' ' + args.join(' ') + '\\n');
const [cmd, sub] = args.filter((a) => !a.startsWith('--') && !a.startsWith('fake-unit='));
if (cmd === 'list') process.stdout.write(JSON.stringify({ connectors: [{ name: 'slack', type: 'stdio', kind: 'key', state: 'off', level: 'never', waitsFor: [], describe: 'Slack' }] }));
else if (cmd === 'secret' && sub === 'list') process.stdout.write(JSON.stringify({ backend: 'file', names: ['SLACK_TOKEN'], items: [] }));
else if (cmd === 'gateway') process.stdout.write(JSON.stringify({ person: 'bob', port: 7392, connectors: [] }));
else console.log('ok');
`;
let base = '';
let server: http.Server;
const agentOfBob: Ctx = { person: 'bob', actor: { kind: 'agent', taskId: 'abcd1234', person: 'bob' } };

before(async () => {
  fs.mkdirSync(data);
  fs.writeFileSync(path.join(dir, 'kit.cjs'), FAKE_KIT);
  fs.writeFileSync(path.join(dir, 'sudo'), `#!/bin/bash\n[ "$1" = -n ] || exit 1\nshift\nexec "$@"\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'taskdesk-as'), `#!/bin/bash
cmd=$1; shift
[ "$cmd" = stop ] && exit 0
user=$1 mode=$2 unit=$3; shift 3
while [ $# -gt 0 ] && [ "$1" != -- ]; do shift 2; done
shift
exec '${process.execPath}' '${dir}/kit.cjs' "$user" "$@"
`, { mode: 0o755 });
  process.env.TASKDESK_RUNAS_SUDO = path.join(dir, 'sudo');
  process.env.TASKDESK_RUNAS_WRAPPER = path.join(dir, 'taskdesk-as');
  process.env.TASKDESK_DATA = data;
  process.env.TASKDESK_MODE = 'server';
  process.env.TASKDESK_PUBLIC_HOSTS = 'td.example.com';
  const person = (id: string, port: number) => ({ id, name: id, logins: [`${id}@example.com`], linuxUser: `td-${id}`, admin: id === 'ann', git: { name: id, email: `${id}@example.com` }, gateway: { port }, accountOrder: [], allowAgentWake: 'no' });
  fs.writeFileSync(path.join(data, 'people.json'), JSON.stringify({ people: [person('ann', 7391), person('bob', 7392)] }));
  const { Router } = await import('./routes/router.ts');
  const connectors = await import('./routes/connectors.ts');
  const logins = await import('./routes/logins.ts');
  const router = new Router();
  connectors.register(router);
  logins.register(router);
  // Every request here is the agent of Bob's task (what the `api` tool hands the router, tools.ts agentCtx).
  server = http.createServer((req, res) => void router.handle(agentOfBob, req, res, new URL(req.url ?? '/', 'http://localhost')));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
after(() => {
  server?.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

function call(method: string, p: string, body?: unknown): Promise<{ status: number; text: string }> {
  const payload = body === undefined ? undefined : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const r = http.request(`${base}${p}`, { method, headers: { host: 'td.example.com', 'content-type': 'application/json' } }, (res) => {
      let text = '';
      res.on('data', (d) => (text += d));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, text }));
    });
    r.on('error', reject);
    r.end(payload);
  });
}
const kitCalls = () => (fs.existsSync(argv) ? fs.readFileSync(argv, 'utf8') : '');

test('control: the agent may not change a connector\'s level (person-only, logins.ts)', async () => {
  const r = await call('POST', '/api/logins/level', { name: 'slack', level: 'free' });
  assert.equal(r.status, 403, r.text);
});

test('the agent may not remove the person\'s connector (it would drop its level and sealed sign-in)', async () => {
  const r = await call('POST', '/api/connectors/remove', { name: 'slack' });
  assert.ok(!/td-bob remove slack/.test(kitCalls()), `the kit removed it for an agent (HTTP ${r.status})`);
  assert.equal(r.status, 403, r.text);
});

test('the agent may not re-add it (registers at "Fills at once" with the kept key)', async () => {
  const r = await call('POST', '/api/connectors/add', { input: 'slack' });
  assert.ok(!/td-bob add slack/.test(kitCalls()), `the kit added it for an agent (HTTP ${r.status})`);
});

test('the agent may not delete the person\'s keys', async () => {
  const r = await call('DELETE', '/api/connectors/keys/SLACK_TOKEN');
  assert.ok(!/td-bob secret rm SLACK_TOKEN/.test(kitCalls()), `the kit deleted a key for an agent (HTTP ${r.status})`);
});

test('the agent may not rewrite the person\'s folder rules', async () => {
  const r = await call('POST', '/api/connectors', { folders: {} });
  assert.equal(r.status, 403, `folder rules saved for an agent: ${r.status} ${r.text}`);
});

test('the agent may neither start a Microsoft sign-in with a code nor read its code (logins.ts, person only)', async () => {
  const start = await call('POST', '/api/logins/device', { name: 'microsoft-work' });
  assert.equal(start.status, 403, start.text);
  const read = await call('GET', '/api/logins/device/ab12cd34');
  assert.equal(read.status, 403, read.text);
  assert.ok(!kitCalls().includes('login microsoft-work'), kitCalls());
});


test('the agent still reads the person\'s connectors', async () => {
  const r = await call('GET', '/api/connectors/list');
  assert.equal(r.status, 200, r.text);
});
