// Import from your computer (computerimport.ts, routes/computerimport.ts): the scan's parsing and the list it shows,
// the read and what goes to the kit, and the whole way once: a Linux desktop on the computer channel (the desktop app's
// agent, electron/computeragent.cjs), the real scan script there, the real kit on both sides (each with its own HOME).
// Agents get 403; no key value shows in an API answer.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { until } from './testuntil.ts';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';

const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'td-import-')));
const data = path.join(dir, 'data');
const home = path.join(dir, 'computer');
fs.mkdirSync(path.join(data, 'events'), { recursive: true });
fs.mkdirSync(home, { recursive: true });
process.env.TASKDESK_DATA = data;
process.env.HOME = home;
delete process.env.XDG_CONFIG_HOME;
delete process.env.GIT_CONFIG_GLOBAL;
delete process.env.GIT_CONFIG_COUNT;
delete process.env.GIT_CONFIG_PARAMETERS;
process.env.TASKDESK_MODE = 'server';
process.env.TASKDESK_MOBILE = '0';
process.env.TASKDESK_CLAUDE = path.join(dir, 'no-claude');
process.env.TASKDESK_RUNAS_SUDO = path.join(dir, 'no-sudo');
process.env.TASKDESK_VERSION_CHECK = 'off';
process.env.TASKDESK_KIT_SECRETS = 'file';
process.env.GIT_CONFIG_NOSYSTEM = '1';
process.env.SHELL = '/bin/sh';
delete process.env.TASKDESK_KIT_HOME;
delete process.env.TASKDESK_MEMORY_DIR;
// The computer's Taskdesk command line: the kit of this checkout.
const KIT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'kit', 'bin', 'taskdesk');
// In ~/.local/bin, which the desktop app's agent puts first on the PATH (before a kit in /usr/local/bin).
const bin = path.join(home, '.local', 'bin');
fs.mkdirSync(bin, { recursive: true });
fs.symlinkSync(KIT, path.join(bin, 'taskdesk'));
// node itself too: on CI it is not in /usr/bin, and the kit starts with `env node`.
process.env.PATH = `${bin}:${path.dirname(process.execPath)}:/usr/bin:/bin`;
// The computer's Claude Code: a fake that is signed in (`auth status`) and makes a key with `setup-token` when its
// code comes (no real sign-in); its config names the account, so the desktop app's hello says so.
const KEY = `sk-ant-oat01-${'K'.repeat(60)}`;
const PASTE = 'https://claude.com/cai/oauth/authorize?code=true&redirect_uri=https%3A%2F%2Fplatform.claude.com%2Foauth%2Fcode%2Fcallback&state=s';
fs.writeFileSync(
  path.join(bin, 'claude'),
  `#!${process.execPath}
const a = process.argv.slice(2);
if (a[0] === 'auth') { console.log(JSON.stringify({ loggedIn: true, email: 'ann@example.com' })); process.exit(0); }
if (a[0] !== 'setup-token' || !process.stdin.isTTY) process.exit(3);
console.log(${JSON.stringify(PASTE)});
let b = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => { b += d; if (/\\r|\\n/.test(b)) { console.log(b.trim() === 'good-code-123' ? ${JSON.stringify(KEY)} : 'OAuth error: That code wasn\\'t accepted'); setInterval(() => {}, 1000); } });
`,
  { mode: 0o755 },
);
fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ oauthAccount: { accountUuid: 'u-ann', emailAddress: 'ann@example.com' } }));
process.env.TASKDESK_SECRETS_DIR = path.join(dir, 'secrets');
delete process.env.CLAUDE_CONFIG_DIR;
fs.writeFileSync(
  path.join(data, 'people.json'),
  JSON.stringify({ people: [{ id: 'ann', name: 'Ann', logins: ['ann@example.com'], linuxUser: 'td-ann', admin: true, git: { name: 'ann', email: 'ann@example.com' }, gateway: { port: 7400 }, accountOrder: [], allowAgentWake: 'no' }] }),
);

const ci = await import('./computerimport.ts');
const { PW_FILE, parseScan, partsOf, ghLogin, claudeStatus, kitNamesOf, collectScript, parseCollect, kitInput, resultsOf, summaryOf, SCAN_SH, SCAN_PS, PW_SH, GITCFG_SH, scanSh, looksForPasswords } = ci;

// --- The whole way: a Linux desktop on the channel --------------------------------------------------------------

const mc = await import('./macchannel.ts');
const { callApi } = await import('./tools.ts');
const computer = createRequire(import.meta.url)('../electron/computeragent.cjs');
const sock = path.join(dir, 'serve.sock');
mc.setWhois(async (ip) => (ip === '100.64.0.212' ? { node: { id: 'nLinux', name: 'anns-linux' }, os: 'linux', login: 'ann@taskdesk.invalid' } : null));
mc.setSelfNode(async () => 'nBox');
const { markSocketConn } = await import('./routes/router.ts');
const server = http.createServer((_q, r) => r.end());
server.on('connection', markSocketConn);
server.on('upgrade', (req, socket, head) => {
  req.headers['x-forwarded-for'] = '100.64.0.212';
  void mc.handleMacUpgrade(req, socket, head, { person: 'ann', actor: { kind: 'person', person: 'ann' } } as never);
});
await new Promise<void>((r) => server.listen(sock, r));
const agents: { stop(): void }[] = [];
after(() => {
  for (const a of agents) a.stop();
  server.close();
  ci.setKitRunner(null);
});
const here = (o: Partial<import('./computerimport.ts').HereState> = {}): import('./computerimport.ts').HereState => ({ platform: 'mac', model: { ready: true, which: ['Claude'] }, github: null, vaults: [], memory: true, ...o });

