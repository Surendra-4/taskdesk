import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planWipe } from './sensitive.ts';

test('planWipe includes both https and http origins for matched sensitive hosts', () => {
  const plan = planWipe({
    cookies: [],
    tabs: [],
    hosts: ['dash.cloudflare.com'],
    sites: ['cloudflare.com'],
    reason: 'start',
    now: 0,
    noTabSince: new Map(),
  });
  assert.equal(plan.wipe.length, 1);
  assert.ok(plan.wipe[0].origins.includes('https://dash.cloudflare.com'));
  assert.ok(plan.wipe[0].origins.includes('http://dash.cloudflare.com'));
});
