import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { spawn as nodeSpawn, type ChildProcess } from 'node:child_process';
import {
  Holder,
  LINUX_WHAT,
  POLKIT_ACTIONS,
  POLKIT_FILE,
  WIN_FLAGS,
  WIN_SCRIPT,
  awakeStateFor,
  holderCommand,
  holderPlatform,
  lidHeld,
  linuxCheckArgs,
  polkitCommand,
  polkitRule,
  probeLinux,
  windowsPowerShell,
  windowsReady,
  type AwakeStateDeps,
} from './awakehold.ts';

class FakeChild extends EventEmitter {
  stdin = Object.assign(new EventEmitter(), { ended: false, end() { this.ended = true; } });
  stderr = new EventEmitter();
  killed = false;
  kill() {
    this.killed = true;
    return true;
  }
}

test('holderPlatform and lidHeld classify platforms accurately', () => {
  assert.equal(holderPlatform('linux'), true);
  assert.equal(holderPlatform('win32'), true);
  assert.equal(holderPlatform('darwin'), false);
  assert.equal(holderPlatform('freebsd'), false);

  assert.equal(lidHeld('darwin'), true);
  assert.equal(lidHeld('linux'), true);
  assert.equal(lidHeld('win32'), false);
  assert.equal(lidHeld('freebsd'), false);
});

