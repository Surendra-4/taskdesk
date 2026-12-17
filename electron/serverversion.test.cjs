const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { UPDATE_COMMAND, oldServiceNotice, dueOnce, isLocal } = require('./serverversion.cjs');

const remote = 'https://taskdesk.example.com';

test('a server without /api/version is older than the app', () => {
  const n = oldServiceNotice(remote, 404, { error: 'Not found' });
  assert.match(n.message, /older Taskdesk/);
  assert.equal(n.command, UPDATE_COMMAND);
  assert.ok(n.detail.includes(UPDATE_COMMAND));
});

test('a 200 that is not the route (an HTML page) counts as old too', () => {
  assert.ok(oldServiceNotice(remote, 200, null));
});

test('a server that answers is left to its own sidebar notice', () => {
  assert.equal(oldServiceNotice(remote, 200, { mode: 'server', commit: 'abc', behind: { stale: true } }), null);
  assert.equal(oldServiceNotice(remote, 200, { mode: 'mac' }), null);
});

test('errors, sign-in problems and restarts say nothing', () => {
  for (const s of [401, 403, 500, 502, 0]) assert.equal(oldServiceNotice(remote, s, null), null);
});

test('the local service gets the Update Now hint, no root command', () => {
  assert.ok(isLocal('http://127.0.0.1:5270'));
  const n = oldServiceNotice('http://127.0.0.1:5270', 404, null);
  assert.equal(n.command, null);
  assert.match(n.detail, /Update Now/);
});

test('dueOnce: once a day per address', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-app-version-'));
  const file = path.join(dir, 'seen.json');
  try {
    assert.equal(dueOnce(file, remote, 1_000), true);
    assert.equal(dueOnce(file, remote, 2_000), false);
    assert.equal(dueOnce(file, 'https://other.example.com', 2_000), true);
    assert.equal(dueOnce(file, remote, 1_000 + 86_400_000), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
