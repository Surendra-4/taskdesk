// Keep awake on Linux (server/awake.ts with the holder of server/awakehold.ts), end to end: the real module runs in a
// child process that believes it is on Linux, with a stand-in `systemd-inhibit` on the PATH that refuses like polkit
// until the person has installed the rule (a file), then runs the holder. Nothing touches this computer's sleep.
// Server mode has no keep awake (mode.ts, SETUP.md); startAwake() must not take over SIGTERM/SIGINT from the
// server's graceful drain handler in index.ts (onStop).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const SERVER = import.meta.dirname;

test('Linux: a holder refused before the polkit rule starts again while the chat still works (#4507)', { skip: process.platform === 'win32' && 'needs bash' }, () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'td-awake-')));
  try {
    const bin = path.join(dir, 'bin');
    fs.mkdirSync(bin);
    fs.writeFileSync(
      path.join(bin, 'systemd-inhibit'),
      `#!/bin/bash
# The program to run is the last argument: \`true\` for the readiness check, \`cat\` for the holder.
if [ -f '${dir}/ALLOWED' ]; then echo "lock \${@: -1}" >> '${dir}/inhibit.log'; exec "\${@: -1}"; fi
echo "refused \${@: -1}" >> '${dir}/inhibit.log'
echo 'Failed to inhibit: Access denied' >&2
exit 1
`,
      { mode: 0o755 },
    );
    const child = path.join(dir, 'child.ts');
    fs.writeFileSync(
      child,
      `Object.defineProperty(process, 'platform', { value: 'linux' });
import fs from 'node:fs';
const { until } = await import(${JSON.stringify(path.join(SERVER, 'testuntil.ts'))});
const awake = await import(${JSON.stringify(path.join(SERVER, 'awake.ts'))});
const log = () => (fs.existsSync('${dir}/inhibit.log') ? fs.readFileSync('${dir}/inhibit.log', 'utf8') : '');
awake.startAwake({ tickMs: 100 });
awake.setChannelBusy(1); // a chat works
await until('the holder is refused', () => /refused cat/.test(log()) && !awake.awakeStatus().holding);
fs.writeFileSync('${dir}/ALLOWED', ''); // the person runs the polkit command from Settings
await until('the holder runs again', () => /lock cat/.test(log()) && awake.awakeStatus().holding, 5_000);
console.log('held again');
process.exit(0);
`,
    );
    const r = spawnSync(process.execPath, [child], {
      // Not server mode: this checks the Linux desktop holder; server mode has no keep awake (mode.ts).
      env: { ...process.env, TASKDESK_MODE: '', PATH: `${bin}:${process.env.PATH}`, HOME: dir, TASKDESK_DATA: path.join(dir, 'data'), TASKDESK_PORT: '5299' },
      encoding: 'utf8',
      timeout: 30_000,
    });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /held again/);
    // The re-check started the refused holder several times; the log names it once.
    assert.equal(r.stderr.match(/the holder ended: Failed to inhibit: Access denied/g)?.length, 1, r.stderr);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('server mode: startAwake leaves SIGTERM to the server so its drain can finish', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-awake-'));
  try {
    const script = `
      import { startAwake } from './server/awake.ts';
      process.on('SIGTERM', () => setTimeout(() => { console.log('drained'); process.exit(0); }, 30));
      startAwake();
      process.emit('SIGTERM', 'SIGTERM');
      setTimeout(() => { console.log('awake-exited-before-drain'); process.exit(1); }, 500);
    `;
    const out = execFileSync(process.execPath, ['--import', './server/testenv.ts', '--input-type=module', '-e', script], {
      cwd: path.resolve(import.meta.dirname, '..'),
      env: { ...process.env, TASKDESK_MODE: 'server', TASKDESK_DATA: path.join(dir, 'data'), HOME: dir },
      encoding: 'utf8',
      timeout: 15_000,
    });
    assert.match(out, /drained/, 'the server drain handler ran instead of an immediate keep-awake exit');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
