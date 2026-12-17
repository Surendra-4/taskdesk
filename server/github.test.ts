// The setup checklist's GitHub step (github.ts): the login from `gh api user`, and the sign-in command.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GH_LOGIN_CARD, ghLoginCommand, parseLogin, refreshArgs } from './github.ts';

test('the login is a GitHub user name, nothing else', () => {
  assert.equal(parseLogin('octocat\n'), 'octocat');
  assert.equal(parseLogin('warning: something\nmy-name\n'), 'my-name');
  assert.equal(parseLogin(''), null);
  assert.equal(parseLogin('gh: To get started with GitHub CLI, please run:  gh auth login'), null);
  assert.equal(parseLogin('-bad'), null);
  assert.equal(parseLogin('a'.repeat(40)), null);
});

test('a managed user\'s login, the name with an underscore and the enterprise\'s short code, is a login too', () => {
  assert.equal(parseLogin('alex_acme\n'), 'alex_acme');
  assert.equal(parseLogin('alex-example_acme\n'), 'alex-example_acme');
  assert.equal(parseLogin(`${'a'.repeat(34)}_acme`), `${'a'.repeat(34)}_acme`);
  assert.equal(parseLogin(`${'a'.repeat(35)}_acme`), null);
  assert.equal(parseLogin('_acme'), null);
  assert.equal(parseLogin('alex_'), null);
  assert.equal(parseLogin('alex_acme_corp'), null);
  assert.equal(parseLogin('alex_ac-me'), null);
});

test('the sign-in goes through Taskdesk\'s GitHub App, never the GitHub CLI\'s own login with its broad scopes', () => {
  const cmd = ghLoginCommand();
  // A shell command line: cmd.exe on Windows has no shebang and no single quotes, so the kit runs through node there.
  if (process.platform === 'win32') {
    assert.ok(cmd.startsWith(`"${process.execPath}" "`), cmd);
    assert.match(cmd, /\\kit\\bin\\taskdesk" github login$/);
  } else {
    assert.match(cmd, /\/kit\/bin\/taskdesk' github login$/);
  }
  assert.doesNotMatch(cmd, /gh auth login|--scopes/);
  assert.equal(GH_LOGIN_CARD, 'taskdesk github login');
});

test('refresh signs out non-app GitHub logins only on a server, never on the person\'s own computer', () => {
  assert.deepEqual(refreshArgs(true), ['github', 'refresh', '--quiet', '--only-app']);
  assert.deepEqual(refreshArgs(false), ['github', 'refresh', '--quiet']);
});
