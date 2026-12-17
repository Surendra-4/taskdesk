import { test } from 'node:test';
import assert from 'node:assert/strict';
import { has, serverCaps, type Caps } from './caps.ts';
import { KEYMAP } from './keymap.data.ts';

// Settings › Keybindings lists a key only when its feature is there (keymap.data.ts `feature`): every action with
// this default key (or this fixed text) must be shown.
const helpRowShown = (key: string, c: Caps): boolean => {
  const norm = key.replace(/, /g, ' ').replace(/\s+\(.*\)$/, '');
  const hits = KEYMAP.filter((a) => a.keys.includes(norm) || a.fixed === norm || (key.includes('Memory') && a.id === 'taskdesk.memory'));
  return hits.every((a) => !a.feature || has(a.feature, c));
};

const make = (over: Partial<Caps> = {}): Caps => ({ ...serverCaps(null), server: false, electron: false, updater: false, ...over });

test('an older server without caps: everything shows as before', () => {
  const c = make({ server: true });
  for (const k of ['⇧I', '⇧B', '⌃⌥T', '⇧D']) assert.equal(helpRowShown(k, c), true, k);
});

test('a plain Mac in a browser: no iPhone, no Taskdesk Chrome, no voice, no update, no Mac app keys', () => {
  const c = make({ ...serverCaps({ serverLinked: false, mobile: false, push: false, dictation: false, awakeReady: false }) });
  for (const k of ['⇧I', '⇧B', '⌃⌥T', '⇧U', '⇧D']) assert.equal(helpRowShown(k, c), false, k);
  assert.equal(helpRowShown('⇧W', c), true);
  assert.equal(helpRowShown('⌘K', c), true);
});

test('our shared server: everything it has shows', () => {
  const c = make({ server: true, electron: true, updater: true, multiplayer: true, incognito: true });
  for (const k of ['⇧I', '⇧B', '⇧V', '⌃⌥T', '⇧U', '⇧D']) assert.equal(helpRowShown(k, c), true, k);
  assert.equal(helpRowShown('⇧W', c), false);
  assert.equal(has('incognito', c), true);
  assert.equal(has('logins', c), true);
});

test('a Mac linked to a server shows its Taskdesk Chrome', () => {
  assert.equal(has('browser', make({ serverLinked: true })), true);
  assert.equal(has('browser', make({ serverLinked: false })), false);
});

test('a server of the Taskdesk network (its phone listener not up yet) still offers Phone app and ⇧I', () => {
  const c = make({ ...serverCaps({ mobile: false, mesh: true }), server: true });
  assert.equal(has('iphone', c), true);
  assert.equal(has('memory', c), true);
  assert.equal(helpRowShown('⇧I', c), true);
  assert.equal(helpRowShown('⇧J  (Memory, on a phone)', c), true);
});

test('a server with neither phone listener nor mesh hides Phone app and ⇧I', () => {
  const c = make({ ...serverCaps({ mobile: false, mesh: false }), server: true });
  assert.equal(has('iphone', c), false);
  assert.equal(has('memory', c), false);
  assert.equal(helpRowShown('⇧I', c), false);
});
