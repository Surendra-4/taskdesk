// Single-user server: an agent's process (it carries the TASKDESK_TASK of a task here) is an agent on the 127.0.0.1 port
// (local callers), and on the service's unix sockets too: on TASKDESK_ADMIN_SOCKET it is not the person, and on serve's
// socket its own X-Forwarded-For does not make it a request from another device (localcaller.ts unixCallerOf).
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { until } from './testuntil.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = fs.mkdtempSync(path.join('/tmp', 'td-zz1-'));
let child: ReturnType<typeof spawn>;
let port = 0;
const sock = path.join(dir, 'http.sock');
const admin = path.join(dir, 'admin.sock');

async function freePort(): Promise<number> {
  const s = net.createServer();
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  const p = (s.address() as net.AddressInfo).port;
  await new Promise<void>((r) => s.close(() => r()));
  return p;
}

before(async () => {
  const td = path.join(dir, 'data');
  const home = path.join(dir, 'home');
  fs.mkdirSync(td);
  fs.mkdirSync(home);
  const now = Date.now();
  fs.writeFileSync(path.join(td, 'tasks.json'), JSON.stringify([{ id: 'agt1', title: 'T', prompt: 'x', cwd: home, model: 'm', status: 'input', busy: false, pending: 'reply', sessionId: null, autoTurns: 0, costUsd: 0, createdAt: now, updatedAt: now, queue: [], lastMode: 'continue' }]));
  fs.writeFileSync(path.join(td, 'settings.json'), JSON.stringify({ name: 'Alex', keepAwake: false, onboardedAt: 1 }));
  port = await freePort();
  const env: Record<string, string> = {
    PATH: process.env.PATH!, HOME: home, TASKDESK_DATA: td, TASKDESK_PORT: String(port), TASKDESK_SOCKET: sock, TASKDESK_ADMIN_SOCKET: admin,
    TASKDESK_MODE: 'server', TASKDESK_PUBLIC_HOSTS: 'td.example.com', TASKDESK_BROWSER: 'off', TASKDESK_MOBILE: '0', TASKDESK_CLAUDE: '/usr/bin/false', TASKDESK_RETRO: 'off', TASKDESK_DEMO: '1',
  };
  child = spawn(process.execPath, ['server/index.ts'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  child.stdout?.on('data', (d) => (log += d));
  child.stderr?.on('data', (d) => (log += d));
  await until('the service on its port and both sockets', () => fs.existsSync(admin) && fs.existsSync(sock) && log.includes(`127.0.0.1:${port}`), 15_000, { detail: () => log });
});
after(() => {
  child?.kill('SIGKILL');
  fs.rmSync(dir, { recursive: true, force: true });
});

/** Runs the request from a separate process that carries TASKDESK_TASK=agt1 (what every agent session has). */
function asAgent(target: { socketPath: string } | { port: number }, headers: Record<string, string>, task: string | null = 'agt1'): { status: number; body: string } {
  const script = `
    const http = require('node:http');
    const t = ${JSON.stringify(target)};
    const r = http.request({ ...(t.socketPath ? { socketPath: t.socketPath } : { host: '127.0.0.1', port: t.port }), method: 'POST', path: '/api/secrets/delete', headers: { ...${JSON.stringify(headers)}, 'content-type': 'application/json' } }, (res) => { let b=''; res.on('data', d => b += d); res.on('end', () => console.log(JSON.stringify({ status: res.statusCode, body: b }))); });
    r.end(JSON.stringify({ name: 'NO_SUCH_SECRET' }));`;
  const out = execFileSync(process.execPath, ['-e', script], { env: { PATH: process.env.PATH!, ...(task ? { TASKDESK_TASK: task } : {}) }, encoding: 'utf8' });
  return JSON.parse(out.trim());
}

test('control: on the TCP port the agent process is refused a person-only action', () => {
  const r = asAgent({ port }, { host: '127.0.0.1', 'x-taskdesk': '1' });
  assert.equal(r.status, 403, r.body);
  assert.match(r.body, /Only the person/);
});

const linuxOnly = process.platform !== 'linux' && 'Unix-socket peer credentials are Linux-only';

test('the same agent process on the admin socket is refused too (it is not the person there)', { skip: linuxOnly }, () => {
  const r = asAgent({ socketPath: admin }, { host: 'localhost', 'x-taskdesk': '1' });
  assert.equal(r.status, 403, `admin socket let an agent past the person-only check: ${r.status} ${r.body}`);
});

test('the same agent process on serve\'s socket with its own X-Forwarded-For is refused too', { skip: linuxOnly }, () => {
  const r = asAgent({ socketPath: sock }, { 'x-forwarded-host': 'td.example.com', 'x-taskdesk': '1', 'x-forwarded-for': '100.64.0.79' });
  assert.equal(r.status, 403, `serve socket let an agent past the person-only check: ${r.status} ${r.body}`);
});


test('a process of the service user that is no agent (the admin\'s script) is still the person on the admin socket', () => {
  const r = asAgent({ socketPath: admin }, { host: 'localhost', 'x-taskdesk': '1' }, null);
  assert.notEqual(r.status, 403, r.body);
});
