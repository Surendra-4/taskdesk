import { test } from 'node:test';
import assert from 'node:assert/strict';
import { perEvent, perList } from './evcache.ts';

test('perEvent runs once per object', () => {
  let n = 0;
  const f = perEvent((e: { t: string }) => (n++, e.t.toUpperCase()));
  const a = { t: 'a' };
  assert.equal(f(a), 'A');
  assert.equal(f(a), 'A');
  assert.equal(n, 1);
  assert.equal(f({ t: 'a' }), 'A');
  assert.equal(n, 2);
});

test('perEvent keeps undefined results', () => {
  let n = 0;
  const f = perEvent((_: object) => (n++, undefined));
  const a = {};
  f(a);
  f(a);
  assert.equal(n, 1);
});

test('perList runs once per list and key', () => {
  let n = 0;
  const f = perList((l: number[], live: boolean) => (n++, live ? l.length : 0), (live) => String(live));
  const l = [1, 2, 3];
  assert.equal(f(l, true), 3);
  assert.equal(f(l, true), 3);
  assert.equal(n, 1);
  assert.equal(f(l, false), 0);
  assert.equal(n, 2);
  assert.equal(f([...l], true), 3);
  assert.equal(n, 3);
});
