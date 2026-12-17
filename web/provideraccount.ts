// One provider per agent (server/providers.ts baseIdOf, accounts.ts foldAccounts): a Codex or Antigravity provider with
// more than one sign-in carries them as `accounts` (itself first, in the person's order) and `accountIds`. A task's
// `provider` may still name one account (`codex-3`): it runs on that account, and every list shows it as its agent.
// Pure, tested in provideraccount.test.ts.

type WithAccounts = { id: string; accountIds?: string[] };

/** The provider a provider or account id belongs to: the one with that id, else the one whose accounts include it. */
export function providerOf<P extends WithAccounts>(id: string | undefined | null, providers: readonly P[]): P | undefined {
  const want = id || 'claude';
  return providers.find((p) => p.id === want) ?? providers.find((p) => p.accountIds?.includes(want));
}

/** The agent's id for a provider or account id (`codex-3` → `codex`); an unknown id stays as it is. */
export const agentIdOf = (id: string | undefined | null, providers: readonly WithAccounts[]): string => providerOf(id, providers)?.id ?? (id || 'claude');

/** The account a task runs on when it names one of the agent's accounts (not the agent's first one), else null. */
export function accountOf<P extends WithAccounts & { accounts?: { id: string }[] }>(id: string | undefined | null, providers: readonly P[]): NonNullable<P['accounts']>[number] | null {
  const p = providerOf(id, providers);
  if (!p?.accounts || !id || id === p.id) return null;
  return p.accounts.find((a) => a.id === id) ?? null;
}

/** How an account reads in a list: subscription accounts (Claude, Codex, Antigravity) use only their email address
 *  (falling back to the product label when not signed in yet), never custom/numbered names. */
export const accountLabel = (a: { email?: string; name: string; kind?: string }) => {
  if (a.kind === 'codex') return a.email || 'ChatGPT';
  if (a.kind === 'antigravity') return a.email || 'Google Antigravity';
  if (a.kind === 'claude') return a.email || 'Claude';
  return a.email || a.name;
};

/** The account order to save after moving `id` by `delta` (−1 up, +1 down) among the accounts shown in order. */
export function movedOrder(ids: readonly string[], id: string, delta: number): string[] {
  const i = ids.indexOf(id);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= ids.length) return [...ids];
  const next = [...ids];
  [next[i], next[j]] = [next[j]!, next[i]!];
  return next;
}

/** The order to save to put `first` (an account id or, on a shared server, a grant id) before the rest: the saved
 *  order without it, limited to the ids the server still accepts (`known`), then every known account not named yet. */
export function firstInOrder(saved: readonly string[], accounts: readonly string[], first: string, known: readonly string[] = accounts): string[] {
  const ok = new Set([...known, ...accounts]);
  const rest = [...saved, ...accounts].filter((id) => id !== first && ok.has(id));
  return [first, ...new Set(rest)];
}

/** The live status of each provider of a list (`?fast=1` stubs): one call per provider, but an agent with several
 *  accounts (`accountIds`) is read from the whole list (`all`, GET /api/providers, called once per loader), since only
 *  that folds its accounts in. A miss there falls back to its own status. */
export function statusLoader<S extends { id: string }>(one: (id: string) => Promise<S>, all: () => Promise<S[]>) {
  let full: Promise<S[]> | null = null;
  return (stubs: readonly { id: string; accountIds?: string[] }[]): Promise<S[]> =>
    Promise.all(stubs.map((s) => ((s.accountIds?.length ?? 0) > 1 ? (full ??= all()).then((l) => l.find((x) => x.id === s.id) ?? one(s.id)) : one(s.id))));
}

type CapWindows = { window: string; pct: number; resetsAt: number | null }[] | undefined;
type Cap = { fiveHour?: number | null; sevenDay?: number | null } | undefined;

/** Whether a Codex or Antigravity account is at its usage cap, like a Claude account (the server's fallback.ts
 *  overWindowCap): a 5-hour or weekly window at or over its cap whose reset has not passed. `until`: when it frees up
 *  (the latest such reset), null when unknown. Null while it has room under its cap or has no cap. */
export function capHit(a: { usage?: CapWindows; cap?: Cap }, now = Date.now()): { until: number | null } | null {
  const cap = a.cap;
  if (!cap || !a.usage?.length) return null;
  let hit: { until: number | null } | null = null;
  for (const [key, name] of [['fiveHour', '5h'], ['sevenDay', 'week']] as const) {
    const c = cap[key];
    if (!c) continue;
    for (const w of a.usage) {
      if (w.window !== name || w.pct < c || (typeof w.resetsAt === 'number' && w.resetsAt <= now)) continue;
      if (!hit || (w.resetsAt ?? Infinity) > (hit.until ?? Infinity)) hit = { until: w.resetsAt ?? null };
    }
  }
  return hit;
}
