import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Inbox, runFromSnap, snapshotRun } from './runner.ts';

function snapshot(shellCalls?: Set<string>) {
  return snapshotRun('task', {
    abort: new AbortController(),
    inbox: new Inbox('task'),
    mode: 'continue',
    idle: false,
    lastUuid: null,
    live: new Set(),
    tools: new Set(),
    outcome: { ask: null, done: null, lastText: '', error: null, aborted: false, limit: null, shellCalls },
  });
}

test('a relay restart keeps shell calls made before the restart and accepts new ones (#4415)', () => {
  const saved = snapshot(new Set(['before']));
  const { outcome } = runFromSnap('task', JSON.parse(JSON.stringify(saved)));
  assert.ok(outcome.shellCalls instanceof Set);
  assert.ok(outcome.shellCalls.has('before'));
  outcome.shellCalls.add('after');
  assert.deepEqual([...outcome.shellCalls], ['before', 'after']);
});

test('old snapshots with a Set written as {} and turns without shell calls can still run Bash', () => {
  for (const shellCalls of [{}, undefined]) {
    const saved = snapshot();
    const { outcome } = runFromSnap('task', JSON.parse(JSON.stringify({ ...saved, outcome: { ...saved.outcome, shellCalls } })));
    assert.ok(!outcome.shellCalls?.has('unknown'));
    (outcome.shellCalls ??= new Set()).add('next');
    assert.ok(outcome.shellCalls.has('next'));
  }
});
