// Live accesses: what the person approved that still runs, in one list with End now (docs/logins.md "End now").
// Approving stays on the devices that can open the secrets or sign (the phone, the computer's Touch ID or Windows
// Hello, the signed desktop app). Ending only takes rights away, so the person's own app (web, desktop app) may do it
// too, besides the phone listener's /end calls (mobile.ts vaultRoute):
// - account: a protected or sealed connector's access (vault.ts `end`): the token is dropped here, calls stop at once.
// - login: approved website logins, a card fill, a key that asks you (sitelogins.ts `endLogin`): their
//   secrets leave the service's memory.
// - computer: a Computer guard grant (macguard.ts `endMacGrant`): the server stops attaching it to jobs, and the
//   computer drops it too (`guard-end`, unsigned: it can only remove; a computer that is away drops it at its hello).
// The route (routes/approvals.ts) lets only the person end one, never an agent.
import { accountLabel, allAccountsOf, end as endAccountGrant, grantsOf } from './vault.ts';
import { endLogin, loginGrantsOf } from './sitelogins.ts';
import { endMacGrant, macGrantsOf } from './macguard.ts';

export type LiveKind = 'account' | 'login' | 'computer';
export const LIVE_KINDS: LiveKind[] = ['account', 'login', 'computer'];

export type LiveAccess = {
  kind: LiveKind;
  id: string;
  /** '' for a computer grant that covers every task. */
  taskId: string;
  taskTitle: string;
  /** What it opens: logins, a card fill, a key that asks you, a 1Password change (login); read or read and write
   *  (account); the computer (computer). The app words it. */
  what: 'logins' | 'card' | 'key' | 'change' | 'read' | 'write' | 'computer';
  /** The sites, the account's name or the change, in words (no secret). Empty for the computer. */
  name: string;
  /** computer: what it may do there (shell, session, tools); `once`: for one step only. */
  scopes?: string[];
  once?: boolean;
  /** A card fill: the amount the agent said it pays. */
  amount?: string;
  /** Until when it lasts (ms); missing: until it is used (a card fill, a one-step grant). */
  until?: number;
  /** Where it was approved. */
  by?: 'phone' | 'mac';
};

const sitesText = (sites: string[]) => (sites.length > 3 ? `${sites.slice(0, 3).join(', ')} +${sites.length - 3}` : sites.join(', '));

/** The person's accesses that are live now. `person`: '' on a single-user install. */
export function liveAccesses(person: string): LiveAccess[] {
  const accounts = allAccountsOf(person);
  const out: LiveAccess[] = [];
  // A sealed connector's access is here too: its key request is over (`used`) the moment this one starts.
  for (const g of grantsOf(person))
    if (g.state === 'active') {
      const a = accounts.find((x) => x.id === g.account);
      out.push({ kind: 'account', id: g.id, taskId: g.taskId, taskTitle: g.taskTitle, what: g.mode === 'write' ? 'write' : 'read', name: a ? accountLabel(a) : '', until: g.until });
    }
  for (const g of loginGrantsOf(person))
    if (g.state === 'active') {
      const what = g.kind === 'card' ? 'card' : g.kind === 'secret' ? 'key' : g.kind === 'change' ? 'change' : 'logins';
      out.push({ kind: 'login', id: g.id, taskId: g.taskId, taskTitle: g.taskTitle, what, name: what === 'change' ? (g.lines?.[0] ?? '') : sitesText(g.sites), ...(g.amount ? { amount: g.amount } : {}), ...(g.kind === 'card' ? {} : { until: g.until }), ...(g.by ? { by: g.by } : {}) });
    }
  for (const g of macGrantsOf(person || null))
    if (g.state === 'active')
      out.push({ kind: 'computer', id: g.id, taskId: g.allTasks ? '' : g.taskId, taskTitle: g.allTasks ? '' : g.taskTitle, what: 'computer', name: '', scopes: [...g.scopes], ...(g.once ? { once: true } : { until: g.until }), ...(g.by ? { by: g.by } : {}) });
  return out;
}

/** Ends one live access of the person. Only a live one: an open request is denied elsewhere (the approval card's ×),
 *  so a stale click never turns into a decision. Throws when it is not the person's or not live (any more). */
export async function endLiveAccess(person: string, kind: unknown, id: unknown): Promise<LiveAccess[]> {
  if (typeof id !== 'string' || !id || id.length > 80) throw new Error('No such access.');
  const live = liveAccesses(person).find((x) => x.kind === kind && x.id === id);
  if (!live) throw new Error('This access is not live any more.');
  if (live.kind === 'account') endAccountGrant(person, id, 'app');
  else if (live.kind === 'login') endLogin(person, id, 'app');
  else await endMacGrant(person || null, id, undefined, undefined, 'app');
  console.log(`[access] ${person || 'single'}: ended ${live.kind} access ${id} in the app`);
  return liveAccesses(person);
}