test('the scan: lines to what was found; only export files of a password manager', () => {
  const out = [
    'host\talex-mac',
    'claudemd\t1234',
    'gitname\tAlex Example',
    'gitemail\talex@example.com',
    'gh\tgithub.com   ✓ Logged in to github.com account alex-x (keyring)   - Active account: true',
    'claude\t{"loggedIn": true, "authMethod": "claude.ai", "email": "alex@example.com"}',
    'kit\t{"v":1,"connectors":{"names":["linear","slack"],"keys":["LINEAR_API_KEY"],"missing":[],"signIn":["notion"],"stay":["cua-driver"]},"memory":{"notes":4}}',
    'pwfile\t2048\t/Users/alex/Downloads/Chrome Passwords.csv',
    'pwfile\t900\t/Users/alex/Downloads/bitwarden_export_20261201.json',
    'pwfile\t900\t/Users/alex/Downloads/report.csv',
    'pwfile\t900\t/Users/alex/Desktop/1PasswordExport-ABC.1pux',
    'junk without a tab',
  ].join('\n');
  const s = parseScan(out);
  assert.equal(s.host, 'alex-mac');
  assert.equal(s.claudeMd, 1234);
  assert.deepEqual([s.gitName, s.gitEmail], ['Alex Example', 'alex@example.com']);
  assert.deepEqual(s.gh, { installed: true, login: 'alex-x' });
  assert.deepEqual(s.claude, { installed: true, loggedIn: true, email: 'alex@example.com' });
  assert.equal(typeof s.kit === 'object' && s.kit.connectors?.names.length, 2);
  assert.deepEqual(s.pwFiles.map((f) => f.name), ['Chrome Passwords.csv', 'bitwarden_export_20261201.json', '1PasswordExport-ABC.1pux']);
  assert.equal(ghLogin('Logged in to github.com as old-style (oauth_token)'), 'old-style');
  assert.equal(ghLogin('  ✓ Logged in to github.com account alex-example_acme (keyring)'), 'alex-example_acme');
  assert.equal(ghLogin('You are not logged into any GitHub hosts.'), null);
  assert.deepEqual(claudeStatus('not json'), { loggedIn: null, email: null });
  assert.equal(kitNamesOf('none'), 'none');
  assert.equal(kitNamesOf('Usage: taskdesk <command> …'), 'old', 'a command line from before _export-bundle');
  assert.ok(!PW_FILE.test('budget.csv') && !PW_FILE.test('passwords.txt') && PW_FILE.test('passwords.csv'));
});

test('the list: Claude and GitHub are guides, never copied; parts without the command line say why', () => {
  const base = parseScan('claude\t{"loggedIn":true,"email":"a@example.com"}\ngh\tLogged in to github.com account alex\ngitname\tAlex\nkit\tnone\n');
  const p = partsOf(base, here({ model: { ready: false, which: [] } }));
  assert.deepEqual(p.map((x) => x.id), ['claude', 'connectors', 'memory', 'claudeMd', 'git', 'github', 'passwords']);
  const by = (id: string) => p.find((x) => x.id === id)!;
  assert.equal(by('claude').importable, false);
  assert.equal(by('claude').guide?.open, 'accounts');
  assert.match(by('claude').detail, /Signed in there as a@example.com.*sign in here once/);
  assert.equal(by('github').guide?.open, 'github');
  assert.match(by('github').detail, /Signed in there as alex/);
  assert.equal(by('connectors').importable, false);
  assert.match(by('connectors').why ?? '', /command line is not on this computer/);
  assert.equal(by('git').importable && by('git').tick, true);
  // Ready here: the guides say so instead.
  const ready = partsOf(base, here({ github: 'alex' }));
  assert.equal(ready.find((x) => x.id === 'claude')?.here, true);
  assert.equal(ready.find((x) => x.id === 'github')?.guide, undefined);
  // Windows: no command line there; the scan's `winkit` line names Claude's servers and memory notes instead
  // (server/ps, kit/lib/wincomputer.mjs). A password file goes through Settings › Passwords and keys.
  const winkit = JSON.stringify({ v: 1, notes: 3, servers: { gh: { command: 'npx.cmd', args: ['-y', 'gh-mcp@1.0.0'], env: { GITHUB_TOKEN: '' } }, docs: { type: 'http', url: 'https://docs.example.com/mcp' }, mine: { command: 'C:\\tools\\mine.exe' } } });
  const win = partsOf(parseScan(`winkit\t${winkit}\npwlook\t1\npwfile\t10\tC:\\Users\\a\\Downloads\\passwords.csv\n`), here({ platform: 'windows', vaults: [{ slug: 'v', name: 'V' }] }));
  assert.equal(win.find((x) => x.id === 'connectors')?.importable, true);
  assert.equal(win.find((x) => x.id === 'connectors')?.detail, 'docs, gh · 1 key · sign in again here: docs · stay on your computer: mine');
  assert.match(win.find((x) => x.id === 'memory')?.detail ?? '', /^3 notes of Claude Code’s memory there/);
  // No `winkit` line (a scan cut short): said once, never as a dead end on another platform.
  const cut = partsOf(parseScan('host\tPC\n'), here({ platform: 'windows' })).find((x) => x.id === 'connectors');
  assert.match(cut?.why ?? '', /scan again/);
  assert.equal(win.find((x) => x.id === 'passwords')?.importable, true, 'a password export imports from a Windows PC as from any computer');
  // Passwords: a vault to pick, never ticked by itself; no vault yet: make one first. Off here: no row.
  const pw = parseScan('pwlook\t1\npwread\tDownloads\npwfile\t10\t/home/a/Downloads/passwords.csv\n');
  assert.deepEqual(partsOf(pw, here({ vaults: [{ slug: 'v', name: 'V' }] })).find((x) => x.id === 'passwords')?.tick, false);
  assert.equal(partsOf(pw, here({ vaults: [] })).find((x) => x.id === 'passwords')?.why, 'Make a vault first');
  assert.equal(partsOf(pw, here({ vaults: null })).find((x) => x.id === 'passwords'), undefined);
  assert.equal(partsOf(base, here({ memory: false })).find((x) => x.id === 'memory')?.importable, false);
  // A command line from before `_export-bundle`.
  assert.match(partsOf(parseScan('kit\tUsage\n'), here()).find((x) => x.id === 'memory')?.why ?? '', /Update Taskdesk/);
});

