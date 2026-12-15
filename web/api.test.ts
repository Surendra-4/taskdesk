import { test } from 'node:test';
import assert from 'node:assert/strict';
import { api } from './api.ts';

test('api coalesces concurrent identical GET requests and keeps sequential GETs fresh', async () => {
  const realFetch = globalThis.fetch;
  let calls = 0;
  let release!: () => void;
  let gate = new Promise<void>((r) => {
    release = r;
  });

  globalThis.fetch = (async () => {
    const n = ++calls;
    await gate;
    return new Response(JSON.stringify({ name: `run-${n}` }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;

  try {
    const p1 = api.settings();
    const p2 = api.settings();
    const p3 = api.settings();
    release();
    const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
    assert.equal(calls, 1, 'three concurrent GET /api/settings share one HTTP request');
    assert.equal(r1.name, 'run-1');
    assert.equal(r2.name, 'run-1');
    assert.equal(r3.name, 'run-1');

    // A sequential GET after the first settles must issue a fresh request.
    gate = Promise.resolve();
    const r4 = await api.settings();
    assert.equal(calls, 2, 'subsequent GET fetches fresh data');
    assert.equal(r4.name, 'run-2');
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('a failed GET is only its callers\' error: no unhandled rejection from the sharing', async () => {
  const realFetch = globalThis.fetch;
  const unhandled: unknown[] = [];
  const onUnhandled = (r: unknown) => unhandled.push(r);
  process.on('unhandledRejection', onUnhandled);
  globalThis.fetch = (async () => new Response(JSON.stringify({ error: 'Not found' }), { status: 404 })) as typeof fetch;
  try {
    await assert.rejects(api.settings(), /Not found/);
    // allow: checks that nothing else rejects; an unhandled rejection is reported on the next turns of the event loop
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(unhandled, [], 'the caller handled it; nothing else may reject');
  } finally {
    globalThis.fetch = realFetch;
    process.off('unhandledRejection', onUnhandled);
  }
});

test('a GET after a write does not get the answer of a GET started before it', async () => {
  const realFetch = globalThis.fetch;
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let saved = 'old';
  let gets = 0;
  globalThis.fetch = (async (_url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      saved = 'new';
      return new Response('{}', { status: 200 });
    }
    gets++;
    const seen = saved;
    if (gets === 1) await gate; // the read before the write is slow
    return new Response(JSON.stringify({ name: seen }), { status: 200 });
  }) as typeof fetch;
  try {
    const before = api.settings();
    await api.saveSettings({ name: 'new' } as never);
    const after = api.settings();
    release();
    assert.equal((await before).name, 'old');
    assert.equal((await after).name, 'new', 'the reload after the save asks again');
    assert.equal(gets, 2);
  } finally {
    globalThis.fetch = realFetch;
  }
});
