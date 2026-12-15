import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tabTarget } from './focustrap.ts';

test('Tab wraps at the ends of a dialog and starts inside it', () => {
  assert.equal(tabTarget(2, 3, false), 0);
  assert.equal(tabTarget(0, 3, true), 2);
  assert.equal(tabTarget(1, 3, false), null);
  assert.equal(tabTarget(1, 3, true), null);
  assert.equal(tabTarget(-1, 3, false), 0);
  assert.equal(tabTarget(-1, 3, true), 2);
  assert.equal(tabTarget(-1, 0, false), -1);
});
