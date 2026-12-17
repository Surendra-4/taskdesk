// Flat hybrid provider + account ordering (Settings › AI providers): every Claude account, every multi-account
// provider's accounts (Codex, Antigravity), and every single provider (Grok, OpenRouter, local models) live in one
// global priority list. Pure, tested in flatorder.test.ts.
import { byRoom } from './suborder.ts';

export const CLAUDE_PREFIX = 'claude:';
export const claudeFlatId = (accountId: string): string => `${CLAUDE_PREFIX}${accountId}`;
export const isClaudeFlatId = (id: string): boolean => id.startsWith(CLAUDE_PREFIX);
export const claudeAccountIdOf = (id: string): string | null => (isClaudeFlatId(id) ? id.slice(CLAUDE_PREFIX.length) : null);

export type FlatSortable = {
  /** Global flat id: `claude:<accountId>` for a Claude account, or the provider/account id (`codex-2`, `openrouter`). */
  id: string;
  /** Legacy base agent id (`claude`, `codex`, `antigravity`, or `id` itself). */
  baseId: string;
  /** Default sort rank when not in `savedOrder` (lower first: vendor rank + account order). */
  defaultRank: number;
  /** Ready to take chats (used for "Most room left" sorting). */
  ready: boolean;
  /** Room left in percent (0..100), or null when unknown. */
  room: number | null;
};

/**
 * Order all flat items according to `savedOrder` (`fallback.order`), supporting both:
 * - Explicit flat ids (`claude:<id>`, `codex-3`, `antigravity-2`, `openrouter`)
 * - Legacy agent-level ids (`claude`, `codex`, `antigravity`), expanded in place in their `defaultRank` order
 *   whenever no individual accounts of that agent appear explicitly in `savedOrder`.
 * In `room` mode, ready items are ordered by most room left (breaking ties by `Your order`), followed by not-ready items.
 */
export function orderFlatItems<T extends FlatSortable>(items: readonly T[], savedOrder: readonly string[], by: 'order' | 'room'): T[] {
  const byId = new Map(items.map((x) => [x.id, x]));
  const byDefault = [...items].sort((a, b) => a.defaultRank - b.defaultRank);
  // An agent whose individual accounts are explicitly named in `savedOrder` is placed per-account, not expanded as a block.
  const explicitBases = new Set(
    savedOrder
      .map((id) => byId.get(id))
      .filter((x): x is T => !!x && x.id !== x.baseId)
      .map((x) => x.baseId),
  );
  const ordered: T[] = [];
  const seen = new Set<string>();
  const push = (item: T | undefined) => {
    if (!item || seen.has(item.id)) return;
    seen.add(item.id);
    ordered.push(item);
  };
  for (const raw of savedOrder) {
    const direct = byId.get(raw);
    if (direct) {
      push(direct);
      if (direct.id === direct.baseId && !explicitBases.has(direct.baseId)) {
        for (const sib of byDefault) if (sib.baseId === direct.baseId) push(sib);
      }
      continue;
    }
    // Legacy base id (e.g. `claude`, or `codex` when `codex` was removed leaving `codex-2`..`codex-9`).
    if (!explicitBases.has(raw)) {
      for (const sib of byDefault) if (sib.baseId === raw) push(sib);
    }
  }
  for (const item of byDefault) push(item);
  if (by !== 'room') return ordered;
  const ready = ordered.filter((x) => x.ready);
  const rest = ordered.filter((x) => !x.ready);
  const roomMap = new Map(ready.map((x) => [x.id, x.room]));
  const rankedIds = byRoom(ready.map((x) => x.id), (id) => roomMap.get(id) ?? null);
  return [...rankedIds.map((id) => byId.get(id)!), ...rest];
}

/**
 * Extract the per-agent account orders implied by a flat global order, so `accountOrder` (Claude) and
 * `providerAccountOrder` (Codex, Antigravity) stay in sync with the flat list.
 */
export function extractAgentOrders(
  flatIds: readonly string[],
  multiAgentHeads: ReadonlyMap<string, string>,
): { claudeOrder: string[]; providerOrders: Map<string, string[]> } {
  const claudeOrder: string[] = [];
  const providerOrders = new Map<string, string[]>();
  for (const id of flatIds) {
    const cid = claudeAccountIdOf(id);
    if (cid) {
      claudeOrder.push(cid);
      continue;
    }
    const head = multiAgentHeads.get(id);
    if (head) {
      const list = providerOrders.get(head) ?? [];
      list.push(id);
      providerOrders.set(head, list);
    }
  }
  return { claudeOrder, providerOrders };
}
