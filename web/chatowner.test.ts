// Two chats on screen (the main chat and a side chat in the side panel): the app's chat keys reach one of them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ownsInput, sideHasInput } from './chatowner.ts';

test('the side chat has the input only while it is on screen and the last click or focus was in it', () => {
  assert.equal(sideHasInput({ mounted: true, lastInside: true }), true);
  assert.equal(sideHasInput({ mounted: true, lastInside: false }), false);
  assert.equal(sideHasInput({ mounted: false, lastInside: true }), false);
});

test('exactly one of the two chats owns the input', () => {
  for (const side of [true, false]) assert.notEqual(ownsInput(true, side), ownsInput(false, side));
  assert.equal(ownsInput(false, false), true);
  assert.equal(ownsInput(true, true), true);
});
