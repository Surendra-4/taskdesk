// GET /api/bots: the person's Bots (bots.ts, docs/bots.md) with their stats: spent this week, shipped, last and next
// wake-up, needs you, stuck. Multiplayer: everyone's Bots for an admin, else the person's own.
import { TEMPLATES } from '../../web/bottemplates.ts';
import { hireBrief } from '../hirebrief.ts';
import type { Router } from './router.ts';
import { json, jsonCachedBy, readBody, route } from './router.ts';
import { isAdmin } from '../authz.ts';
import { eventsRev, getTask, lastEventAt, listTasks, rawEvents, tasksVersion } from '../store.ts';
import { readConfig, summary } from '../whatsapp.ts';
import { chatTaskId, linkedLabels } from '../channels.ts';
import { readChat } from '../chatlog.ts';
import { inBotTeam } from '../../web/view.ts';
import { costOf, loadLedgerRows, paidOf } from '../usagelog.ts';
import { botsShown } from '../settings.ts';
import { autoOf, readInbox } from '../inbox.ts';
import { managerStats } from '../inboxmanager.ts';
import { assistantStats, familyOf, monthStart, paidSpentOf, shippedOf, spentOf, statsOf, subLedgerOf, subscriptionPctFrom, sumsByTask, weekStart, type BotStats } from '../bots.ts';
import { cachedClaudeSubPct } from '../accounts.ts';
import { cachedProviderSubPcts } from '../providers.ts';
import { personZone } from '../cronzone.ts';
import type { UsageRow } from '../usagelog.ts';

export function register(router: Router) {
  router.add(async (ctx, req, res, url) => {
    const { parts, method } = route(req, url);
    // Hire a Bot on a phone. Preparing the first message has no side effects. As on the web,
    // the client starts the chat through POST /api/tasks with its own idempotency key.
    if (parts[1] === 'bots' && parts.length === 3 && parts[2] === 'templates' && method === 'GET')
      return json(res, 200, botsShown(ctx.person) ? TEMPLATES : []);
    if (parts[1] === 'bots' && parts.length === 3 && parts[2] === 'brief' && method === 'POST') {
      if (!botsShown(ctx.person)) return json(res, 403, { error: 'Bots are off.' });
      const result = hireBrief(await readBody(req));
      return json(res, 'error' in result ? 400 : 200, result);
    }
    if (parts[1] !== 'bots' || parts.length !== 2 || method !== 'GET') return false;
    // Behind the feature flag (botsOn): without it, no Bots.
    if (!botsShown(ctx.person)) return json(res, 200, []);
    const everyone = isAdmin(ctx) && url.searchParams.get('all') === '1';
    // Built again only when a task changed (store.ts tasksVersion) or after CACHED_BODY_MS (15 s: the spend, chat and
    // inbox numbers that change without a task change), with an ETag: the phones read it with every 4-second list poll
    // and mostly get a 304, and the usage files are read once for all of them, not on every call.
    return jsonCachedBy(req, res, `bots|${ctx.person ?? ''}|${everyone ? 'all' : ''}`, tasksVersion(), () => botsFor(ctx.person, everyone));
  });
}

/** The Bots of GET /api/bots, with their stats (`everyone`: an admin's ?all=1). */
function botsFor(person: string | null, everyone: boolean): BotStats[] {
  const all = listTasks();
  // An archived Bot whose wake-ups go on is still at work (Archive only clears it from Needs you): it stays here.
  // Fixed Bots (the Personal Assistant's WhatsApp chat and the Inbox manager, channel tasks) are appended below by
  // assistantOf/managerOf; leaving them out of `mine` keeps one row even after their bot settings were edited.
  const mine = all.filter((t) => !t.channel && t.bot && (t.status !== 'archived' || !!t.workflow?.jobs?.length) && (person === null || inBotTeam(t, person) || everyone));
  const now = Date.now();
  const pa = assistantOf(person);
  const im = managerOf(person);
  // Each Bot's week starts on Monday 00:00 where its owner is: the rows are read from the earliest of those Mondays.
  // (Two days before the server's Monday were not enough: on a Sunday evening in Los Angeles a UTC server is already
  // in its Monday, and the owner's week began six days before that.)
  const owners = new Set([...mine.map((t) => t.owner), ...(pa ? [getTask(pa.task.id)?.owner] : []), ...(im ? [getTask(im.task.id)?.owner] : [])]);
  const earliest = owners.size ? Math.min(...[...owners].flatMap((o) => [weekStart(now, personZone(o)), monthStart(now, personZone(o))])) : now;
  const ledger = owners.size ? loadLedgerRows(earliest, now) : [];
  const usageRows: UsageRow[] = ledger.filter((r): r is UsageRow => 'm' in r);
  // Once per owner, not once per Bot: a week of rows is tens of thousands, and every Bot of an owner reads the same.
  const weekLedgerOf = perOwner((owner) => {
    const since = weekStart(now, personZone(owner));
    return ledger.filter((r) => r.t >= since);
  });
  // Per task sums: each Bot then adds up its family's few tasks instead of walking every row again.
  const weekOf = perOwner((owner) => {
    const since = weekStart(now, personZone(owner));
    return sumsByTask(usageRows.filter((r) => r.t >= since), costOf);
  });
  const monthUsageOf = perOwner((owner) => {
    const since = monthStart(now, personZone(owner));
    return sumsByTask(usageRows.filter((r) => r.t >= since), paidOf);
  });
  const subLedger = perOwner((owner) => subLedgerOf(weekLedgerOf(owner), owner));
  const planPctCache = new Map<string, Partial<Record<string, number>>>();
  const planPctOf = (owner: string | null | undefined) => {
    const key = owner ?? '';
    if (planPctCache.has(key)) return planPctCache.get(key)!;
    const p: Partial<Record<string, number>> = { ...cachedProviderSubPcts(owner, now) };
    const claude = cachedClaudeSubPct(owner, now);
    if (claude !== null) p.claude = claude;
    planPctCache.set(key, p);
    return p;
  };
  const aiUsageFor = (fam: Set<string>, owner: string | null | undefined) => ({
    subPct: subscriptionPctFrom(fam, subLedger(owner), planPctOf(owner)),
    paidUsd: paidSpentOf(fam, monthUsageOf(owner)),
  });
  const bots = mine.map((t) => {
    const fam = familyOf(t.id, all);
    return statsOf(t, shippedCount(t.id, now), spentOf(fam, weekOf(t.owner)), now, personZone(t.owner), aiUsageFor(fam, t.owner));
  });
  bots.sort((a, b) => Number(b.needsYou) - Number(a.needsYou) || a.bot.name.localeCompare(b.bot.name));
  // The personal assistant (the WhatsApp chat, hidden in the task lists) comes last, as its own kind of Bot.
  if (pa) {
    const owner = getTask(pa.task.id)?.owner;
    const fam = familyOf(pa.task.id, all);
    bots.push(pa(spentOf(fam, weekOf(owner)), now, aiUsageFor(fam, owner)));
  }
  // The Inbox manager (inboxmanager.ts) after it, while it is on.
  if (im) {
    const owner = getTask(im.task.id)?.owner;
    const fam = familyOf(im.task.id, all);
    bots.push(im(spentOf(fam, weekOf(owner)), now, aiUsageFor(fam, owner)));
  }
  return bots;
}

