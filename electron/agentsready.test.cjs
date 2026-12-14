// The agent CLIs a computer reports (agentsready.cjs): only plain command names, found in the session's folders,
// agy's sign-in file, the server's check of what a computer sent, and the checker's cache.
const test = require('node:test');
const assert = require('node:assert/strict');
const { binsOf, pathFromShell, dirsOf, agentsHere, agentsThereOf, createAgentsCheck, TTL_MS } = require('./agentsready.cjs');

test('only plain command names are checked', () => {
  assert.deepEqual(binsOf(['claude', 'agy', 'kiro-cli', '../etc/passwd', '/bin/sh', 'a b', 'x;rm', '', 7, 'claude']), ['claude', 'agy', 'kiro-cli']);
  assert.deepEqual(binsOf('claude'), []);
  assert.equal(binsOf(Array.from({ length: 100 }, (_, i) => `c${i}`)).length, 40);
});

test('the login shell PATH is read past what its files print', () => {
  assert.equal(pathFromShell('Welcome!\nnvm ready\n__TASKDESK_PATH__/a/bin:/b/bin\n'), '/a/bin:/b/bin');
  assert.equal(pathFromShell('no marker'), null);
  assert.equal(pathFromShell('__TASKDESK_PATH__\n'), null);
});

test('folders: ~/.local/bin and the install folders first, then the login shell and the app', () => {
  assert.deepEqual(dirsOf({ home: '/h', loginPath: '/h/.npm/bin:/usr/bin', envPath: '/usr/bin:/sbin', platform: 'linux' }), ['/h/.local/bin', '/opt/homebrew/bin', '/usr/local/bin', '/h/.npm/bin', '/usr/bin', '/sbin']);
  assert.deepEqual(dirsOf({ home: 'C:\\Users\\a', envPath: 'C:\\x;C:\\y', platform: 'win32' }).slice(1), ['C:\\x', 'C:\\y']);
});

test('installed when found in a folder; agy also signed in by its file', () => {
  const files = new Set(['/h/.local/bin/claude', '/usr/bin/agy', '/usr/bin/kiro-cli']);
  const exists = (f) => files.has(f);
  const dirs = ['/h/.local/bin', '/usr/bin'];
  assert.deepEqual(agentsHere(['claude', 'agy', 'kiro-cli', 'opencode'], { home: '/h', dirs, platform: 'linux', exists }), {
    claude: { cli: true },
    agy: { cli: true, signedIn: false },
    'kiro-cli': { cli: true },
    opencode: { cli: false },
  });
  files.add('/h/.gemini/antigravity-cli/antigravity-oauth-token');
  assert.deepEqual(agentsHere(['agy'], { home: '/h', dirs, platform: 'linux', exists }).agy, { cli: true, signedIn: true });
  // Not installed is never signed in.
  files.delete('/usr/bin/agy');
  assert.deepEqual(agentsHere(['agy'], { home: '/h', dirs, platform: 'linux', exists }).agy, { cli: false, signedIn: false });
});

test('Windows: the .exe or .cmd counts', () => {
  const exists = (f) => f === 'C:\\npm\\opencode.cmd';
  assert.deepEqual(agentsHere(['opencode', 'claude'], { home: 'C:\\Users\\a', dirs: ['C:\\npm'], platform: 'win32', exists }), { opencode: { cli: true }, claude: { cli: false } });
});

test('the server keeps only well-formed answers', () => {
  assert.equal(agentsThereOf(null), null);
  assert.equal(agentsThereOf([]), null);
  assert.deepEqual(agentsThereOf({ claude: { cli: true }, agy: { cli: false, signedIn: true }, 'bad name': { cli: true }, x: { cli: 'yes' }, y: null }), { claude: { cli: true }, agy: { cli: false, signedIn: false } });
});

test('the checker: nothing before the list, cached, checked again after its time', async () => {
  let t = 0;
  let stats = 0;
  let shells = 0;
  const check = createAgentsCheck({ home: '/h', env: { PATH: '/usr/bin' }, platform: 'linux', now: () => t, loginPath: async () => (shells++, '/h/bin'), exists: (f) => (stats++, f === '/h/bin/agy') });
  assert.equal(check.now(), null);
  assert.deepEqual(await check.setBins(['agy', 'claude']), { agy: { cli: true, signedIn: false }, claude: { cli: false } });
  const n = stats;
  t += 60_000;
  assert.deepEqual(check.now(), { agy: { cli: true, signedIn: false }, claude: { cli: false } });
  assert.equal(stats, n, 'cached within its time');
  t += TTL_MS;
  check.now();
  await check.refresh();
  assert.ok(stats > n, 'checked again');
  assert.equal(shells, 1, 'the login shell is read at most every 30 min');
});
