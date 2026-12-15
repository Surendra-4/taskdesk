// "Use Claude from <computer>" (claudefromcomputer.ts) and the computer's Claude line in its hello (claudethere.ts, and
// its copy in electron/computeragent.cjs, run with the same cases): the offer, the command per platform, the flow's
// states with a fake process, and the real script under a pseudo-terminal with a fake `claude` (no real sign-in).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { until } from './testuntil.ts';
import { KEY_PS, KEY_SH, _test, authEmail, keyCancel, keyCode, keyFlowOf, keyRun, noClaude, offerOf, pasteUrl, startKeyFlow, type KeyProc, type KeyRun } from './claudefromcomputer.ts';
import { claudeOfConfig, claudeThereOf } from './claudethere.ts';

const dirs: string[] = [];
after(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
const cases = JSON.parse(fs.readFileSync(new URL('./claudethere.cases.json', import.meta.url), 'utf8')) as { why: string; text: string | null; cli: boolean; want: unknown }[];
const electron = createRequire(import.meta.url)('../electron/computeragent.cjs') as { claudeOfConfig: (t: string | null, cli: boolean) => unknown; claudeHere: (home: string, env: NodeJS.ProcessEnv, platform: string) => unknown };

test('the computer says whether Claude Code is signed in there, from its config, without a secret (server and desktop app alike)', () => {
  for (const c of cases) {
    assert.deepEqual(claudeOfConfig(c.text, c.cli), c.want, `server: ${c.why}`);
    assert.deepEqual(electron.claudeOfConfig(c.text, c.cli), c.want, `desktop app: ${c.why}`);
  }
  assert.equal(claudeThereOf(undefined), null, 'an older app sends nothing');
  assert.equal(claudeThereOf({ cli: 'yes' }), null);
  assert.deepEqual(claudeThereOf({ cli: false, signedIn: true, email: 'a@example.com' }), { cli: false, signedIn: false, email: null });
  // The desktop app on a real folder: ~/.local/bin/claude and the config's account.
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'td-claudehere-'));
  dirs.push(home);
  assert.deepEqual(electron.claudeHere(home, { PATH: '/nowhere' }, 'linux'), { cli: false, signedIn: false, email: null });
  fs.mkdirSync(path.join(home, '.local', 'bin'), { recursive: true });
  fs.writeFileSync(path.join(home, '.local', 'bin', 'claude'), '');
  fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ oauthAccount: { accountUuid: 'u', emailAddress: 'ann@example.com' } }));
  assert.deepEqual(electron.claudeHere(home, { PATH: '/nowhere' }, 'linux'), { cli: true, signedIn: true, email: 'ann@example.com' });
});

test('offered only on a shared server, with the computer online and signed in to Claude Code there', () => {
  const computer = { id: 'n1', name: 'anns-pc', platform: 'windows' as const, online: true };
  const claude = { cli: true, signedIn: true, email: 'ann@example.com' };
  assert.deepEqual(offerOf({ multiplayer: true, computer, claude }), { computer: { id: 'n1', name: 'anns-pc', platform: 'windows' }, email: 'ann@example.com' });
  assert.equal(offerOf({ multiplayer: false, computer, claude }), null, 'a single-person server has no per-person accounts');
  assert.equal(offerOf({ multiplayer: true, computer: { ...computer, online: false }, claude }), null, 'offline');
  assert.equal(offerOf({ multiplayer: true, computer, claude: { ...claude, signedIn: false } }), null, 'not signed in there');
  assert.equal(offerOf({ multiplayer: true, computer, claude: null }), null, 'an app too old to say');
  assert.equal(offerOf({ multiplayer: true, computer: null, claude }), null, 'no computer');
});

test('the command per platform: a pseudo-terminal on a Mac and Linux (stdin for a code), PowerShell on Windows', () => {
  for (const p of ['mac', 'linux'] as const) {
    const r = keyRun(p) as Extract<KeyRun, { via: 'spawn' }>;
    assert.equal(r.via, 'spawn');
    assert.equal(r.script, '/bin/sh -s');
    assert.equal(r.stdin, KEY_SH);
  }
  assert.deepEqual(keyRun('windows'), { via: 'run', command: KEY_PS });
  assert.match(KEY_SH, /script -q \/dev\/null/, 'macOS: BSD script');
  assert.match(KEY_SH, /script -qfec/, 'Linux: util-linux script');
  assert.match(KEY_SH, /CLAUDE_CONFIG_DIR="\$t"/, 'a throwaway config: the person’s own Claude Code stays as it is');
  assert.match(KEY_SH, /setup-token/);
  assert.doesNotMatch(KEY_SH + KEY_PS, /auth login|credentials|\.claude\.json|Keychain|security find/i, 'never the computer’s own login');
  assert.match(KEY_PS, /\.local\\bin\\claude\.exe/, 'Windows: Claude Code’s own folder, also when the app’s PATH is older than the install');
  assert.match(KEY_PS, /GetEnvironmentVariable\('Path', 'User'\)/);
  assert.equal(spawnSync('/bin/sh', ['-n'], { input: KEY_SH }).status, 0, 'the script is valid sh');
});

