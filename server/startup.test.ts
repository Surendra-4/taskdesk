// The service runs the startup migrations: on a multiplayer server an old task without an owner gets the first admin.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

test('startup gives old tasks to the first admin when people.json exists', async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'td-startup-'));
  const people = {
    people: [
      { id: 'sam', name: 'Sam', linuxUser: 'td-sam', admin: true, git: { name: 'Sam', email: 'sam@example.com' }, gateway: { port: 7101 }, accountOrder: [], allowAgentWake: 'notify' },
      { id: 'kim', name: 'Kim', linuxUser: 'td-kim', admin: false, git: { name: 'Kim', email: 'kim@example.com' }, gateway: { port: 7102 }, accountOrder: [], allowAgentWake: 'notify' },
    ],
  };
  fs.writeFileSync(path.join(data, 'people.json'), JSON.stringify(people));
  const old = { id: 'old1', title: 'old', prompt: 'p', cwd: '/tmp', model: 'm', status: 'archived', busy: false, pending: null, sessionId: null, autoTurns: 0, costUsd: 0, createdAt: 1, updatedAt: 1, queue: [], lastMode: 'continue' };
  fs.writeFileSync(path.join(data, 'tasks.json'), JSON.stringify([old]));
  const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(TASKDESK_|CLAUDE_CODE_OAUTH_TOKEN)/.test(k)));
  const child = spawn(process.execPath, ['--no-warnings', path.join(here, 'index.ts')], {
    cwd: here,
    env: { ...clean, TASKDESK_MODE: 'server', TASKDESK_DATA: data, TASKDESK_PORT: String(20000 + Math.floor(Math.random() * 20000)), TASKDESK_MOBILE: '0', TASKDESK_BROWSER: 'off', TASKDESK_ACCOUNT_USAGE: 'off', TASKDESK_RETRO: 'off' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout.on('data', (d) => (log += d));
  child.stderr.on('data', (d) => (log += d));
  const owner = () => (JSON.parse(fs.readFileSync(path.join(data, 'tasks.json'), 'utf8')) as { id: string; owner?: string }[]).find((t) => t.id === 'old1')?.owner;
  try {
    const until = Date.now() + 20_000;
    while (Date.now() < until && !owner() && child.exitCode === null) await new Promise((r) => setTimeout(r, 200));
    assert.equal(owner(), 'sam', log);
  } finally {
    child.kill('SIGTERM');
    await new Promise((r) => (child.exitCode !== null ? r(null) : child.once('exit', r)));
    fs.rmSync(data, { recursive: true, force: true });
  }
});

test('startup makes a phone token for every person and keeps existing ones', async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'td-startup-'));
  const people = {
    people: [
      { id: 'sam', name: 'Sam', linuxUser: 'td-sam', admin: true, git: { name: 'Sam', email: 'sam@example.com' }, gateway: { port: 7101 }, accountOrder: [], allowAgentWake: 'notify' },
      { id: 'kim', name: 'Kim', linuxUser: 'td-kim', admin: false, git: { name: 'Kim', email: 'kim@example.com' }, gateway: { port: 7102 }, accountOrder: [], allowAgentWake: 'notify' },
    ],
  };
  fs.writeFileSync(path.join(data, 'people.json'), JSON.stringify(people));
  const dir = path.join(data, 'mobile-tokens');
  fs.mkdirSync(dir, { mode: 0o755 });
  fs.chmodSync(dir, 0o755);
  const samToken = 's'.repeat(43);
  fs.writeFileSync(path.join(dir, 'sam'), `${samToken}\n`, { mode: 0o644 });
  fs.chmodSync(path.join(dir, 'sam'), 0o644);
  const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(TASKDESK_|CLAUDE_CODE_OAUTH_TOKEN)/.test(k)));
  const port = 20000 + Math.floor(Math.random() * 20000);
  const child = spawn(process.execPath, ['--no-warnings', path.join(here, 'index.ts')], {
    cwd: here,
    // A server of the Taskdesk network: the phone listener starts (on 127.0.0.1 behind the node) and makes the tokens.
    env: { ...clean, TASKDESK_MODE: 'server', TASKDESK_DATA: data, TASKDESK_PORT: String(port), TASKDESK_MOBILE_PORT: String(port + 1), TASKDESK_MESH_CONTROL: 'https://mesh.example.com', TASKDESK_MESH_NAME: 'taskdesk.mesh.internal', TASKDESK_BROWSER: 'off', TASKDESK_ACCOUNT_USAGE: 'off' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout.on('data', (d) => (log += d));
  child.stderr.on('data', (d) => (log += d));
  const kim = path.join(dir, 'kim');
  const mode = (f: string) => fs.statSync(f).mode & 0o777;
  try {
    const until = Date.now() + 20_000;
    // The folder's mode is set last (ensureMobileTokens): a token file is there before its token is written.
    while (Date.now() < until && mode(dir) !== 0o700 && child.exitCode === null) await new Promise((r) => setTimeout(r, 200));
    assert.ok(fs.existsSync(kim), log);
    const kimToken = fs.readFileSync(kim, 'utf8').trim();
    assert.ok(kimToken.length >= 32);
    assert.equal(fs.readFileSync(path.join(dir, 'sam'), 'utf8').trim(), samToken);
    assert.equal(mode(kim), 0o600);
    assert.equal(mode(path.join(dir, 'sam')), 0o600);
    assert.equal(mode(dir), 0o700);
    // No shared token on a shared server, and no token in the log.
    assert.equal(fs.existsSync(path.join(data, 'mobile-token')), false);
    assert.ok(!log.includes(kimToken) && !log.includes(samToken), log);
  } finally {
    child.kill('SIGTERM');
    await new Promise((r) => (child.exitCode !== null ? r(null) : child.once('exit', r)));
    fs.rmSync(data, { recursive: true, force: true });
  }
});

test('a busy port ends the start with one line and exit code 1, no stack trace', async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'td-startup-'));
  // Another instance already listens on the port.
  const busy = net.createServer();
  await new Promise<void>((r) => busy.listen(0, '127.0.0.1', r));
  const port = (busy.address() as net.AddressInfo).port;
  const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(TASKDESK_|CLAUDE_CODE_OAUTH_TOKEN)/.test(k)));
  const child = spawn(process.execPath, ['--no-warnings', path.join(here, 'index.ts')], {
    cwd: here,
    env: { ...clean, TASKDESK_DATA: data, TASKDESK_PORT: String(port), TASKDESK_MOBILE: '0', TASKDESK_BROWSER: 'off', TASKDESK_ACCOUNT_USAGE: 'off', TASKDESK_RETRO: 'off', TASKDESK_CLEANUP: 'off' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let err = '';
  child.stderr.on('data', (d) => (err += d));
  try {
    const code = await new Promise<number | null>((r) => child.once('exit', r));
    assert.equal(code, 1, err);
    assert.match(err, new RegExp(`Port ${port} is in use \\(another Taskdesk running\\?\\)\\. Set TASKDESK_PORT to another port\\.`));
    assert.doesNotMatch(err, /EADDRINUSE|\n\s+at /, err);
  } finally {
    if (child.exitCode === null) child.kill('SIGTERM');
    busy.close();
    fs.rmSync(data, { recursive: true, force: true });
  }
});
