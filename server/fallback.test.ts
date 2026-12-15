import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LimitBook, byRoom, exhaustedUntil, fallbackOf, firstLive, isSubscription, orderSubscriptions, pickFallback, quotaText, rankFallbacks, resetsIn, roomOf, sameKindFirst, signedOutError, tierModels } from './fallback.ts';

const c = (id: string, ready = true) => ({ id, ready });
const none = () => false;

test('pickFallback: the given order, never the limited provider itself', () => {
  const all = [c('agy'), c('claude'), c('codex')];
  assert.equal(pickFallback('claude', all, none), 'agy');
  assert.equal(pickFallback('agy', all, none), 'claude');
  assert.equal(pickFallback('agy', [c('claude', false), c('codex')], none), 'codex');
  assert.equal(pickFallback('codex', all, (id) => id === 'agy'), 'claude');
  assert.equal(pickFallback('agy', [c('agy'), c('claude', false)], none), null);
});

test('resetsIn reads Antigravity, Codex and general API reset durations', () => {
  assert.equal(resetsIn('Third-party quota reached. Resets in 4h55m16s.'), (4 * 3600 + 55 * 60 + 16) * 1000);
  assert.equal(resetsIn('resets in 30m'), 30 * 60_000);
  assert.equal(resetsIn('Rate limit reached. Please try again in 2 hours 15 minutes.'), (2 * 3600 + 15 * 60) * 1000);
  assert.equal(resetsIn('Too many requests, retry in 45s'), 45_000);
  assert.equal(resetsIn('Available again in 1 day 3 hrs'), (24 + 3) * 3600_000);
  assert.equal(resetsIn('quota reached'), null);
});

test('resetsIn reads milliseconds and decimal seconds, as OpenAI-compatible APIs word a short rate limit', () => {
  // "820ms" is not 820 minutes: the task would wait for 13.7 hours instead of a second.
  assert.equal(resetsIn('Rate limit reached for gpt-4o-mini on requests per min (RPM): Limit 3, Used 3, Requested 1. Please try again in 820ms.'), 820);
  assert.equal(resetsIn('Please try again in 1.5s.'), 1500);
  assert.equal(resetsIn('Please try again in 6m0s.'), 6 * 60_000);
});

test('resetsIn distinguishes spelled-out milliseconds from minutes', () => {
  assert.equal(resetsIn('Please try again in 820 milliseconds.'), 820);
  assert.equal(resetsIn('Retry in 1 millisecond'), 1);
  assert.equal(resetsIn('Resets in 1 minute 2 seconds 50 milliseconds'), 62_050);
  assert.equal(resetsIn('Retry in 1 month'), null);
});

test('quotaText: the short quota note counts, the agent work does not', () => {
  assert.equal(quotaText('⚠ Third-party quota reached. Please switch to Gemini models or upgrade your subscription to increase your limits. Resets in 4h55m16s.'), true);
  assert.equal(quotaText('Now the App edits.'), false);
  assert.equal(quotaText(''), false);
  assert.equal(quotaText(`${'x'.repeat(600)} quota reached`), false);
});

test('LimitBook: per person and provider, until the time, and clearable', () => {
  const b = new LimitBook();
  b.mark('ann', 'agy', 1000);
  assert.equal(b.limited('ann', 'agy', 999), true);
  assert.equal(b.until('ann', 'agy', 999), 1000);
  assert.equal(b.limited('ann', 'agy', 1000), false);
  assert.equal(b.until('ann', 'agy', 1000), null);
  assert.equal(b.limited('bob', 'agy', 0), false);
  assert.equal(b.until('bob', 'agy', 0), null);
  b.clear('ann', 'agy');
  assert.equal(b.until('ann', 'agy', 0), null);
});