/** A function of the owner, worked out once per owner. */
function perOwner<T>(fn: (owner: string | null | undefined) => T): (owner: string | null | undefined) => T {
  const seen = new Map<string | null | undefined, T>();
  return (owner) => {
    if (!seen.has(owner)) seen.set(owner, fn(owner));
    return seen.get(owner)!;
  };
}

/** Each Bot's count of PRs shipped in the last 7 days, kept until its chat changes (a new event or a patch: a rewind
 *  hides one, a streamed text grows) or the hour turns (the window moves on). Counting it on every build read every Bot's whole chat: a busy Bot's chat is larger than the
 *  events cache (store.ts EVENTS_BUDGET), so each build read it from disk again and the whole server stood still
 *  for seconds, many times a minute. */
const shipped = new Map<string, { key: string; n: number }>();
function shippedCount(id: string, now: number): number {
  const key = `${eventsRev(id)}|${lastEventAt(id)}|${Math.floor(now / 3_600_000)}`;
  const hit = shipped.get(id);
  if (hit?.key === key) return hit.n;
  const n = shippedOf(rawEvents(id), now - 7 * 86_400_000).length;
  if (shipped.size > 1000) shipped.clear(); // Bots deleted long ago
  shipped.set(id, { key, n });
  return n;
}

/** The person's WhatsApp chat task, if they have one: its stats for the Bots views (read only; nothing changes in
 *  how the chat works). */
function assistantOf(person: string | null): ((aiCost: number, now: number, aiUsage?: { subPct: number; paidUsd: number }) => BotStats) & { task: { id: string } } | null {
  const cfg = readConfig(person);
  const id = chatTaskId(person);
  const t = id ? getTask(id) : undefined;
  if (!t || t.channel !== 'whatsapp' || t.status === 'archived' || (person !== null && t.owner !== person)) return null;
  const s = summary(person);
  const chat = readChat(person, Date.now() - 8 * 86_400_000);
  const fn = (aiCost: number, now: number, aiUsage = { subPct: 0, paidUsd: 0 }) =>
    assistantStats(t, chat, { linked: linkedLabels(person).length > 0, via: linkedLabels(person), state: s.state, number: s.number, allowed: s.allowed, guests: Object.keys(cfg.guests ?? {}).length }, aiCost, now, personZone(t.owner), aiUsage);
  return Object.assign(fn, { task: { id: t.id } });
}

/** The person's Inbox manager, while it is on (Inbox › Channels and style): its stats for the Bots views (read only). */
function managerOf(person: string | null): ((aiCost: number, now: number, aiUsage?: { subPct: number; paidUsd: number }) => BotStats) & { task: { id: string } } | null {
  let d: ReturnType<typeof readInbox>;
  try {
    d = readInbox(person);
  } catch {
    return null;
  }
  const t = d.manager ? getTask(d.manager) : undefined;
  const on = autoOf(person).on;
  if (!t || !on || t.status === 'archived' || (person !== null && t.owner !== person)) return null;
  const fn = (aiCost: number, now: number, aiUsage = { subPct: 0, paidUsd: 0 }) => managerStats(t, d, on, aiCost, now, aiUsage, personZone(t.owner));
  return Object.assign(fn, { task: { id: t.id } });
}