test('the script’s lines: the account, no Claude Code, the paste link (never the localhost callback)', () => {
  assert.equal(authEmail('td-auth\t{"loggedIn":true,"email":"ann@example.com"}\nmore'), 'ann@example.com');
  assert.equal(authEmail('td-auth\t'), null);
  assert.equal(noClaude('td-noclaude\n'), true);
  assert.equal(noClaude('xtd-noclaude'), false);
  const paste = 'https://claude.com/cai/oauth/authorize?code=true&client_id=x&redirect_uri=https%3A%2F%2Fplatform.claude.com%2Foauth%2Fcode%2Fcallback&state=s';
  assert.equal(pasteUrl(`Browser didn't open? Use the url below\n${paste}\n`), paste);
  assert.equal(pasteUrl('https://claude.com/cai/oauth/authorize?redirect_uri=http%3A%2F%2Flocalhost%3A4242%2Fcallback'), null);
  assert.equal(pasteUrl('https://evil.example.com/oauth/authorize?x=1'), null);
});

/** A fake process the test drives. */
function fakeProc() {
  const outs: ((s: string) => void)[] = [];
  const exits: ((w: string | null) => void)[] = [];
  const written: string[] = [];
  let killed = false;
  const proc: KeyProc = { onOut: (f) => outs.push(f), onExit: (f) => exits.push(f), write: (s) => void written.push(s), kill: () => void (killed = true) };
  return { proc, out: (s: string) => outs.forEach((f) => f(s)), exit: (w: string | null) => exits.forEach((f) => f(w)), written, killed: () => killed };
}
const TOKEN = `sk-ant-oat01-${'A'.repeat(60)}`;
const PASTE = 'https://claude.com/cai/oauth/authorize?code=true&redirect_uri=https%3A%2F%2Fplatform.claude.com%2Foauth%2Fcode%2Fcallback&state=s';

test('the flow: waiting, the paste link, the code into its input, the token straight into the store; never in a view', async () => {
  _test.reset();
  const f = fakeProc();
  const saved: { token: string; email: string | null }[] = [];
  const v = startKeyFlow('ann', { id: 'n1', name: 'anns-mac', platform: 'mac' }, null, { start: () => f.proc, save: async (token, email) => (saved.push({ token, email }), email ?? '?') });
  assert.equal(v.state, 'waiting');
  assert.equal(v.line, 'waiting');
  assert.equal(v.message, 'Allow it on anns-mac, then click Authorize in the browser that opens there.');
  assert.equal(f.written[0], KEY_SH, 'the script goes to sh on stdin');
  f.out('td-auth\t{"loggedIn":true,"email":"ann@example.com"}\n');
  f.out(`Paste code here if prompted\n${PASTE}\n`);
  assert.equal(keyFlowOf('ann')?.url, PASTE);
  assert.equal(keyFlowOf('ann')?.email, 'ann@example.com');
  assert.throws(() => keyCode('ann', v.id, 'x'), /does not look like the code/);
  assert.throws(() => keyCode('bob', v.id, 'code-123456789'), /No such sign-in/);
  assert.equal(keyCode('ann', v.id, 'code-123456789').state, 'code-sent');
  assert.equal(f.written[1], 'code-123456789');
  await until('Enter after the code', () => f.written[2] === '\r');
  f.out(`Long-lived authentication token created\n${TOKEN}\n`);
  await until('done', () => keyFlowOf('ann')?.state === 'done');
  assert.deepEqual(saved, [{ token: TOKEN, email: 'ann@example.com' }]);
  assert.ok(f.killed(), 'setup-token is ended on the computer once the token is here');
  assert.doesNotMatch(JSON.stringify(keyFlowOf('ann')), /sk-ant-/);
});

