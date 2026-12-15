// Hand a Bot over to another person (Bot settings › Owner; docs/bots.md). Two clicks of two people: the owner offers it
// to someone on its team, and only their own click takes it. Then it is fully theirs: it runs as their Linux user with
// their accounts, connectors and logins, its cards, approvals and to-dos go to them, and the old owner leaves it.
// Never an agent: a text an agent reads must not give a Bot away, nor make code run as another person.
import fs from 'node:fs';
import path from 'node:path';
import type { Ctx } from './ctx.ts';
import { addEvent, getEvents, getTask, listTasks, patchEvent, updateTask, type Task } from './store.ts';
import { getPerson, isMultiplayer } from './people.ts';
import { insideHome, isAdmin, personHome } from './authz.ts';
import { listPlaces } from './places.ts';
import { MAC_PLACE } from './macplace.ts';
import { activity, byOf } from './activity.ts';
import { isPlacing, isRunning } from './runner.ts';
import { botTitle } from './bots.ts';
import { notifyPersonTask } from './push.ts';
import { endTaskApprovals } from './taskapprovals.ts';
import { moveCardTodos } from './issues.ts';
import { TAKEOVER_NO, TAKEOVER_YES } from '../web/takeover.ts';

type Fail = { error: string; status: number };
const fail = (status: number, error: string): Fail => ({ status, error });
/** Only a person's own click (the app, the phone): no agent, also not one acting for the person. */
const byHand = (ctx: Ctx) => ctx.actor.kind === 'person' && !ctx.via;

/** The owner offers the Bot to `to` (someone on its team), or takes the offer back (`to` = the owner). */
export function handoverOffer(ctx: Ctx, task: Task, to: string): { offered: string | null } | Fail {
  if (!isMultiplayer() || !task.owner) return fail(400, 'Only a shared Taskdesk has owners to hand a Bot over to.');
  if (!task.bot) return fail(400, 'Only a Bot can be handed over.');
  if (!byHand(ctx)) return fail(403, 'Only the owner’s or an admin’s own click in Bot settings hands a Bot over, never an agent.');
  if (ctx.person !== task.owner && !isAdmin(ctx)) return fail(403, 'Only the owner or an admin hands a Bot over.');
  if (to === task.owner) {
    const was = task.ownerOffer;
    if (was) {
      updateTask(task.id, { ownerOffer: null });
      syncOfferCard(task.id);
      activity(task.id, 'schedule', `Handover to ${getPerson(was.to)?.name ?? was.to} taken back`, { by: byOf(ctx, task.id) });
    }
    return { offered: null };
  }
  const p = getPerson(to);
  if (!p) return fail(400, `No person "${to}" on this Taskdesk.`);
  if (!task.bot.team?.includes(to)) return fail(400, `Put ${p.name} on its team first: they take it over from there.`);
  if (task.ownerOffer?.to === to) return { offered: to };
  updateTask(task.id, { ownerOffer: { to, from: task.owner, at: Date.now() } });
  const from = getPerson(task.owner)?.name ?? task.owner;
  activity(task.id, 'schedule', `Offered to ${p.name}: it is theirs once they take it over`, { by: byOf(ctx, task.id) });
  syncOfferCard(task.id);
  void notifyPersonTask(to, task.id, `Take over ${botTitle(task.bot)}?`, `${from} hands this Bot over to you. Open its chat to take it over or say no.`).catch(() => {});
  return { offered: to };
}

/** The person it was offered to (or the owner) says no: the offer ends. */
export function declineHandover(ctx: Ctx, task: Task): { declined: true } | Fail {
  const o = task.ownerOffer;
  if (!o) return fail(400, 'This Bot is not offered to anyone.');
  if (!byHand(ctx) || (ctx.person !== o.to && ctx.person !== task.owner)) return fail(403, 'Only the person it was offered to says no.');
  updateTask(task.id, { ownerOffer: null });
  syncOfferCard(task.id);
  activity(task.id, 'schedule', `${getPerson(ctx.person!)?.name ?? ctx.person} said no to the handover`, { by: byOf(ctx, task.id) });
  return { declined: true };
}

/** Where the folder goes: the same path in the new owner's home when it is there, else their home. */
export function handoverCwd(cwd: string, from: string, to: string): string {
  const a = getPerson(from);
  const b = getPerson(to);
  if (!b) return cwd;
  const home = personHome(b);
  if (!a || !insideHome(a, cwd)) return home;
  const there = path.join(home, path.relative(personHome(a), cwd));
  try {
    return fs.statSync(there).isDirectory() ? there : home;
  } catch {
    return home;
  }
}

