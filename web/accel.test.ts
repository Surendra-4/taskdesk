import { test } from 'node:test';
import assert from 'node:assert/strict';
import { accelKeys, accelOf } from './accel.ts';

const k = (code: string, m: Partial<Record<'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey', boolean>> = {}) => ({ code, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...m });

test('accelerator key caps, modifiers in the Mac order', () => {
  assert.deepEqual(accelKeys('Control+Alt+D', true), ['⌃', '⌥', 'D']);
  assert.deepEqual(accelKeys('Command+Shift+Space', true), ['⇧', '⌘', 'Space']);
  assert.deepEqual(accelKeys('Alt+Control+F5', false), ['Ctrl', 'Alt', 'F5']);
});

test('Super is Win on Windows and Super on Linux, never Ctrl', () => {
  assert.deepEqual(accelKeys('Control+Super+5', false, true), ['Ctrl', 'Win', '5']);
  assert.deepEqual(accelKeys('Super+5', false), ['Super', '5']);
});

test('a key press becomes an accelerator only with a modifier and a usable key', () => {
  assert.equal(accelOf(k('KeyD', { ctrlKey: true, altKey: true }), true), 'Control+Alt+D');
  assert.equal(accelOf(k('Digit5', { metaKey: true }), true), 'Command+5');
  assert.equal(accelOf(k('Digit5', { metaKey: true }), false), 'Super+5');
  assert.equal(accelOf(k('F13', { shiftKey: true }), true), 'Shift+F13');
  assert.equal(accelOf(k('KeyD'), true), null, 'no modifier');
  assert.equal(accelOf(k('AltLeft', { altKey: true }), true), null, 'only a modifier');
  assert.equal(accelOf(k('Slash', { ctrlKey: true }), true), null, 'a symbol key is not offered');
});
