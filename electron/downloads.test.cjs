const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const path = require('node:path');
const { safeName, freePath, attach } = require('./downloads.cjs');

test('a download name stays a plain file name', () => {
  assert.equal(safeName('taskdesk-oss-manager.md'), 'taskdesk-oss-manager.md');
  assert.equal(safeName('../../etc/passwd'), 'passwd');
  assert.equal(safeName('C:\\Users\\x\\evil.exe'), 'evil.exe');
  assert.equal(safeName('.bashrc'), 'bashrc');
  assert.equal(safeName('a\u0000b?.txt'), 'a_b_.txt');
  assert.equal(safeName(''), 'download');
  assert.equal(safeName('..'), 'download');
});

test('a name already in the folder gets a number', () => {
  const taken = new Set([path.join('/d', 'chat.md'), path.join('/d', 'chat (2).md')]);
  assert.equal(freePath('/d', 'chat.md', (p) => taken.has(p)), path.join('/d', 'chat (3).md'));
  assert.equal(freePath('/d', 'notes', () => false), path.join('/d', 'notes'));
});

function fakeItem(name) {
  const item = new EventEmitter();
  item.getFilename = () => name;
  item.setSavePath = (p) => (item.saved = p);
  return item;
}

test('every download is saved into the folder without a dialog, and the page is told', () => {
  const ses = new EventEmitter();
  const told = [];
  attach(ses, { dir: () => '/home/x/Downloads', tell: (c, info) => told.push([c, info]), exists: () => false });
  const a = fakeItem('chat.md');
  const b = fakeItem('chat.md');
  ses.emit('will-download', {}, a, 'page');
  // A second one of the same name while the first still runs does not write into the same file.
  ses.emit('will-download', {}, b, 'page');
  assert.equal(a.saved, path.join('/home/x/Downloads', 'chat.md'));
  assert.equal(b.saved, path.join('/home/x/Downloads', 'chat (2).md'));
  a.emit('done', {}, 'completed');
  assert.deepEqual(told, [['page', { state: 'completed', name: 'chat.md', folder: 'Downloads' }]]);
});
