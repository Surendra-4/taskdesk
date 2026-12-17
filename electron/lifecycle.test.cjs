const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { afterMainClosed, afterAllClosed, onReopen } = require('./lifecycle.cjs');

test('closing the main window quits on Windows and Linux, the Mac keeps running in the Dock (#1164)', () => {
  assert.equal(afterMainClosed({ platform: 'win32' }), 'quit');
  assert.equal(afterMainClosed({ platform: 'linux' }), 'quit');
  assert.equal(afterMainClosed({ platform: 'darwin' }), 'stay');
});

test('a quit that already runs is not started twice', () => {
  for (const platform of ['win32', 'linux', 'darwin']) {
    assert.equal(afterMainClosed({ platform, quitting: true }), 'stay');
    assert.equal(afterAllClosed({ platform, quitting: true }), 'stay');
  }
});

test('every window closed: the same rule, and the Mac quits when only its install window was open', () => {
  assert.equal(afterAllClosed({ platform: 'win32' }), 'quit');
  assert.equal(afterAllClosed({ platform: 'linux' }), 'quit');
  assert.equal(afterAllClosed({ platform: 'darwin' }), 'stay');
  assert.equal(afterAllClosed({ platform: 'darwin', hadMain: false }), 'quit');
  assert.equal(afterAllClosed({ platform: 'win32', hadMain: false }), 'quit');
});

test('a second start always shows a window: makes one when it was closed (#1164, #1178)', () => {
  // The window was closed (Windows/Linux before this fix, the Mac by design): a second start makes a new one.
  assert.equal(onReopen({ hasWindow: false }), 'create');
  // A hidden or covered window is shown and focused; a minimized one restored first (main.cjs then shows and focuses).
  assert.equal(onReopen({ hasWindow: true }), 'show');
  assert.equal(onReopen({ hasWindow: true, minimized: true }), 'restore');
  // Or the app had already quit with its last window: then nothing runs invisibly on Windows or Linux.
  for (const platform of ['win32', 'linux']) assert.equal(afterMainClosed({ platform }), 'quit');
});

test('no new window before the app is ready, while the install window is up, or while quitting', () => {
  assert.equal(onReopen({ hasWindow: false, ready: false }), 'none');
  assert.equal(onReopen({ hasWindow: false, blocked: true }), 'none');
  assert.equal(onReopen({ hasWindow: false, quitting: true }), 'none');
  assert.equal(onReopen({ hasWindow: true, quitting: true }), 'none');
});

test('main.cjs wires the rules: second-instance and activate reopen, both close paths quit by them', () => {
  const src = fs.readFileSync(path.join(__dirname, 'main.cjs'), 'utf8');
  const second = src.slice(src.indexOf("app.on('second-instance'"), src.indexOf("app.on('open-url'"));
  assert.match(second, /reopen\(\)/, 'second-instance must call reopen()');
  assert.doesNotMatch(second, /if \(win\) \{/, 'second-instance must not only act on an existing window');
  assert.match(src, /function reopen\(\)[\s\S]*?lifecycle\.onReopen\([\s\S]*?createWindow\(\)/);
  assert.match(src, /app\.on\('activate'[\s\S]*?lifecycle\.onReopen\(/);
  assert.match(src, /app\.on\('window-all-closed'[\s\S]*?lifecycle\.afterAllClosed\(/);
  assert.match(src, /win\.on\('closed'[\s\S]*?lifecycle\.afterMainClosed\([\s\S]*?app\.quit\(\)/);
  assert.match(src, /if \(!app\.requestSingleInstanceLock\(\)\) app\.exit\(0\);/, 'a second copy must end at once: app.quit() lets the rest of main.cjs run');
});