/** The person it was offered to takes it: from now on it is fully theirs. */
export function takeHandover(ctx: Ctx, task: Task): { owner: string; cwd: string; tasks: number; later: number; waits: boolean } | Fail {
  const o = task.ownerOffer;
  if (!o || !task.bot || !task.owner) return fail(400, 'This Bot is not offered to anyone.');
  if (!byHand(ctx) || ctx.person !== o.to) return fail(403, 'Only the person it was offered to takes it over, with their own click.');
  if (o.from !== task.owner) {
    updateTask(task.id, { ownerOffer: null });
    syncOfferCard(task.id);
    return fail(409, 'The offer is out of date: the Bot changed hands since.');
  }
  if (!task.bot.team?.includes(o.to)) {
    updateTask(task.id, { ownerOffer: null });
    syncOfferCard(task.id);
    return fail(409, 'The offer is out of date: you are no longer on its team.');
  }
  // It works now: the click counts, and it moves when its turn ends (afterTurnHandover), like the tasks it started.
  if (task.busy || isRunning(task.id) || isPlacing(task.id)) {
    updateTask(task.id, { ownerOffer: { ...o, taken: true, bot: true } });
    syncOfferCard(task.id);
    activity(task.id, 'schedule', `${getPerson(o.to)?.name ?? o.to} takes it over: it moves when this turn ends`, { by: byOf(ctx, task.id) });
    return { owner: o.to, cwd: task.cwd, tasks: 0, later: 0, waits: true };
  }
  return { ...moveBot(task, task.owner, o.to, ctx), waits: false };
}

/** The Bot and the open tasks it started for the old owner go to the new owner. */
function moveBot(task: Task, from: string, to: string, ctx: Ctx | null): { owner: string; cwd: string; tasks: number; later: number } {
  const cwd = moveTask(task, from, to, ctx);
  // Bot side: the new owner leaves its team, the old owner leaves it, a manager of theirs is the new owner.
  const now = getTask(task.id)!;
  const team = (now.bot!.team ?? []).filter((p) => p !== to && p !== from);
  const bot = { ...now.bot!, ...(team.length ? { team } : {}) };
  if (!team.length) {
    delete bot.team;
    delete bot.notify;
  }
  if (bot.manager === to || bot.manager === from || (bot.manager && !team.includes(bot.manager))) delete bot.manager;
  updateTask(task.id, { bot });
  syncOfferCard(task.id);
  // The open tasks the Bot started for the old owner go along, and the tasks those started; one that works now moves when its turn ends.
  const children = new Map<string, Task[]>();
  for (const t of listTasks()) {
    const by = t.createdBy;
    if (!by || by.kind === 'person') continue;
    const list = children.get(by.taskId);
    if (list) list.push(t);
    else children.set(by.taskId, [t]);
  }
  let moved = 0;
  let later = 0;
  const seen = new Set([task.id]);
  const queue = [task.id];
  while (queue.length) {
    const parent = queue.shift()!;
    for (const t of children.get(parent) ?? []) {
      if (seen.has(t.id)) continue;
      seen.add(t.id);
      if (t.owner !== from) continue;
      queue.push(t.id);
      if (t.status === 'archived') continue;
      if (t.busy || isRunning(t.id)) {
        updateTask(t.id, { ownerOffer: { to, from, at: Date.now(), taken: true } });
        later++;
      } else {
        moveTask(t, from, to, ctx);
        moved++;
      }
    }
  }
  return { owner: to, cwd, tasks: moved, later };
}

/** After a turn: a Bot taken over while it worked, or a task taken over with its Bot, moves now. */
export function afterTurnHandover(taskId: string): void {
  const t = getTask(taskId);
  const o = t?.ownerOffer;
  // A turn that still waits for its place (a message sent as this one ended) runs first, as the old owner.
  if (!t || !o?.taken || t.busy || isRunning(taskId) || isPlacing(taskId)) return;
  if (t.owner !== o.from) return void updateTask(taskId, { ownerOffer: null });
  // A task that went along with its Bot moves as it is (also when it is a Bot itself); only the Bot taken itself goes on.
  if (!o.bot || !t.bot) return void moveTask(t, o.from, o.to, null);
  // A Bot taken over while it worked: still only to someone on its team (the owner may have changed it since).
  if (!t.bot.team?.includes(o.to)) return void updateTask(taskId, { ownerOffer: null });
  moveBot(t, o.from, o.to, null);
}

