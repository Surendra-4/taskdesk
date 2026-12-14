import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FIRST_PAINT, MARK_REACH, MORE, NEAR_TOP, WINDOW, countFor, moreCount, openCount, rowOf, wantsMore } from './chatwindow.ts';

test('a chat opens with its end first, then the window', () => {
  assert.ok(FIRST_PAINT < WINDOW);
  assert.equal(openCount(50, -1), 50);
  assert.equal(openCount(2657, -1), WINDOW);
});

test('the "new" line widens the window only when it is close enough', () => {
  assert.equal(openCount(2657, 2657 - 500), 501);
  assert.equal(openCount(5000, 5000 - MARK_REACH - 10), WINDOW);
  assert.equal(openCount(2657, 2600), WINDOW);
});

test('scrolling near the top adds the next rows, never more than there are', () => {
  assert.equal(moreCount(WINDOW, 2657), WINDOW + MORE);
  assert.equal(moreCount(2600, 2657), 2657);
  assert.equal(wantsMore(NEAR_TOP - 1, 300, 2657), true);
  assert.equal(wantsMore(NEAR_TOP + 1, 300, 2657), false);
  assert.equal(wantsMore(0, 2657, 2657), false);
});

test('a jump to an older row draws down to it and a few above', () => {
  assert.equal(countFor(100, 1000, 300), 920);
  assert.equal(countFor(900, 1000, 300), 300);
  assert.equal(countFor(5, 10, 3), 10);
  assert.equal(countFor(-1, 1000, 300), 300);
});

test('rowOf finds a message and a tool call inside a run of tool calls', () => {
  const items = [
    { type: 'event' as const, ev: { id: 'a' } },
    { type: 'tools' as const, id: 't1', tools: [{ id: 't1' }, { id: 't2' }] },
    { type: 'event' as const, ev: { id: 'b' } },
  ];
  assert.equal(rowOf(items, 'a'), 0);
  assert.equal(rowOf(items, 't2'), 1);
  assert.equal(rowOf(items, 'b'), 2);
  assert.equal(rowOf(items, 'x'), -1);
});