test('isSubscription: Claude, Antigravity and Codex on a plan; never pay per use or local models', () => {
  assert.equal(isSubscription({ kind: 'claude' }, false), true);
  assert.equal(isSubscription({ kind: 'antigravity' }, false), true);
  assert.equal(isSubscription({ kind: 'codex' }, false), true);
  assert.equal(isSubscription({ kind: 'codex' }, true), false);
  assert.equal(isSubscription({ kind: 'codex', baseUrl: 'https://example.com' }, false), false);
  assert.equal(isSubscription({ kind: 'openrouter' }, true), false);
  assert.equal(isSubscription({ kind: 'anthropic' }, false), false);
  assert.equal(isSubscription({ kind: 'ollama' }, false), false);
  // An ACP agent whose sign-in is a plan (Grok Build), only without an API key; other ACP agents never.
  assert.equal(isSubscription({ kind: 'acp', agent: 'grok-build' }, false), true);
  assert.equal(isSubscription({ kind: 'acp', agent: 'grok-build' }, true), false);
  assert.equal(isSubscription({ kind: 'acp', agent: 'kiro' }, false), false);
  assert.equal(isSubscription({ kind: 'lmstudio' }, false), false);
});

test('orderSubscriptions: saved order, then the default provider, then by name (no vendor ranking)', () => {
  const subs = [{ id: 'claude', name: 'Claude' }, { id: 'codex', name: 'OpenAI Codex' }, { id: 'agy', name: 'Google Antigravity' }];
  assert.deepEqual(orderSubscriptions(subs, []).map((s) => s.id), ['claude', 'agy', 'codex']);
  assert.deepEqual(orderSubscriptions(subs, [], 'codex').map((s) => s.id), ['codex', 'claude', 'agy']);
  assert.deepEqual(orderSubscriptions(subs, ['agy', 'codex']).map((s) => s.id), ['agy', 'codex', 'claude']);
  assert.deepEqual(orderSubscriptions(subs, ['gone', 'codex'], 'agy').map((s) => s.id), ['codex', 'agy', 'claude']);
});

test('roomOf and byRoom: most room left first, unknown last, passed windows ignored', () => {
  assert.equal(roomOf([{ pct: 30, resetsAt: null }, { pct: 80, resetsAt: 2000 }], 1000), 20);
  assert.equal(roomOf([{ pct: 80, resetsAt: 500 }], 1000), 100);
  assert.equal(roomOf([], 1000), null);
  assert.equal(roomOf(null), null);
  assert.equal(roomOf([{ pct: 120 }]), 0);
  const room: Record<string, number | null> = { a: 10, b: null, c: 70, d: 70 };
  assert.deepEqual(byRoom(['a', 'b', 'c', 'd'], (id) => room[id]), ['c', 'd', 'a', 'b']);
});

test('fallbackOf: order by default, cleans the saved list', () => {
  assert.deepEqual(fallbackOf(undefined), { by: 'order', order: [] });
  assert.deepEqual(fallbackOf({ by: 'room', order: ['a', 'a', 3, ' b '] }), { by: 'room', order: ['a', 'b'] });
  assert.deepEqual(fallbackOf({ by: 'x' }), { by: 'order', order: [] });
});

