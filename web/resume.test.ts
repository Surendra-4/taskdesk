import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canResume, canStop } from './optimistic.ts';

test('Resume shows when the agent stopped or hit an error it could not get past, not while it works or waits on a card', () => {
  assert.ok(canResume({ busy: false, status: 'input', pending: 'error' }));
  assert.ok(canResume({ busy: false, status: 'input', pending: 'stopped' }));
  assert.ok(!canResume({ busy: true, status: 'input', pending: 'error' }));
  assert.ok(!canResume({ busy: false, status: 'working', pending: null }));
  assert.ok(!canResume({ busy: false, status: 'input', pending: 'ask' }));
  assert.ok(!canResume({ busy: false, status: 'input', pending: 'done' }));
  assert.ok(!canResume({ busy: false, status: 'archived', pending: 'error' }));
});

test('Stop works while a turn runs and while a chat waits for room (working, not busy)', () => {
  assert.ok(canStop({ busy: true, status: 'working' }));
  assert.ok(canStop({ busy: false, status: 'working' }));
  assert.ok(!canStop({ busy: false, status: 'input' }));
  assert.ok(!canStop({ busy: false, status: 'archived' }));
});
