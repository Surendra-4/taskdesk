import test from 'node:test';
import assert from 'node:assert/strict';
import { claudeFlatId, extractAgentOrders, orderFlatItems, type FlatSortable } from './flatorder.ts';

const item = (id: string, baseId: string, defaultRank: number, ready = true, room: number | null = 50): FlatSortable => ({
  id,
  baseId,
  defaultRank,
  ready,
  room,
});

test('orderFlatItems expands legacy agent ids in place when no individual accounts are listed', () => {
  const items = [
    item(claudeFlatId('c1'), 'claude', 0),
    item(claudeFlatId('c2'), 'claude', 1),
    item('codex-2', 'codex', 2),
    item('codex-3', 'codex', 3),
    item('antigravity', 'antigravity', 4),
    item('openrouter', 'openrouter', 5),
  ];
  const out = orderFlatItems(items, ['antigravity', 'codex', 'claude', 'openrouter'], 'order');
  assert.deepEqual(out.map((x) => x.id), ['antigravity', 'codex-2', 'codex-3', 'claude:c1', 'claude:c2', 'openrouter']);
});

test('orderFlatItems preserves flat interleaved order across Claude, Codex, Antigravity, and OpenRouter', () => {
  const items = [
    item(claudeFlatId('c1'), 'claude', 0),
    item(claudeFlatId('c2'), 'claude', 1),
    item('codex-2', 'codex', 2),
    item('codex-3', 'codex', 3),
    item('openrouter', 'openrouter', 4),
  ];
  const saved = ['claude:c1', 'codex-3', 'claude:c2', 'openrouter', 'codex-2'];
  const out = orderFlatItems(items, saved, 'order');
  assert.deepEqual(out.map((x) => x.id), saved);
});

test('orderFlatItems sorts ready items by most room left in room mode, keeping not-ready items after', () => {
  const items = [
    item('claude:c1', 'claude', 0, true, 20),
    item('codex-2', 'codex', 1, true, 90),
    item('codex-3', 'codex', 2, false, null),
    item('openrouter', 'openrouter', 3, true, 60),
  ];
  const out = orderFlatItems(items, ['claude:c1', 'codex-2', 'codex-3', 'openrouter'], 'room');
  assert.deepEqual(out.map((x) => x.id), ['codex-2', 'openrouter', 'claude:c1', 'codex-3']);
});

test('extractAgentOrders derives Claude accountOrder and per-agent providerAccountOrder from flat ids', () => {
  const heads = new Map([
    ['codex-2', 'codex-2'],
    ['codex-3', 'codex-2'],
    ['antigravity', 'antigravity'],
    ['antigravity-2', 'antigravity'],
  ]);
  const { claudeOrder, providerOrders } = extractAgentOrders(
    ['claude:c2', 'codex-3', 'antigravity-2', 'claude:c1', 'codex-2', 'openrouter', 'antigravity'],
    heads,
  );
  assert.deepEqual(claudeOrder, ['c2', 'c1']);
  assert.deepEqual(providerOrders.get('codex-2'), ['codex-3', 'codex-2']);
  assert.deepEqual(providerOrders.get('antigravity'), ['antigravity-2', 'antigravity']);
});