test('the flow fails with a plain line: no Claude Code, refused, ended without a key, a code not accepted, a key not kept', async () => {
  _test.reset();
  const c = { id: 'n1', name: 'anns-pc', platform: 'windows' as const };
  const save = async () => 'x@example.com';
  let f = fakeProc();
  startKeyFlow('ann', c, null, { start: () => f.proc, save });
  assert.equal(f.written.length, 0, 'Windows: a command, no stdin');
  f.out('td-noclaude\n');
  f.exit('exit 9');
  assert.equal(keyFlowOf('ann')?.line, 'noClaude');

  f = fakeProc();
  startKeyFlow('ann', c, null, { start: () => f.proc, save });
  f.exit('The person did not allow this on their computer');
  assert.equal(keyFlowOf('ann')?.state, 'failed');
  assert.equal(keyFlowOf('ann')?.line, 'refused');

  f = fakeProc();
  const w = startKeyFlow('ann', c, null, { start: () => f.proc, save });
  assert.throws(() => keyCode('ann', w.id, 'code-123456789'), /no code to paste/, 'Windows: only the click in the browser');
  f.out('td-auth\t{}\n');
  f.exit(null);
  assert.equal(keyFlowOf('ann')?.line, 'ended');

  f = fakeProc();
  const m = startKeyFlow('ann', { ...c, platform: 'linux' }, null, { start: () => f.proc, save });
  f.out(`${PASTE}\n`);
  keyCode('ann', m.id, 'code-123456789');
  f.out('✘ OAuth error: That code wasn\'t accepted.\nPress Enter to retry\n');
  assert.equal(keyFlowOf('ann')?.state, 'failed');
  assert.match(keyFlowOf('ann')?.detail ?? '', /wasn't accepted/);

  f = fakeProc();
  startKeyFlow('ann', c, 'ann@example.com', { start: () => f.proc, save: async () => Promise.reject(new Error('ann@example.com is on this server already')) });
  f.out(`${TOKEN}\n`);
  await until('failed', () => keyFlowOf('ann')?.state === 'failed');
  assert.equal(keyFlowOf('ann')?.line, 'saveFailed');
  assert.match(keyFlowOf('ann')?.detail ?? '', /already/);
  assert.doesNotMatch(JSON.stringify(keyFlowOf('ann')), /sk-ant-/);

  // A new start ends the person's running one; Cancel ends it too.
  const a = fakeProc();
  const first = startKeyFlow('ann', c, null, { start: () => a.proc, save });
  const b = fakeProc();
  const second = startKeyFlow('ann', c, null, { start: () => b.proc, save });
  assert.equal(keyFlowOf('ann', first.id)?.state, 'cancelled');
  assert.ok(a.killed());
  assert.equal(keyCancel('ann', second.id).state, 'cancelled');
  assert.ok(b.killed());
});

const hasScript = process.platform === 'darwin' || (process.platform === 'linux' && spawnSync('script', ['--version']).status === 0);
test('the real script under a pseudo-terminal: the account, the paste link, the code through stdin, the key', { skip: hasScript ? false : 'needs macOS or Linux with script' }, async () => {
  _test.reset();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'td-keysh-'));
  dirs.push(home);
  const bin = path.join(home, '.local', 'bin');
  fs.mkdirSync(bin, { recursive: true });
  // A fake Claude Code: `auth status --json`, and `setup-token` that prints its paste link, reads the code and prints a key.
  fs.writeFileSync(
    path.join(bin, 'claude'),
    `#!${process.execPath}
const a = process.argv.slice(2);
if (a[0] === 'auth') { console.log(JSON.stringify({ loggedIn: true, email: 'ann@example.com' })); process.exit(0); }
if (!process.env.CLAUDE_CONFIG_DIR || !process.stdin.isTTY) { console.log('no tty or config'); process.exit(3); }
console.log('Paste code here if prompted');
console.log(${JSON.stringify(PASTE)});
let b = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => { b += d; if (/\\r|\\n/.test(b)) { console.log(b.trim() === 'good-code-123' ? ${JSON.stringify(TOKEN)} : 'OAuth error: That code wasn\\'t accepted'); setInterval(() => {}, 1000); } });
`,
    { mode: 0o755 },
  );
  const tmp = path.join(home, 'tmp');
  fs.mkdirSync(tmp);
  let child: ReturnType<typeof spawn> | null = null;
  const saved: string[] = [];
  const v = startKeyFlow('ann', { id: 'n1', name: 'anns-computer', platform: process.platform === 'darwin' ? 'mac' : 'linux' }, null, {
    start: (run) => {
      if (run.via !== 'spawn') throw new Error('spawn expected');
      const p = spawn('/bin/sh', ['-c', run.script], { env: { HOME: home, PATH: `/usr/bin:/bin`, TERM: 'xterm-256color', TMPDIR: tmp }, stdio: ['pipe', 'pipe', 'pipe'], detached: true });
      child = p;
      return {
        onOut: (fn) => { p.stdout!.on('data', (d: Buffer) => fn(d.toString())); p.stderr!.on('data', (d: Buffer) => fn(d.toString())); },
        onExit: (fn) => p.on('close', (code) => fn(code ? `exit ${code}` : null)),
        write: (s) => void p.stdin!.write(s),
        kill: () => { try { process.kill(-p.pid!, 'SIGTERM'); } catch { /* gone */ } },
      };
    },
    save: async (token, email) => (saved.push(token), email ?? '?'),
  });
  await until('the paste link', () => keyFlowOf('ann')?.url === PASTE, 20_000, { detail: () => JSON.stringify(keyFlowOf('ann')) });
  assert.equal(keyFlowOf('ann')?.email, 'ann@example.com');
  keyCode('ann', v.id, 'good-code-123');
  await until('done', () => keyFlowOf('ann')?.state === 'done', 20_000, { detail: () => JSON.stringify(keyFlowOf('ann')) });
  assert.deepEqual(saved, [TOKEN]);
  await until('ended on the computer', () => (child as unknown as { exitCode: number | null; signalCode: string | null })?.exitCode !== null || !!(child as unknown as { signalCode: string | null })?.signalCode);
  await until('the throwaway config folder is removed', () => fs.readdirSync(tmp).length === 0, 10_000, { detail: () => fs.readdirSync(tmp).join(', ') });
});