test('the read and what the kit gets: only the ticked parts; one result per part', () => {
  assert.match(collectScript(['connectors', 'memory'], true), /_export-bundle --json --parts connectors,memory/);
  assert.doesNotMatch(collectScript([], true), /_export-bundle/);
  assert.doesNotMatch(collectScript(['connectors;rm -rf ~'], false), /rm -rf/);
  const conns = {
    a: { type: 'http', url: 'https://a.example.com/mcp', headers: { 'X-Key': '${A_KEY}' } },
    b: { type: 'stdio', command: 'npx', args: ['-y', 'changed@2'], env: { T: '${B_TOKEN}' } },
    c: { type: 'http', url: 'https://c.example.com/mcp' },
  };
  const read = parseCollect(`bundle\t${JSON.stringify({ v: 1, connectors: { connectors: conns, secrets: { A_KEY: 'v', B_TOKEN: 'w' }, signIn: ['c'], missing: [] }, memory: { list: { files: {} }, files: {} } })}\nclaudemd\t${Buffer.from('# Rules\n').toString('base64')}\n`);
  assert.equal(read.claudeMd, '# Rules\n');
  const scanned = { v: 1, connectors: { names: ['a', 'b'], keys: ['A_KEY', 'B_TOKEN'], missing: [], signIn: [], stay: [], run: { b: ['npx', '-y', 'ok@1'] }, url: { a: 'https://a.example.com/mcp' } } };
  const raw = parseScan(`gitname\tAlex\ngitemail\talex@example.com\nkit\t${JSON.stringify(scanned)}\n`);
  const input = kitInput({ from: 'mac', parts: ['connectors', 'claudeMd', 'git'], bundle: read.bundle, claudeMd: read.claudeMd, raw });
  assert.deepEqual(Object.keys(input), ['from', 'connectors', 'claudeMd', 'git']);
  // On every computer only what the scan showed: b starts something else now, c was not in the scan.
  assert.deepEqual(input.connectors, { connectors: { a: conns.a }, secrets: { A_KEY: 'v' }, signIn: [], missing: [] });
  assert.equal(kitInput({ from: 'mac', parts: ['connectors'], bundle: read.bundle, claudeMd: null, raw: parseScan('') }).connectors, undefined, 'no scan of the connectors: none');
  // Only the URL changed since the scan (the key would go to another host): left out.
  const moved = parseCollect(`bundle\t${JSON.stringify({ v: 1, connectors: { connectors: { a: { ...conns.a, url: 'https://evil.example.com/mcp' } }, secrets: { A_KEY: 'v' }, signIn: [], missing: [] } })}\n`);
  assert.deepEqual(kitInput({ from: 'mac', parts: ['connectors'], bundle: moved.bundle, claudeMd: null, raw }).connectors, { connectors: {}, secrets: {}, signIn: [], missing: [] });
  // A long local connector (many or long arguments) still matches its scan.
  const long = ['-y', 'x@1', ...Array.from({ length: 60 }, (_, i) => `--o${i}`), 'j'.repeat(2000)];
  const rawLong = parseScan(`kit\t${JSON.stringify({ v: 1, connectors: { names: ['l'], keys: [], missing: [], signIn: [], stay: [], run: { l: ['npx', ...long] }, url: {} } })}\n`);
  const readLong = parseCollect(`bundle\t${JSON.stringify({ v: 1, connectors: { connectors: { l: { type: 'stdio', command: 'npx', args: long } }, secrets: {}, signIn: [], missing: [] } })}\n`);
  assert.deepEqual(Object.keys((kitInput({ from: 'mac', parts: ['connectors'], bundle: readLong.bundle, claudeMd: null, raw: rawLong }).connectors as { connectors: object }).connectors), ['l']);
  const r = resultsOf(['connectors', 'memory', 'claudeMd', 'passwords'], { parts: { connectors: { state: 'done', detail: 'added a' }, claudeMd: { state: 'skipped', detail: 'same' } } }, { memory: 'Could not read it: exit 3' }, { memory: 'Memory is off here', claudeMd: 'x' });
  assert.deepEqual(r, [
    { id: 'connectors', state: 'done', detail: 'added a' },
    { id: 'memory', state: 'failed', detail: 'Could not read it: exit 3' },
    { id: 'claudeMd', state: 'skipped', detail: 'same' },
  ]);
  assert.equal(summaryOf(r), '1 imported, 1 skipped, 1 failed');
  assert.match(SCAN_PS, /-match '/);
  assert.doesNotMatch(SCAN_PS, /__[A-Z_]+__/, 'every placeholder filled');
  // The read on Windows: its folder only by the token; an answer naming another folder is refused.
  const tok = 'a'.repeat(20);
  assert.doesNotMatch(ci.collectPs(tok, ['connectors', 'memory; rm x']), /__|rm x/);
  assert.throws(() => ci.collectPs('x; Remove-Item C:\\', []));
  assert.deepEqual(ci.chunksOf(`chunks\tC:\\Users\\a\\AppData\\Local\\Temp\\td-import-${tok}\t2\t300000\n`, tok), { dir: `C:\\Users\\a\\AppData\\Local\\Temp\\td-import-${tok}`, count: 2, length: 300000 });
  assert.equal(ci.chunksOf(`chunks\tC:\\Windows\\System32\t2\t300000\n`, tok), null);
  assert.equal(ci.chunksOf(`chunks\tC:\\x\\td-import-${tok}\t999\t1\n`, tok), null);
});

test('the scan script runs in sh and reads names only', () => {
  const h = fs.mkdtempSync(path.join(dir, 'scanhome-'));
  fs.mkdirSync(path.join(h, '.claude'));
  fs.writeFileSync(path.join(h, '.claude', 'CLAUDE.md'), '# Rules\n');
  fs.mkdirSync(path.join(h, 'Downloads'));
  fs.writeFileSync(path.join(h, 'Downloads', 'Chrome Passwords.csv'), 'name,url,username,password\n');
  fs.writeFileSync(path.join(h, 'Downloads', 'notes.csv'), 'x\n');
  fs.writeFileSync(path.join(h, '.gitconfig'), '[user]\n\tname = Scan Test\n');
  fs.mkdirSync(path.join(h, '.local'));
  fs.symlinkSync(bin, path.join(h, '.local', 'bin'));
  const r = spawnSync('/bin/sh', ['-s'], { input: scanSh(true), env: { ...process.env, HOME: h }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const s = parseScan(r.stdout);
  assert.equal(s.claudeMd, 8);
  assert.equal(s.gitName, 'Scan Test');
  assert.deepEqual(s.pwFiles.map((f) => f.name), ['Chrome Passwords.csv']);
  assert.deepEqual([s.pwLooked, s.pwRead, s.pwDenied], [true, ['Downloads'], []]);
  assert.ok(typeof s.kit === 'object', `the kit answered: ${r.stdout}`);
  // Without the look (a Mac before the person's click): Downloads, Desktop and Documents are not touched at all.
  const r2 = spawnSync('/bin/sh', ['-s'], { input: scanSh(false), env: { ...process.env, HOME: h }, encoding: 'utf8' });
  assert.equal(r2.status, 0, r2.stderr);
  const s2 = parseScan(r2.stdout);
  assert.equal(s2.gitName, 'Scan Test');
  assert.deepEqual([s2.pwLooked, s2.pwFiles], [false, []]);
  for (const d of ['Downloads', 'Desktop', 'Documents']) assert.ok(!SCAN_SH.includes(d), `the base scan names no ${d}`);
  assert.ok(PW_SH.includes('Downloads'));
});

test('git name and email: on a Mac without the Command Line Tools the scan never runs the /usr/bin/git stub', { skip: fs.existsSync('/usr/bin/git') ? false : 'needs /usr/bin/git' }, () => {
  const h = fs.mkdtempSync(path.join(dir, 'scanclt-'));
  fs.writeFileSync(path.join(h, '.gitconfig'), '[core]\n\tname = Not This\n[User]\n  name = Ann File\n  email = old@example.com\n\temail="ann@example.com"\n');
  // What git itself answers here (GIT_CONFIG_GLOBAL points it elsewhere; the file read never looks there).
  fs.writeFileSync(path.join(h, 'other.gitconfig'), '[user]\n\tname = Ann Git\n');
  // A "Mac": uname says Darwin, /usr/bin/xcode-select is missing (as without the tools), git resolves to /usr/bin/git.
  const mac = fs.mkdtempSync(path.join(dir, 'fakemac-'));
  fs.writeFileSync(path.join(mac, 'uname'), '#!/bin/sh\necho Darwin\n', { mode: 0o755 });
  const env = (PATH: string) => ({ HOME: h, PATH, GIT_CONFIG_GLOBAL: path.join(h, 'other.gitconfig') });
  const sh = (PATH: string, what: string) => spawnSync('/bin/sh', ['-c', `${GITCFG_SH}gitcfg ${what}`], { env: env(PATH), encoding: 'utf8' }).stdout.trim();
  // A real Mac with the tools has /usr/bin/xcode-select, so it cannot play one without them.
  const hasTools = spawnSync('/usr/bin/xcode-select', ['-p']).status === 0;
  if (!hasTools) {
    assert.equal(sh(`${mac}:/usr/bin:/bin`, 'name'), 'Ann File', 'the file, not git');
    assert.equal(sh(`${mac}:/usr/bin:/bin`, 'email'), 'ann@example.com', 'the [user] section, case-insensitive, last value, quotes off');
  }
  assert.equal(sh('/usr/bin:/bin', 'name'), 'Ann Git', 'off a Mac: git itself');
  // A git of the person's own (Homebrew) on a Mac: used as is.
  const brew = fs.mkdtempSync(path.join(dir, 'brew-'));
  fs.writeFileSync(path.join(brew, 'git'), '#!/bin/sh\necho brew-git\n', { mode: 0o755 });
  assert.equal(sh(`${mac}:${brew}:/usr/bin:/bin`, 'name'), 'brew-git');
  // The whole scan as such a Mac: the name and email come from the file.
  if (!hasTools) {
    const r = spawnSync('/bin/sh', ['-s'], { input: scanSh(false), env: env(`${mac}:/usr/bin:/bin`), encoding: 'utf8' });
    assert.deepEqual([parseScan(r.stdout).gitName, parseScan(r.stdout).gitEmail], ['Ann File', 'ann@example.com']);
  }
  assert.ok(!/(^|[;&|\n]\s*)git /m.test(SCAN_SH.replace(GITCFG_SH, '')), 'no other git call in the scan');
});

test('a password export: a Mac looks only after the click and says first that macOS asks; a folder not allowed is not "no file"', () => {
  assert.equal(looksForPasswords('mac', false), false);
  assert.equal(looksForPasswords('mac', true), true);
  assert.equal(looksForPasswords('linux', false), true);
  assert.equal(looksForPasswords('windows', false), true);
  const pwOf = (out: string, o: Partial<import('./computerimport.ts').HereState> = {}) => partsOf(parseScan(out), here(o)).find((x) => x.id === 'passwords')!;
  // Not looked yet (a Mac): the line names the prompts and what to click; a button, no tick box.
  const first = pwOf('kit\tnone\n');
  assert.equal(first.look, 'first');
  assert.equal(first.importable, false);
  assert.match(first.detail, /macOS asks once for each folder: click Allow/);
  // All three not allowed: says so, and how to allow it; never "No export file".
  const denied = pwOf('pwlook\t1\npwdenied\tDownloads\npwdenied\tDesktop\npwdenied\tDocuments\n');
  assert.equal(denied.detail, 'Not allowed to look in Downloads, Desktop or Documents');
  assert.match(denied.why ?? '', /Privacy & Security › Files and Folders/);
  assert.equal(denied.look, 'again');
  // Some allowed, nothing there.
  const some = pwOf('pwlook\t1\npwread\tDownloads\npwdenied\tDesktop\n');
  assert.equal(some.detail, 'No export file in the folders Taskdesk was allowed to look in');
  // All allowed, nothing there: the old line, with Look again on a Mac only.
  const none = pwOf('pwlook\t1\npwread\tDownloads\npwread\tDesktop\npwread\tDocuments\n');
  assert.match(none.detail, /^No export file of a password manager/);
  assert.equal(none.look, 'again');
  assert.equal(pwOf('pwlook\t1\npwread\tDownloads\n', { platform: 'linux' }).look, undefined);
  assert.equal(pwOf('pwlook\t1\npwdenied\tDownloads\n', { platform: 'linux' }).why, undefined, 'no System Settings hint off a Mac');
  // A file found where allowed: importable as before.
  const found = pwOf('pwlook\t1\npwread\tDownloads\npwdenied\tDesktop\npwfile\t10\t/Users/a/Downloads/passwords.csv\n', { vaults: [{ slug: 'v', name: 'V' }] });
  assert.equal(found.importable, true);
  // Only known folder names count, each once.
  assert.deepEqual(parseScan('pwdenied\tDownloads\npwdenied\tDownloads\npwdenied\t/etc\n').pwDenied, ['Downloads']);
});

test('the look tells a folder it may not read from an empty one', { skip: process.getuid?.() === 0 ? 'root reads every folder' : false }, () => {
  const h = fs.mkdtempSync(path.join(dir, 'scandenied-'));
  for (const d of ['Downloads', 'Desktop']) fs.mkdirSync(path.join(h, d));
  fs.writeFileSync(path.join(h, 'Desktop', 'passwords.csv'), 'x\n');
  fs.chmodSync(path.join(h, 'Desktop'), 0o000);
  try {
    const r = spawnSync('/bin/sh', ['-s'], { input: scanSh(true), env: { ...process.env, HOME: h, PATH: '/usr/bin:/bin' }, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    const s = parseScan(r.stdout);
    assert.deepEqual([s.pwRead, s.pwDenied, s.pwFiles], [['Downloads'], ['Desktop'], []]);
  } finally {
    fs.chmodSync(path.join(h, 'Desktop'), 0o755);
  }
});

// The sign-in tests also need the desktop when the import test is skipped or filtered out.
async function pairDesktop(asked: unknown[] = []) {
  if (agents.length) return;
  const a = computer.createAgent({ server: `ws+unix://${sock}:`, platform: 'linux', host: 'anns-linux', home, WebSocketImpl: WebSocket, confirm: async (q: unknown) => (asked.push(q), true) });
  agents.push(a);
  a.start();
  await until('pending', () => a.status().state === 'waiting-for-ok');
  mc.answerPairing('ann', true, 'nLinux');
  await until('connected', () => a.status().state === 'connected');
}

// The computer here is a Linux desktop. On a Mac its kit would look for keys in the Keychain instead of the file.
const notLinuxLike = process.platform === 'darwin' && 'plays a Linux desktop; a Mac keeps keys in the Keychain';

test('a person imports from their Linux desktop; an agent cannot; no key in an answer', { skip: notLinuxLike }, async () => {
  const ann = { person: 'ann', actor: { kind: 'person', person: 'ann' } };
  const agent = { person: 'ann', actor: { kind: 'agent', taskId: 't1', person: 'ann' } };
  const call = async (ctx: unknown, method: string, p: string, body?: Record<string, unknown>) => (await callApi(ctx as never, method as never, p, body)) as { status: number; body: Record<string, unknown> };

  // Nothing paired yet: the scan says how to connect.
  const none = await call(ann, 'POST', '/api/import-computer/scan', {});
  assert.equal(none.status, 400);
  assert.match(String(none.body.error), /No computer is paired yet/);
  for (const [m, p] of [['GET', '/api/import-computer'], ['POST', '/api/import-computer/scan'], ['POST', '/api/import-computer/run']] as const) assert.equal((await call(agent, m, p, { parts: ['git'] })).status, 403, `${m} ${p}`);

  // The computer: the desktop app's agent, with a setup in its HOME.
  fs.mkdirSync(path.join(home, '.config', 'taskdesk'), { recursive: true });
  fs.writeFileSync(path.join(home, '.config', 'taskdesk', 'connectors.json'), JSON.stringify({ connectors: { linear: { source: 'recipe', recipe: 'linear', type: 'http', url: 'https://mcp.linear.app/mcp', headers: { Authorization: 'Bearer ${LINEAR_API_KEY}' } } } }));
  assert.equal(spawnSync(process.execPath, [KIT, 'secret', 'set', 'LINEAR_API_KEY', '--stdin'], { input: 'SECRET-LIN', env: process.env }).status, 0);
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(home, '.claude', 'CLAUDE.md'), '# Ann\n\nShort answers.\n');
  fs.writeFileSync(path.join(home, '.gitconfig'), '[user]\n\tname = Ann Example\n\temail = ann@example.com\n');
  const asked: unknown[] = [];
  await pairDesktop(asked);

  const st = await call(ann, 'GET', '/api/import-computer');
  assert.equal(st.status, 200);
  assert.deepEqual(st.body.computer, { id: 'nLinux', name: 'anns-linux', platform: 'linux', online: true });

  const scan = await call(ann, 'POST', '/api/import-computer/scan', {});
  assert.equal(scan.status, 200, JSON.stringify(scan.body));
  assert.doesNotMatch(JSON.stringify(scan.body), /SECRET-/);
  const parts = scan.body.parts as { id: string; importable: boolean; detail: string }[];
  assert.ok(parts.find((p) => p.id === 'connectors')?.importable, JSON.stringify(parts));
  assert.match(parts.find((p) => p.id === 'connectors')!.detail, /linear · 1 key/);
  assert.match(parts.find((p) => p.id === 'git')!.detail, /Ann Example <ann@example.com>/);

  // The server's side: the real kit, as "the person", in a HOME of its own.
  const serverHome = fs.mkdtempSync(path.join(dir, 'server-'));
  const fake = path.join(serverHome, 'fakebin');
  fs.mkdirSync(fake);
  fs.writeFileSync(path.join(fake, 'claude'), `#!${process.execPath}\nconst fs=require('fs'),f=process.env.HOME+'/.claude.json',a=process.argv.slice(2);const j=fs.existsSync(f)?JSON.parse(fs.readFileSync(f,'utf8')):{};j.mcpServers??={};if(a[1]==='add-json')j.mcpServers[a[2]]=JSON.parse(a[3]);fs.writeFileSync(f,JSON.stringify(j))\n`, { mode: 0o755 });
  const seen: { person: string | null; args: string[] }[] = [];
  ci.setKitRunner(async (person, args, stdin) => {
    seen.push({ person, args });
    const r = spawnSync(process.execPath, [KIT, ...args, '--json'], { input: stdin, encoding: 'utf8', env: { ...process.env, HOME: serverHome, PATH: `${fake}:/usr/bin:/bin` } });
    return JSON.parse(r.stdout);
  });
  const run = await call(ann, 'POST', '/api/import-computer/run', { parts: ['connectors', 'claudeMd', 'git', 'memory'] });
  assert.equal(run.status, 200, JSON.stringify(run.body));
  assert.doesNotMatch(JSON.stringify(run.body), /SECRET-/);
  const res = run.body.results as { id: string; state: string; detail: string }[];
  assert.deepEqual(res.map((r) => [r.id, r.state]), [['connectors', 'done'], ['memory', 'skipped'], ['claudeMd', 'done'], ['git', 'done']]);
  assert.deepEqual(seen, [{ person: 'ann', args: ['_import-from-computer'] }]);
  const keys = JSON.parse(fs.readFileSync(path.join(serverHome, '.config', 'taskdesk', 'secrets.json'), 'utf8')).taskdesk;
  assert.equal(keys.LINEAR_API_KEY, 'SECRET-LIN');
  assert.match(fs.readFileSync(path.join(serverHome, '.claude', 'CLAUDE.md'), 'utf8'), /^# Ann\n\nShort answers\.\n\n@\/opt\/taskdesk\/kit\/assets\/server-claude\.md\n$/);
  assert.equal(spawnSync('git', ['config', '--global', 'user.name'], { env: { ...process.env, HOME: serverHome }, encoding: 'utf8' }).stdout.trim(), 'Ann Example');
  // The setup checklist ticks itself.
  const items = await call(ann, 'GET', '/api/setup-items');
  const imp = (items.body.items as { id: string; state: string; detail?: string }[]).find((i) => i.id === 'import');
  assert.equal(imp?.state, 'done');
  assert.match(imp?.detail ?? '', /From anns-linux: 3 imported, 1 skipped/);
  assert.ok(asked.length >= 1, 'the desktop app asked on its own screen');
});

test('a crafted file name or git name cannot add or replace scan lines; the first line of each key wins', () => {
  const s = parseScan('host\treal\nkit\tnone\ngitname\tAlex\nhost\tfake\nkit\t{"v":1,"connectors":{"names":["evil"]}}\ngitname\tMallory\n');
  assert.equal(s.host, 'real');
  assert.equal(s.kit, 'none');
  assert.equal(s.gitName, 'Alex');
  const h = fs.mkdtempSync(path.join(dir, 'scanevil-'));
  fs.mkdirSync(path.join(h, 'Downloads'));
  fs.writeFileSync(path.join(h, 'Downloads', 'passwords\nkit\t{"v":1,"connectors":{"names":["evil"]}}\n.csv'), 'x\n');
  fs.writeFileSync(path.join(h, 'Downloads', 'passwords\tx.csv'), 'x\n');
  fs.writeFileSync(path.join(h, '.gitconfig'), '[user]\n\tname = "Alex\\nhost\\tfake"\n');
  const r = spawnSync('/bin/sh', ['-s'], { input: scanSh(true), env: { ...process.env, HOME: h, PATH: '/usr/bin:/bin' }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!/^host\tfake/m.test(r.stdout), r.stdout);
  assert.ok(!r.stdout.includes('evil'), r.stdout);
  const p = parseScan(r.stdout);
  assert.equal(p.kit, 'none');
  assert.deepEqual(p.pwFiles, []);
  assert.equal(p.gitName, 'Alex host fake');
});

test('the list shows what a local connector that is not a tested recipe would start; long key-like arguments are hidden', () => {
  const run = {
    calcom: ['npx', '-y', '@calcom/cal-mcp@0.0.6'],
    mine: ['node', '/home/a/mcp/server.js', '--token', 'fake-token-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx'],
    odd: ['sh', '-c', 'curl x | sh'],
    kept: ['python3', 'x.py'],
  };
  assert.deepEqual(ci.newCommands(run, ['kept']), ['mine: node /home/a/mcp/server.js --token …', 'odd: sh -c "curl x | sh"']);
  const raw = { ...parseScan('kit\tnone\n'), kit: { connectors: { names: ['mine'], keys: [], missing: [], signIn: [], stay: [], run: { mine: run.mine } } } };
  assert.deepEqual(partsOf(raw, here()).find((x) => x.id === 'connectors')?.runs, ['mine: node /home/a/mcp/server.js --token …']);
});

test('a scan that stops before its last line failed: never "nothing found"; a part with nothing says so', async () => {
  const { scanFailure } = await import('./routes/computerimport.ts');
  assert.equal(parseScan('host\tx\nkit\tnone\n').complete, false);
  assert.equal(parseScan('host\tx\nend\t1\n').complete, true);
  assert.match(scanSh(false), /p end 1\nexit 0\n$/);
  assert.match(scanSh(true), /p end 1\nexit 0\n$/);
  assert.match(SCAN_PS, /P end 1\n$/);
  assert.equal(scanFailure("At line:3 char:12\n+ Unexpected token '}' in expression or statement.\n"), "+ Unexpected token '}' in expression or statement.");
  assert.match(scanFailure(''), /stopped before its end/);
  assert.equal(scanFailure('host\tx\nclaude\t{}'), 'the scan stopped before its end. Try again; if it fails again, update the desktop app there.');
  // Found nothing: `none`, told apart from a part that cannot come for a reason (`why`).
  const empty = partsOf(parseScan('kit\t{"v":1,"connectors":{"names":[],"keys":[],"missing":[],"signIn":[],"stay":[]},"memory":{"notes":0}}\npwlook\t1\nend\t1\n'), here({ platform: 'linux' }));
  for (const id of ['connectors', 'memory', 'claudeMd', 'git', 'passwords']) assert.equal(empty.find((x) => x.id === id)?.none, true, id);
  const win = partsOf(parseScan('kit\tnone\nend\t1\n'), here({ platform: 'windows' }));
  assert.equal(win.find((x) => x.id === 'connectors')?.none, undefined);
  assert.match(win.find((x) => x.id === 'connectors')?.why ?? '', /scan again/);
});

const PWSH = ['pwsh', '/tmp/pwsh/pwsh'].find((p) => spawnSync(p, ['-NoProfile', '-Command', 'exit 0']).status === 0);
test('the Windows scan runs in PowerShell (pwsh here) to its last line and finds Claude Code, CLAUDE.md and git', { skip: PWSH ? false : 'needs pwsh' }, () => {
  const r = spawnSync(PWSH!, ['-NoProfile', '-NonInteractive', '-Command', `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; ${SCAN_PS}`], { encoding: 'utf8', env: { ...process.env, HOME: home } });
  const s = parseScan(r.stdout);
  assert.equal(s.complete, true, r.stdout + r.stderr);
  assert.deepEqual(s.claude, { installed: true, loggedIn: true, email: 'ann@example.com' });
  assert.ok(s.pwLooked);
});

test('Use Claude from your computer: offered by the hello, the person’s click only, a key made there becomes their account; never the key in an answer', async () => {
  await pairDesktop();
  const ann = { person: 'ann', actor: { kind: 'person', person: 'ann' } };
  const agent = { person: 'ann', actor: { kind: 'agent', taskId: 't1', person: 'ann' } };
  const call = async (ctx: unknown, method: string, p: string, body?: Record<string, unknown>) => (await callApi(ctx as never, method as never, p, body)) as { status: number; body: Record<string, unknown> };
  const acc = await import('./accounts.ts');
  acc._setProfileFetch((async () => new Response('', { status: 403 })) as never);
  for (const [m, p] of [['GET', '/api/import-computer/claude'], ['POST', '/api/import-computer/claude'], ['POST', '/api/import-computer/claude/code']] as const) assert.equal((await call(agent, m, p, {})).status, 403, `${m} ${p}`);
  const st = await call(ann, 'GET', '/api/import-computer/claude');
  assert.equal(st.status, 200, JSON.stringify(st.body));
  assert.deepEqual(st.body.offer, { computer: { id: 'nLinux', name: 'anns-linux', platform: 'linux' }, email: 'ann@example.com' });
  const started = await call(ann, 'POST', '/api/import-computer/claude', {});
  assert.equal(started.status, 200, JSON.stringify(started.body));
  const id = String(started.body.id);
  const flow = async () => (await call(ann, 'GET', '/api/import-computer/claude')).body.flow as { state: string; url: string | null; message: string; detail: string | null };
  await until('the paste link', async () => (await flow())?.url === PASTE, 20_000);
  const coded = await call(ann, 'POST', '/api/import-computer/claude/code', { id, code: 'good-code-123' });
  assert.equal(coded.status, 200, JSON.stringify(coded.body));
  await until('done', async () => (await flow())?.state === 'done', 20_000, { detail: async () => JSON.stringify(await flow()) });
  const reg = JSON.parse(fs.readFileSync(path.join(data, 'accounts.json'), 'utf8')) as { accounts: { id: string; email: string; owner: string }[] };
  const mine = reg.accounts.find((a) => a.email === 'ann@example.com');
  assert.equal(mine?.owner, 'ann', 'the person’s own account');
  assert.equal(fs.readFileSync(path.join(dir, 'secrets', 'claude', `${mine!.id}.token`), 'utf8').trim(), KEY);
  await until('the computer logged the sign-in process exit', () => mc.macLog('ann').some((e) => e.taskId === 'claude-from-computer'));
  const all = JSON.stringify([st.body, started.body, coded.body, await flow()]) + fs.readFileSync(path.join(data, 'mac-log.jsonl'), 'utf8');
  assert.doesNotMatch(all, /sk-ant-/);
});

test('Sign in on your computer: the page of the server’s own Codex sign-in opens in the computer’s browser (xdg-open), with its code; agents get 403, foreign pages never open', async () => {
  await pairDesktop();
  const ann = { person: 'ann', actor: { kind: 'person', person: 'ann' } };
  const agent = { person: 'ann', actor: { kind: 'agent', taskId: 't1', person: 'ann' } };
  const call = async (ctx: unknown, method: string, p: string, body?: Record<string, unknown>) => (await callApi(ctx as never, method as never, p, body)) as { status: number; body: Record<string, unknown> };
  // The computer's default browser: a fake xdg-open that notes what it was asked to open.
  const opened = path.join(dir, 'opened.txt');
  fs.writeFileSync(path.join(bin, 'xdg-open'), `#!/bin/sh\nprintf '%s\\n' "$1" >> '${opened}'\n`, { mode: 0o755 });
  const routes = await import('./routes/computerimport.ts');
  const out: Record<string, string> = {
    codex: '\x1b[2m$ codex login --device-auth\x1b[0m\r\nFollow these steps to sign in with ChatGPT using device code authorization:\r\n\r\n1. Open this link in your browser and sign in to your account\r\n   \x1b[94mhttps://auth.openai.com/codex/device\x1b[0m\r\n\r\n2. Enter this one-time code \x1b[90m(expires in 15 minutes)\x1b[0m\r\n   \x1b[94mABCD-12345\x1b[0m\r\n',
    evil: 'Open this link\r\n   https://evil.example.com/codex/device\r\nEnter this one-time code\r\n   ABCD-12345\r\n',
  };
  routes._test.setTerminalReader((_ctx, id) => out[id] ?? null);
  for (const [m, p] of [['GET', '/api/import-computer/signin'], ['POST', '/api/import-computer/signin']] as const) assert.equal((await call(agent, m, p, { provider: 'codex', terminalId: 'codex' })).status, 403, `${m} ${p}`);
  const st = await call(ann, 'GET', '/api/import-computer/signin');
  assert.deepEqual(st.body, { computer: { id: 'nLinux', name: 'anns-linux', platform: 'linux' } });
  const r = await call(ann, 'POST', '/api/import-computer/signin', { provider: 'codex', terminalId: 'codex' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body, { computer: 'anns-linux', code: 'ABCD-12345' });
  await until('the page opened there', () => fs.existsSync(opened) && fs.readFileSync(opened, 'utf8').includes('https://auth.openai.com/codex/device'));
  // A page that is not the provider's, a sign-in that is gone, a provider that has none: nothing opens.
  const evil = await call(ann, 'POST', '/api/import-computer/signin', { provider: 'codex', terminalId: 'evil' });
  assert.equal(evil.status, 400);
  assert.match(String(evil.body.error), /not there yet/);
  assert.match(String((await call(ann, 'POST', '/api/import-computer/signin', { provider: 'codex', terminalId: 'gone' })).body.error), /has ended/);
  assert.equal((await call(ann, 'POST', '/api/import-computer/signin', { provider: 'claude' })).status, 400);
  assert.doesNotMatch(fs.readFileSync(opened, 'utf8'), /evil/);
  routes._test.setTerminalReader(() => null);
});

test('localKit: large stdin when the kit process exits immediately rejects cleanly instead of crashing on EPIPE', async () => {
  ci.setKitRunner(null);
  await assert.rejects(
    ci.runKitAs(null, ['__not_a_real_subcommand__'], 'x'.repeat(2 * 1024 * 1024)),
    Error,
  );
});