/** Moves one task to another person: their folder, their user's new sessions; what the old owner approved ends. */
function moveTask(task: Task, from: string, to: string, ctx: Ctx | null): string {
  const oldCwd = task.cwd;
  const cwd = handoverCwd(oldCwd, from, to);
  // Its routines pause: a job or gate set up before (or while the offer waited) never runs as the new owner unseen.
  // They resume them after a look (Bot settings › Routines, or the task's schedule).
  const at = Date.now();
  const jobs = task.workflow?.jobs;
  // A place is the old owner's (their Mac): the new owner's turns run here on the server.
  const place = task.place && task.place !== MAC_PLACE && listPlaces(to).some((p) => p.id === task.place) ? task.place : undefined;
  updateTask(task.id, {
    owner: to,
    cwd,
    place,
    macWait: null,
    ownerOffer: null,
    ownerFrom: { person: from, cwd: oldCwd },
    // Sessions live in the old owner's home: the next turn and every scheduled run start new ones.
    sessionId: null,
    lastUuid: null,
    resumeAt: null,
    freshRun: null,
    freshCards: null,
    runOn: null,
    accountPin: null,
    ...(jobs?.length ? { workflow: { jobs: jobs.map((j) => (j.paused ? j : { ...j, paused: at })) } } : {}),
  });
  // The open to-dos of its done cards go with it to the new owner (a to-do someone else took stays theirs).
  moveCardTodos(task.id, from, to);
  // Open cards of a scheduled run point at its session: an answer goes to the task's new session instead.
  for (const e of getEvents(task.id)) if (e.kind === 'ask' && e.freshSession) patchEvent(task.id, e.id, { freshSession: undefined });
  // What the old owner approved for it (logins, cards, protected connectors, SMS codes, the Mac guard) ends now, and
  // their open requests close.
  endTaskApprovals(task.id);
  const text = `${getPerson(to)?.name ?? to} took it over from ${getPerson(from)?.name ?? from}${jobs?.some((j) => !j.paused) ? '; its routines are paused until they resume them' : ''}`;
  if (ctx) activity(task.id, 'schedule', text, { by: byOf(ctx, task.id) });
  else activity(task.id, 'schedule', text);
  return cwd;
}

/** The card of a takeover offer in the Bot's chat (proposal kind "takeover", only the person it is offered to sees it,
 *  web/takeover.ts): one open card while the offer stands, closed once it ends (taken, declined, taken back, the person
 *  left the team, the Bot ended). Its two buttons are answered by `answerTakeover`. Call it after every change of
 *  `ownerOffer`. */
export function syncOfferCard(taskId: string): void {
  const t = getTask(taskId);
  const o = t?.ownerOffer && !t.ownerOffer.taken && t.bot ? t.ownerOffer : null;
  let open = false;
  for (const e of getEvents(taskId)) {
    if (e.kind !== 'ask' || e.proposal?.kind !== 'takeover' || e.answered || e.closed) continue;
    if (o && e.proposal.to === o.to && e.proposal.from === o.from && !open) open = true;
    else patchEvent(taskId, e.id, { answered: true, closed: o ? 'The offer changed.' : t?.owner === (e.proposal as { to: string }).to ? 'Taken over.' : 'The offer ended.' });
  }
  if (!o || open || !t?.bot) return;
  const from = getPerson(o.from)?.name ?? o.from;
  addEvent(taskId, {
    kind: 'ask',
    question: `Take over ${botTitle(t.bot)}?`,
    context: `It then runs as you, with your accounts and logins; its cards, approvals and to-dos come to you, and ${from} leaves it. Its routines pause until you resume them.`,
    options: [
      { label: 'Take it over', reply: TAKEOVER_YES },
      { label: 'No', reply: TAKEOVER_NO },
    ],
    links: [],
    commands: [],
    proposal: { kind: 'takeover', to: o.to, from: o.from },
  });
}

/** The person's click on the takeover card: Take it over or No (the same checks as Bot settings: their own click). */
export function answerTakeover(ctx: Ctx, task: Task, cardId: string, choice: string): { status: number; body: unknown } {
  // Answered by the button (not "no longer needed"): marked first, so syncOfferCard leaves it as it is.
  patchEvent(task.id, cardId, { answered: true });
  const r = choice === TAKEOVER_YES ? takeHandover(ctx, task) : declineHandover(ctx, task);
  if ('error' in r) {
    if (getTask(task.id)?.ownerOffer) patchEvent(task.id, cardId, { answered: false });
    return { status: r.status, body: { error: r.error } };
  }
  return { status: 200, body: { ok: true, ...r } };
}
