// cleanEnv: what agent sessions, terminals and their commands inherit from the service.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanEnv, serviceNodeDir } from './env.ts';
import { isServer } from './mode.ts';

test('sessions and terminals never get the service sockets', () => {
  const saved = { ...process.env };
  try {
    process.env.TASKDESK_SOCKET = '/tmp/td-env-test/http.sock';
    process.env.TASKDESK_ADMIN_SOCKET = '/tmp/td-env-test/admin.sock';
    process.env.TASKDESK_SECRET_X = 'secret';
    process.env.TASKDESK_SOCKETS = '1';
    process.env.TASKDESK_DATA_HINT = 'kept';
    const env = cleanEnv({ TERM: 'xterm' });
    assert.equal(env.TASKDESK_SOCKET, undefined);
    assert.equal(env.TASKDESK_ADMIN_SOCKET, undefined);
    assert.equal(env.TASKDESK_SECRET_X, undefined);
    // Only the exact names go; other TASKDESK_ variables stay as before.
    assert.equal(env.TASKDESK_SOCKETS, '1');
    assert.equal(env.TASKDESK_DATA_HINT, 'kept');
    assert.equal(env.TERM, 'xterm');
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
});

test("a Mac without Apple's Command Line Tools: the git wrappers' folder stays before /usr/bin for sessions and terminals", { skip: process.platform === 'win32' ? "the Mac's own PATH" : isServer() && 'a Mac only path (a server puts /usr/bin first)' }, () => {
  const saved = process.env.PATH;
  try {
    const shims = '/Users/x/.taskdesk/bin-shims';
    // As server/cltshim.ts leaves it at the service's start (the desktop app's PATH, kit/lib/cltshim.mjs pathWithShims).
    process.env.PATH = `/app/runtime/bin:/Users/x/.local/bin:/opt/homebrew/bin:/usr/local/bin:${shims}:/usr/bin:/bin`;
    const parts = cleanEnv().PATH.split(':');
    assert.ok(parts.includes(shims));
    assert.ok(parts.indexOf(shims) < parts.indexOf('/usr/bin'));
    // A git of the person's own (Homebrew) is still found first.
    assert.ok(parts.indexOf('/opt/homebrew/bin') < parts.indexOf(shims));
  } finally {
    process.env.PATH = saved;
  }
});

test("Windows: the machine's own PATH, one entry under the name the code reads, Taskdesk's tools first", { skip: process.platform !== 'win32' ? 'Windows hands out `Path`' : false }, () => {
  const savedPath = process.env.PATH;
  const savedTools = process.env.TASKDESK_TOOLS;
  try {
    process.env.Path = 'C:\\Windows\\system32;C:\\node';
    process.env.TASKDESK_TOOLS = 'C:\\td\\bin';
    const env = cleanEnv();
    // One name for it: a second one in the block would never be read (and the POSIX folders a Mac or a server puts
    // on a session's PATH do not exist here).
    assert.equal(env.Path, undefined);
    assert.deepEqual(env.PATH.split(';'), ['C:\\td\\bin', 'C:\\Windows\\system32', 'C:\\node']);
  } finally {
    if (savedPath === undefined) delete process.env.Path;
    else process.env.Path = savedPath;
    if (savedTools === undefined) delete process.env.TASKDESK_TOOLS;
    else process.env.TASKDESK_TOOLS = savedTools;
  }
});

test("the service's Node folder goes on a server's PATH only when it is not a system folder (#3429)", () => {
  // install-server.sh: the service runs /usr/bin/node, so the PATH stays as it was.
  for (const node of ['/usr/bin/node', '/usr/local/bin/node', '/bin/node']) assert.deepEqual(serviceNodeDir(node), []);
  // Any other Node (a version manager, an official build in /opt): its folder, so `env node` finds it.
  assert.deepEqual(serviceNodeDir('/opt/node-v22/bin/node'), ['/opt/node-v22/bin']);
  assert.deepEqual(serviceNodeDir('/home/td/.nvm/versions/node/v22.18.0/bin/node'), ['/home/td/.nvm/versions/node/v22.18.0/bin']);
});