test('windowsPowerShell resolves full path from SystemRoot, windir, or default', () => {
  assert.equal(windowsPowerShell({ SystemRoot: 'D:\\Win' }), 'D:\\Win\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
  assert.equal(windowsPowerShell({ windir: 'E:\\Windows' }), 'E:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
  assert.equal(windowsPowerShell({}), 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
  assert.equal(windowsReady({ SystemRoot: 'C:\\Windows' }, (p) => p.endsWith('powershell.exe')), true);
  assert.equal(windowsReady({ SystemRoot: 'C:\\Windows' }, () => false), false);
});

test('holderCommand builds Linux systemd-inhibit and Windows SetThreadExecutionState commands', () => {
  const lin = holderCommand('linux');
  assert.deepEqual(lin, {
    cmd: 'systemd-inhibit',
    args: [`--what=${LINUX_WHAT}`, '--who=Taskdesk', '--why=Chats are working', '--mode=block', 'cat'],
  });

  const win = holderCommand('win32', { SystemRoot: 'C:\\Windows' });
  assert.ok(win);
  assert.equal(win.cmd, 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
  assert.deepEqual(win.args.slice(0, -1), ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand']);
  const decoded = Buffer.from(win.args.at(-1)!, 'base64').toString('utf16le');
  assert.equal(decoded, WIN_SCRIPT);
  assert.match(decoded, /SetThreadExecutionState/);
  assert.match(decoded, new RegExp(`\\[uint32\\]${WIN_FLAGS}`));
  assert.match(decoded, /\[Console\]::In\.ReadToEnd\(\)/);

  assert.equal(holderCommand('darwin'), null);
  assert.equal(holderCommand('freebsd'), null);
});

test('linuxCheckArgs uses block mode with true so it returns immediately', () => {
  assert.deepEqual(linuxCheckArgs(), [`--what=${LINUX_WHAT}`, '--who=Taskdesk', '--why=Checking keep awake', '--mode=block', 'true']);
});

test('probeLinux distinguishes ok, denied, and missing', () => {
  assert.equal(probeLinux(() => ''), 'ok');
  assert.equal(
    probeLinux(() => {
      throw Object.assign(new Error('not found'), { code: 'ENOENT' });
    }),
    'missing',
  );
  assert.equal(
    probeLinux(() => {
      throw Object.assign(new Error('failed'), { stderr: 'Failed to connect to bus: No such file or directory\n' });
    }),
    'missing',
  );
  assert.equal(
    probeLinux(() => {
      throw Object.assign(new Error('failed'), { stderr: 'System has not been booted with systemd as init system\n' });
    }),
    'missing',
  );
  assert.equal(
    probeLinux(() => {
      throw Object.assign(new Error('denied'), { stderr: 'Failed to inhibit: Access denied\n' });
    }),
    'denied',
  );
});

test('polkitRule and polkitCommand include all actions and reject unsafe usernames', () => {
  const rule = polkitRule('alice-1_2.3');
  assert.match(rule, /subject\.user == "alice-1_2\.3"/);
  for (const a of POLKIT_ACTIONS) assert.ok(rule.includes(`action.id == "${a}"`), a);
  assert.ok(!rule.includes("'"), 'no single quotes inside echo single-quoted command');

  const cmd = polkitCommand('alice');
  assert.ok(cmd.includes(`sudo tee ${POLKIT_FILE}`));
  assert.ok(cmd.includes(`sudo chmod 644 ${POLKIT_FILE}`));

  for (const bad of ['', "a'b", 'a b', 'a;rm', '../root', '1user']) {
    assert.throws(() => polkitRule(bad), /unexpected user name/);
  }
});

test('awakeStateFor reports readiness, setup command, and lid across platforms', () => {
  const base: AwakeStateDeps = {
    darwinReady: () => false,
    darwinCommand: () => 'sudo pmset-setup',
    linuxProbe: () => 'ok',
    username: () => 'alice',
    winReady: () => true,
  };

  assert.deepEqual(awakeStateFor('darwin', { ...base, darwinReady: () => true }), { ready: true, command: null, lid: true });
  assert.deepEqual(awakeStateFor('darwin', base), { ready: false, command: 'sudo pmset-setup', lid: true });

  assert.deepEqual(awakeStateFor('linux', { ...base, linuxProbe: () => 'ok' }), { ready: true, command: null, lid: true });
  assert.deepEqual(awakeStateFor('linux', { ...base, linuxProbe: () => 'denied' }), { ready: false, command: polkitCommand('alice'), lid: true });
  assert.deepEqual(awakeStateFor('linux', { ...base, linuxProbe: () => 'missing' }), { ready: false, command: null, lid: true });
  assert.deepEqual(awakeStateFor('linux', { ...base, linuxProbe: () => 'denied', username: () => "bad'user" }), { ready: false, command: null, lid: true });

  assert.deepEqual(awakeStateFor('win32', { ...base, winReady: () => true }), { ready: true, command: null, lid: false });
  assert.deepEqual(awakeStateFor('win32', { ...base, winReady: () => false }), { ready: false, command: null, lid: false });

  assert.deepEqual(awakeStateFor('freebsd', base), { ready: false, command: null, lid: false });
});

test('Holder lifecycle: start idempotence, stop cleanup, error reporting, and retry', () => {
  const spawned: { cmd: string; args: string[]; child: FakeChild }[] = [];
  const logs: string[] = [];
  const h = new Holder(
    'linux',
    (cmd, args) => {
      const child = new FakeChild();
      spawned.push({ cmd, args, child });
      return child as unknown as ChildProcess;
    },
    {},
    (m) => logs.push(m),
  );

  assert.equal(h.held, false);
  h.set(true);
  assert.equal(h.held, true);
  assert.equal(spawned.length, 1);
  assert.equal(spawned[0].cmd, 'systemd-inhibit');

  // Second set(true) is a no-op while running.
  h.set(true);
  assert.equal(spawned.length, 1);

  // Stop ends stdin, kills child, and clears held.
  h.set(false);
  assert.equal(h.held, false);
  assert.equal(spawned[0].child.stdin.ended, true);
  assert.equal(spawned[0].child.killed, true);
  // Late exit event from the stopped child must not log or set lastError.
  spawned[0].child.emit('exit', 0, 'SIGTERM');
  assert.equal(h.lastError, null);
  assert.equal(logs.length, 0);

  // Unexpected exit records stderr and logs warning.
  h.set(true);
  assert.equal(spawned.length, 2);
  spawned[1].child.stderr.emit('data', Buffer.from('Failed to inhibit: Access denied\n'));
  spawned[1].child.emit('exit', 1, null);
  assert.equal(h.held, false);
  assert.equal(h.lastError, 'Failed to inhibit: Access denied');
  assert.equal(logs.length, 1);

  // Starting again clears lastError and spawns fresh.
  h.set(true);
  assert.equal(h.held, true);
  assert.equal(h.lastError, null);
  assert.equal(spawned.length, 3);
  h.set(false);
});

test('Holder logs a holder that keeps being refused once, and again after the chats stopped (#4507)', () => {
  const children: FakeChild[] = [];
  const logs: string[] = [];
  const h = new Holder(
    'linux',
    () => {
      const child = new FakeChild();
      children.push(child);
      return child as unknown as ChildProcess;
    },
    {},
    (m) => logs.push(m),
  );
  const refuse = () => {
    const c = children[children.length - 1];
    c.stderr.emit('data', Buffer.from('Failed to inhibit: Access denied\n'));
    c.emit('exit', 1, null);
  };
  // The minute's re-check starts it again while chats work: three refusals, one log line.
  for (let i = 0; i < 3; i++) {
    h.set(true);
    refuse();
  }
  assert.equal(children.length, 3, 'each re-check starts the holder again');
  assert.equal(logs.length, 1);
  // Another reason is logged.
  h.set(true);
  children[children.length - 1].emit('exit', null, 'SIGKILL');
  assert.equal(logs.length, 2);
  assert.match(logs[1], /exit SIGKILL/);
  // Chats stopped, a new one is refused again: logged again.
  h.set(false);
  h.set(true);
  refuse();
  assert.equal(logs.length, 3);
});

test('Holder handles synchronous spawn throw and async error event', () => {
  const h1 = new Holder(
    'win32',
    () => {
      throw new Error('spawn failed');
    },
    {},
    () => {},
  );
  h1.set(true);
  assert.equal(h1.held, false);
  assert.equal(h1.lastError, 'spawn failed');

  const child = new FakeChild();
  const logs: string[] = [];
  const h2 = new Holder('linux', () => child as unknown as ChildProcess, {}, (m) => logs.push(m));
  h2.set(true);
  child.emit('error', new Error('ENOENT'));
  assert.equal(h2.held, false);
  assert.equal(h2.lastError, 'ENOENT');
  assert.equal(logs.length, 1);
});

test('Holder on POSIX: closing stdin exits a real child cleanly', async () => {
  if (process.platform === 'win32') return;
  let realChild: ChildProcess | null = null;
  const h = new Holder(
    'linux',
    (_cmd, _args, opts) => {
      realChild = nodeSpawn('cat', [], opts);
      return realChild;
    },
    process.env,
    () => {},
  );
  h.set(true);
  assert.equal(h.held, true);
  assert.ok(realChild);
  const exited = new Promise<void>((resolve) => realChild!.once('exit', () => resolve()));
  h.set(false);
  assert.equal(h.held, false);
  await exited;
});
