import { test } from 'node:test';
import assert from 'node:assert/strict';
import { byVendor, fullest, minutesText, vendorOrder, providerGroups, providerLimit, providerWins, vendorOf } from './vendors.ts';

test('providers group by vendor: Google, OpenAI, open source; empty sections are left out', () => {
  assert.equal(vendorOf('antigravity'), 'google');
  assert.equal(vendorOf('codex'), 'openai');
  for (const k of ['openrouter', 'ollama', 'lmstudio', 'anthropic'] as const) assert.equal(vendorOf(k), 'open');
  const s = byVendor([{ kind: 'openrouter' }, { kind: 'antigravity' }, { kind: 'ollama' }] as const);
  assert.deepEqual(
    s.map((x) => [x.vendor.label, x.providers.map((p) => p.kind)]),
    [
      ['Google', ['antigravity']],
      ['Open source', ['openrouter', 'ollama']],
    ],
  );
  assert.deepEqual(byVendor([]), []);
});

test('provider usage: group names only with several groups, the fullest window limits', () => {
  const one = providerWins([
    { group: 'Gemini', window: '5h', pct: 12, resetsAt: 1 },
    { group: 'Gemini', window: 'week', pct: 30, resetsAt: 2 },
  ]);
  assert.deepEqual(one.map((w) => w.name), ['5 h', 'week']);
  assert.deepEqual(one.map((w) => w.long), [false, true]);
  assert.equal(fullest(one)?.name, 'week');
  const two = providerWins([
    { group: 'Gemini', window: '5h', pct: 1, resetsAt: 1 },
    { group: 'Claude and GPT', window: 'week', pct: 0, resetsAt: null },
  ]);
  assert.deepEqual(two.map((w) => w.name), ['Gemini 5 h', 'Claude and GPT week']);
  assert.equal(fullest(two)?.name, 'Gemini 5 h');
  assert.deepEqual(providerWins(undefined), []);
  assert.equal(fullest([]), null);
});

test('providerGroups and providerLimit: per-group limits, provider-wide limits and runtime LimitBook', () => {
  const now = 1_000_000;
  // Antigravity: one group at 100%, the other still has room -> sub-group is limited, provider as a whole stays ready.
  const agy = {
    usage: [
      { group: 'Gemini', window: '5h' as const, pct: 34, resetsAt: now + 7_200_000 },
      { group: 'Gemini', window: 'week' as const, pct: 33, resetsAt: now + 400_000_000 },
      { group: 'Claude and GPT', window: '5h' as const, pct: 100, resetsAt: now + 3_600_000 },
      { group: 'Claude and GPT', window: 'week' as const, pct: 50, resetsAt: now + 500_000_000 },
    ],
  };
  const groups = providerGroups(agy.usage, now);
  assert.deepEqual(
    groups.map((g) => [g.group, g.limited, g.limitedUntil]),
    [
      ['Gemini', false, null],
      ['Claude and GPT', true, now + 3_600_000],
    ],
  );
  assert.equal(providerLimit(agy, now), null);

  // Every group at 100% -> whole provider is limited until the earliest group returns (and a group with both 5h and week full waits for week).
  const bothFull = {
    usage: [
      { group: 'Gemini', window: '5h' as const, pct: 100, resetsAt: now + 3_600_000 },
      { group: 'Gemini', window: 'week' as const, pct: 100, resetsAt: now + 90_000_000 },
      { group: 'Claude and GPT', window: '5h' as const, pct: 100, resetsAt: now + 7_200_000 },
    ],
  };
  const bothGroups = providerGroups(bothFull.usage, now);
  assert.equal(bothGroups[0].limitedUntil, now + 90_000_000);
  assert.deepEqual(providerLimit(bothFull, now), { resetsAt: now + 7_200_000 });

  // Single-group provider (e.g. Codex) at 100% -> provider itself is limited until its reset.
  const codex = {
    usage: [
      { group: 'Codex', window: '5h' as const, pct: 100, resetsAt: now + 5_400_000 },
      { group: 'Codex', window: 'week' as const, pct: 40, resetsAt: now + 300_000_000 },
    ],
  };
  assert.deepEqual(providerLimit(codex, now), { resetsAt: now + 5_400_000 });

  // Runtime LimitBook (no usage windows, e.g. OpenRouter / Codex / custom endpoint) -> limited until limitedUntil.
  assert.deepEqual(providerLimit({ limitedUntil: now + 1_800_000 }, now), { resetsAt: now + 1_800_000 });
  // Expired limit or expired 100% window is no longer limited.
  assert.equal(providerLimit({ limitedUntil: now - 1 }, now), null);
  assert.equal(providerLimit({ usage: [{ group: 'Codex', window: '5h', pct: 100, resetsAt: now - 1 }] }, now), null);
});

test('Claude first, ready or not; then ready sections, then the rest, each by name', () => {
  const order = (xs: { id: 'claude' | 'google' | 'openai' | 'open'; label: string; ready: boolean }[]) => vendorOrder(xs).map((x) => x.id);
  assert.deepEqual(
    order([
      { id: 'claude', label: 'Claude', ready: false },
      { id: 'openai', label: 'OpenAI', ready: true },
      { id: 'google', label: 'Google', ready: false },
    ]),
    ['claude', 'openai', 'google'],
  );
  assert.deepEqual(
    order([
      { id: 'open', label: 'Open source', ready: true },
      { id: 'claude', label: 'Claude', ready: true },
      { id: 'google', label: 'Google', ready: true },
    ]),
    ['claude', 'google', 'open'],
  );
  // The same on every platform: no spaces, lower case, so OpenAI comes before Open source.
  assert.deepEqual(order([{ id: 'open', label: 'Open source', ready: false }, { id: 'openai', label: 'OpenAI', ready: false }]), ['openai', 'open']);
});

test('minutesText: the time until a reset, short enough for a bar', () => {
  assert.deepEqual([130, 120, 45, 0].map(minutesText), ['2h 10m', '2h', '45m', '0m']);
});
