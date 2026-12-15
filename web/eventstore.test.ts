import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chatOf, hasChat, liveEvent, loadedChats, resetChats, setChat, updateChat, withLiveEvent } from './eventstore.ts';
import type { ChatEvent } from './api.ts';

const ev = (id: string, text = id): ChatEvent => ({ id, at: 1, kind: 'assistant', text });

test('a live event: new at the end, changed in place, hidden out', () => {
  const a = ev('a');
  const b = ev('b');
  const list = [a, b];
  assert.deepEqual(withLiveEvent(list, ev('c')).map((e) => e.id), ['a', 'b', 'c']);
  const b2 = ev('b', 'changed');
  const changed = withLiveEvent(list, b2);
  assert.equal(changed[1], b2);
  assert.equal(changed[0], a, 'the others stay the same objects');
  assert.deepEqual(withLiveEvent(list, { ...a, hidden: 'rewound' }).map((e) => e.id), ['b']);
  assert.equal(withLiveEvent(list, { ...ev('x'), hidden: 'cancelled' }), list, 'hiding one it does not have changes nothing');
});

test('a live event only reaches a loaded chat', () => {
  resetChats();
  liveEvent('t1', ev('a'));
  assert.equal(hasChat('t1'), false);
  setChat('t1', []);
  liveEvent('t1', ev('a'));
  assert.deepEqual(chatOf('t1')?.map((e) => e.id), ['a']);
  assert.deepEqual(loadedChats(), ['t1']);
});

test('the same list changes nothing', () => {
  resetChats();
  const list = [ev('a')];
  setChat('t2', list);
  updateChat('t2', (l) => l);
  assert.equal(chatOf('t2'), list);
  updateChat('t2', () => undefined);
  assert.equal(hasChat('t2'), false);
});