test('tierModels: strong and fast of each subscription from its own list', () => {
  assert.deepEqual(tierModels('claude', []), { strong: 'opus', fast: 'sonnet' });
  const codex = [
    { id: 'gpt-6.2-sol', description: 'Fast, go-to model for coding and everyday work.', isDefault: true },
    { id: 'gpt-6.2-astra', description: 'Our most capable model for complex coding and professional work.' },
    { id: 'gpt-6-astra', description: 'Previous generation model for complex coding and professional work.' },
    { id: 'gpt-6-luna', description: 'Fast and affordable model for easier tasks.' },
  ];
  assert.deepEqual(tierModels('codex', codex), { strong: 'gpt-6.2-astra', fast: 'gpt-6.2-sol' });
  const codexDefaultStrong = [
    { id: 'gpt-6.3-astra', description: 'Our most capable and intuitive model.', isDefault: true },
    { id: 'gpt-6.2-sol', description: 'Fast, go-to model for coding and everyday work.' },
    { id: 'gpt-6-luna', description: 'Fast and affordable model for easier tasks.' },
  ];
  assert.deepEqual(tierModels('codex', codexDefaultStrong), { strong: 'gpt-6.3-astra', fast: 'gpt-6.2-sol' });
  const gemini = [{ id: 'gemini-4-flash', label: 'Gemini 4 Flash' }, { id: 'gemini-4-pro', label: 'Gemini 4 Pro' }];
  assert.deepEqual(tierModels('antigravity', gemini), { strong: 'gemini-4-pro', fast: 'gemini-4-flash' });
  const gemini4 = [
    { id: 'gemini-pro-orchestrator-neon', label: 'Orchestrator (Neon)' },
    { id: 'gemini-4-neon', label: 'Gemini 4 Neon', isDefault: true },
    { id: 'gemini-4-carbon', label: 'Gemini 4 Carbon' },
    { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen' },
  ];
  assert.deepEqual(tierModels('antigravity', gemini4), { strong: 'gemini-4-neon', fast: 'gemini-4-carbon' });
  assert.deepEqual(tierModels('antigravity', [gemini4[1], gemini4[3]]), { strong: 'gemini-4-neon', fast: 'gemini-4-hydrogen' });
  assert.deepEqual(tierModels('codex', []), { strong: '', fast: '' });
  assert.deepEqual(tierModels('codex', [{ id: 'only', isDefault: true }]), { strong: 'only', fast: 'only' });
});

test('firstLive: skips a provider whose live check fails, throws or hangs', async () => {
  const seen: string[] = [];
  const pick = await firstLive(
    ['codex', 'agy', 'hang', 'ol'],
    (id) => {
      seen.push(id);
      if (id === 'codex') return false; // signed out
      if (id === 'agy') throw new Error('no agy');
      if (id === 'hang') return new Promise<boolean>(() => {});
      return true;
    },
    50,
  );
  assert.equal(pick, 'ol');
  assert.deepEqual(seen, ['codex', 'agy', 'hang', 'ol']);
  assert.equal(await firstLive(['a'], () => false, 50), null);
});

test('signedOutError: an expired Antigravity or Codex sign-in, not other errors', () => {
  assert.equal(signedOutError('Antigravity is not signed in for Tim: Tim signs in once (⇧A → Antigravity → Sign in), then send the message again.'), true);
  assert.equal(signedOutError('Codex is not signed in for Tim. Sign in with ChatGPT once (⇧A → Codex → S, or Settings › AI providers), or add an OpenAI API key; then send the message again.'), true);
  assert.equal(signedOutError('Claude Code process exited with code 1'), false);
  assert.equal(signedOutError(null), false);
});

test('sameKindFirst: a limited Codex or Antigravity account moves to the next account of its kind first, order kept', () => {
  const subs = [
    { id: 'claude', kind: 'claude' },
    { id: 'antigravity', kind: 'antigravity' },
    { id: 'codex-2', kind: 'codex' },
    { id: 'codex-3', kind: 'codex' },
  ];
  assert.deepEqual(sameKindFirst(subs, 'codex').map((s) => s.id), ['codex-2', 'codex-3', 'claude', 'antigravity']);
  assert.deepEqual(sameKindFirst(subs, 'antigravity').map((s) => s.id), ['antigravity', 'claude', 'codex-2', 'codex-3']);
  assert.deepEqual(sameKindFirst(subs, undefined), subs);
});

test('exhaustedUntil: returns capped reset time only when a live window is at 100 %', () => {
  const now = 1_000_000;
  assert.equal(exhaustedUntil(null, now), null);
  assert.equal(exhaustedUntil([], now), null);
  assert.equal(exhaustedUntil([{ pct: 60, resetsAt: now + 60_000 }], now), null);
  assert.equal(exhaustedUntil([{ pct: 100, resetsAt: now - 1000 }], now), null);
  assert.equal(exhaustedUntil([{ pct: 100, resetsAt: now + 30_000 }], now, 180_000), now + 30_000);
  assert.equal(exhaustedUntil([{ pct: 100, resetsAt: now + 3_600_000 }], now, 180_000), now + 180_000);
  assert.equal(exhaustedUntil([{ pct: 100, resetsAt: null }], now, 180_000), now + 60_000);
  assert.equal(exhaustedUntil([{ pct: 100, resetsAt: now + 90_000 }, { pct: 100, resetsAt: now + 20_000 }], now, 180_000), now + 20_000);
});
