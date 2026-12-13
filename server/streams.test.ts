// Work streams: the old Coordinator tasks are archived (never deleted); two tasks that collide get one "Merge?"
// card (no spam, "Keep separate" is remembered); Merge hands the state over and archives; a split goes only through
// the "Split?" card (agents start no tasks on their own); "Keep together" is remembered. No Claude Code runs: every turn
// ends at once with an error.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { until } from './testuntil.ts';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-streams-'));
const data = path.join(dir, 'data');
const homes = path.join(dir, 'home');
const annHome = path.join(homes, 'td-ann');
for (const d of [data, path.join(data, 'events'), annHome, path.join(homes, 'td-bob')]) fs.mkdirSync(d, { recursive: true });
process.env.TASKDESK_DATA = data;
process.env.HOME = dir;
process.env.TASKDESK_PEOPLE_HOME = homes;
process.env.TASKDESK_MODE = 'server';
process.env.TASKDESK_CLAUDE = path.join(dir, 'no-claude');
process.env.TASKDESK_MOBILE = '0';
for (const k of Object.keys(process.env)) if (k.startsWith('TASKDESK_ACCOUNT_')) delete process.env[k];

const person = (id: string, name: string, admin: boolean) => ({
  id,
  name,
  logins: [`${id}@example.com`],
  linuxUser: `td-${id}`,
  admin,
  git: { name, email: `${id}@example.com` },
  gateway: { port: 7400 },
  accountOrder: [],
  allowAgentWake: 'no',
});
fs.writeFileSync(path.join(data, 'people.json'), JSON.stringify({ people: [person('ann', 'Ann', true), person('bob', 'Bob', false)] }));

import type { ChatEvent } from './store.ts';
const store = await import('./store.ts');
const s = await import('./streams.ts');
const { taskdeskTools, callApi, resolveSelfPath } = await import('./tools.ts');
const { register } = await import('./routes/tasks.ts');
const { Router } = await import('./routes/router.ts');
const { Readable } = await import('node:stream');
const { send, stateFileOf } = await import('./runner.ts');

type AskEv = Extract<ChatEvent, { kind: 'ask' }>;
const settle = () => new Promise((r) => setTimeout(r, 80));
const ann = { person: 'ann', actor: { kind: 'person' as const, person: 'ann' } };
const cards = (id: string) => store.getEvents(id).filter((e): e is AskEv => e.kind === 'ask' && !!e.proposal);
const acts = (id: string) => store.getEvents(id).flatMap((e) => (e.kind === 'activity' ? [e] : []));
const statuses = (id: string) => store.getEvents(id).filter((e) => e.kind === 'status').map((e) => (e.kind === 'status' ? e.text : ''));

async function reply(taskId: string, text: string, askId?: string, ctx: unknown = ann) {
  const r = new Router();
  register(r);
  const raw = JSON.stringify({ text, mode: 'continue', ...(askId ? { askId } : {}) });
  const url = `/api/tasks/${taskId}/reply`;
  const req = Object.assign(Readable.from([Buffer.from(raw)]), { method: 'POST', url, headers: {} });
  let status = 0;
  let out = '';
  const res = { headersSent: false, writeHead: (x: number) => ((status = x), res), setHeader: () => res, end: (x?: unknown) => ((out += x ?? ''), res) };
  await r.handle(ctx as never, req as never, res as never, new URL(`http://localhost${url}`));
  return { status, body: out ? JSON.parse(out) : null };
}

/** A task action of the person (POST /api/tasks/<id>/<action>, as web/api.ts `action`). */
async function taskAction(taskId: string, action: string, ctx: unknown = ann) {
  const r = new Router();
  register(r);
  const url = `/api/tasks/${taskId}/${action}`;
  const req = Object.assign(Readable.from([Buffer.from('{}')]), { method: 'POST', url, headers: {} });
  let status = 0;
  let out = '';
  const res = { headersSent: false, writeHead: (x: number) => ((status = x), res), setHeader: () => res, end: (x?: unknown) => ((out += x ?? ''), res) };
  await r.handle(ctx as never, req as never, res as never, new URL(`http://localhost${url}`));
  return { status, body: out ? JSON.parse(out) : null };
}

// A repository in Ann's home with a second worktree on another branch.
const repo = path.join(annHome, 'repo');
const wt = path.join(annHome, 'repo-wt');
fs.mkdirSync(path.join(repo, '.git', 'worktrees', 'wt'), { recursive: true });
fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
fs.mkdirSync(path.join(wt, 'src'), { recursive: true });
fs.writeFileSync(path.join(repo, '.git', 'HEAD'), 'ref: refs/heads/main\n');
fs.writeFileSync(path.join(wt, '.git'), `gitdir: ${path.join(repo, '.git', 'worktrees', 'wt')}\n`);
fs.writeFileSync(path.join(repo, '.git', 'worktrees', 'wt', 'HEAD'), 'ref: refs/heads/feature\n');
fs.writeFileSync(path.join(repo, '.git', 'worktrees', 'wt', 'commondir'), '../..\n');

const edit = (taskId: string, file: string) => store.addEvent(taskId, { kind: 'tool', name: 'Edit', summary: '', input: '', file });
const work = (title: string, cwd = repo) => store.createTask({ prompt: `Do: ${title}`, cwd, model: 'opus', title, owner: 'ann' });

test('workInfo and findConflicts: one work stream only on the same feature branch, close in time; the same file on two branches or the trunk is none', () => {
  const day = 86_400_000;
  const ev = (file: string, branch: string | null, at = 1, name = 'Edit') => ({ id: file + name + at, at, kind: 'tool' as const, name, summary: '', input: '', file, branch });
  const a = s.workInfo({ id: 'a', title: 'A', cwd: repo }, [ev(path.join(repo, 'src/x.ts'), 'main'), ev(path.join(repo, 'src/r.ts'), 'main', 1, 'Read')]);
  const b = s.workInfo({ id: 'b', title: 'B', cwd: repo }, [ev(path.join(wt, 'src/x.ts'), 'feature', 5), ev(path.join(wt, 'src/x.ts'), 'feature', 9)]);
  const c = s.workInfo({ id: 'c', title: 'C', cwd: repo }, [ev('src/y.ts', 'main'), ev('src/x.ts', 'main')]);
  const d = s.workInfo({ id: 'd', title: 'D', cwd: wt }, [ev('src/z.ts', 'feature', 2 * day), ev('src/x.ts', 'feature', 2 * day)]);
  const e = s.workInfo({ id: 'e', title: 'E', cwd: wt }, [ev('src/q.ts', 'feature', 30 * day)]);
  const f = s.workInfo({ id: 'f', title: 'F', cwd: repo }, [ev(path.join(wt, 'src/x.ts'), null)]);
  assert.deepEqual(a.edits, [{ repo: path.join(repo, '.git'), branch: 'main', trunk: true, file: 'src/x.ts', at: 1 }]);
  assert.deepEqual(b.edits, [{ repo: path.join(repo, '.git'), branch: 'feature', file: 'src/x.ts', at: 9 }], 'one edit per file, its last time');
  assert.deepEqual(
    s.findConflicts([a, b, c, d, e, f]).map((x) => [x.a, x.b, x.reason]),
    [['b', 'd', 'both change files on the branch feature (src/x.ts)']],
    'a–b: same file, other branches; a–c: both on the trunk; d–e: the branch again 4 weeks later; f: detached',
  );
});

test('the trunk is the origin\'s default branch too, whatever its name', async () => {
  const { isTrunk } = await import('./gitplace.ts');
  const git = path.join(repo, '.git');
  assert.equal(isTrunk(git, 'release'), false);
  fs.mkdirSync(path.join(git, 'refs', 'remotes', 'origin'), { recursive: true });
  fs.writeFileSync(path.join(git, 'refs', 'remotes', 'origin', 'HEAD'), 'ref: refs/remotes/origin/release\n');
  try {
    assert.equal(isTrunk(git, 'release'), true);
    assert.equal(isTrunk(git, 'master'), true);
    assert.equal(isTrunk(git, 'feature'), false);
    assert.equal(isTrunk(git, null), false);
  } finally {
    fs.rmSync(path.join(git, 'refs'), { recursive: true });
  }
});

test('merge card: one card in the newer task, a note in the older; no repeat, one card per person at a time', () => {
  const older = work('Pricing page');
  const newer = work('Pricing copy', wt);
  store.updateTask(older.id, { createdAt: Date.now() - 60_000 });
  store.updateTask(newer.id, { status: 'working', busy: true });
  edit(older.id, path.join(wt, 'src/pricing.ts'));
  edit(newer.id, path.join(wt, 'src/pricing.ts'));
  const t0 = Date.now() + 3600_000;
  assert.equal(s.checkCollisions(t0), 1);
  const [card] = cards(newer.id);
  assert.equal(card.question, 'Merge with “Pricing page”?');
  assert.deepEqual(card.proposal, { kind: 'merge', other: older.id });
  assert.deepEqual(card.options.map((o: { reply?: string }) => o.reply), ['merge', 'keep']);
  assert.equal(cards(older.id).length, 0);
  assert.match(statuses(older.id).at(-1) ?? '', /Same work stream as “Pricing copy”\? Both change files on the branch feature \(src\/pricing.ts\)/);
  assert.equal(s.checkCollisions(t0 + 11 * 60_000), 0, 'the open card is enough');
  assert.equal(s.checkCollisions(t0 + 2 * 24 * 3600_000), 0, 'still open: no second card');
  store.updateTask(newer.id, { status: 'input', busy: false });
});

test('a typed message never answers a merge card, also with its id (the iPhone sends the open card\'s id)', async () => {
  const t = store.listTasks().find((x) => x.title === 'Pricing copy')!;
  await send(t.id, 'Looks good, go on.', 'continue', 'person', undefined, { person: 'ann' });
  await settle();
  assert.equal(cards(t.id)[0].answered, undefined);
  assert.equal((await reply(t.id, 'Keep going with the copy', cards(t.id)[0].id)).status, 200);
  await settle();
  assert.equal(cards(t.id)[0].answered, undefined);
  assert.equal(store.getTask(t.id)?.status !== 'archived', true);
  assert.ok(store.getEvents(t.id).some((e) => e.kind === 'user' && e.text === 'Keep going with the copy'));
});

test('Merge: the state goes to the other task, this one is archived with its chat and a link', async () => {
  const gone = store.listTasks().find((x) => x.title === 'Pricing copy')!;
  const into = store.listTasks().find((x) => x.title === 'Pricing page')!;
  store.addEvent(gone.id, { kind: 'done', summary: 'Copy for the three plans is written.', links: [{ label: 'PR #7', url: 'https://example.com/pr/7' }] });
  const card = cards(gone.id)[0];
  const bob = { person: 'bob', actor: { kind: 'person' as const, person: 'bob' } };
  assert.equal((await reply(gone.id, 'merge', card.id, bob)).status, 403, "a teammate cannot merge Ann's tasks");
  const r = await reply(gone.id, 'merge', card.id);
  assert.equal(r.status, 200);
  assert.equal(r.body.mergedInto, into.id);
  await settle();
  assert.equal(store.getTask(gone.id)?.status, 'archived');
  assert.ok(store.getEvents(gone.id).length > 3, 'nothing is lost');
  assert.deepEqual(acts(gone.id).map((e) => [e.act, e.text, e.ref?.id]), [['merge', 'Merged into', into.id]], 'a merge row with a link to the other task');
  assert.deepEqual(acts(into.id).map((e) => [e.act, e.text, e.ref?.id]), [['merge', 'Merged in', gone.id]], 'and one in the task that took it over');
  assert.equal(cards(gone.id)[0].answered, true);
  const handover = store.getEvents(into.id).find((e) => e.kind === 'user' && e.by === 'system');
  assert.ok(handover?.kind === 'user');
  assert.equal(handover.handover, true, 'the note moves the work on like the person\'s message (the done card closes)');
  assert.equal(handover.mode, 'continue', 'the agent works on: never a question only');
  for (const part of ['merged the task “Pricing copy”', 'Goal: Do: Pricing copy', 'Done: Copy for the three plans is written.', 'branch feature', 'Changed on feature: src/pricing.ts', 'PR #7 https://example.com/pr/7']) {
    assert.ok(handover.text.includes(part), `handover has "${part}"`);
  }
  assert.equal((await reply(gone.id, 'merge', card.id)).status, 409, 'answered once');
});

test('Merge keeps both schedules, paused jobs and the original state file', async () => {
  const into = work('Weekly report');
  const gone = work('Daily checks');
  const nextRunAt = Date.now() + 3_600_000;
  const weekly = { id: '11111111', cron: '0 17 * * 1', prompt: 'Weekly report', nextRunAt };
  const daily = { id: '22222222', cron: '0 9 * * *', prompt: 'Daily check', nextRunAt, fresh: true, tz: 'Europe/Berlin' };
  const paused = { id: '33333333', cron: '0 11 * * *', prompt: 'Paused check', nextRunAt, paused: Date.now(), failures: 3, stateTaskId: 'aaaaaaaa' };
  const file = stateFileOf(gone, daily.id);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, 'last report 42');
  // The paused job went through an earlier merge, and its file is still in the old ~/.claude folder.
  const legacy = path.join(path.dirname(file), '../../.claude/workflow-state', `${paused.stateTaskId}-${paused.id}.md`);
  fs.mkdirSync(path.dirname(legacy), { recursive: true });
  fs.writeFileSync(legacy, 'paused at 7');
  store.updateTask(into.id, { workflow: { jobs: [weekly] } });
  store.updateTask(gone.id, { workflow: { jobs: [daily, paused] } });
  s.proposeMerge(gone, into, 'same branch');
  const card = cards(gone.id)[0];
  assert.equal((await reply(gone.id, 'merge', card.id)).status, 200);
  assert.equal(store.getTask(gone.id)?.workflow, null);
  assert.equal((await reply(gone.id, 'merge', card.id)).status, 409);
  const jobs = store.getTask(into.id)!.workflow!.jobs;
  assert.deepEqual(jobs, [weekly, { ...daily, stateTaskId: gone.id }, paused]);
  const moved = jobs[1];
  assert.equal(fs.readFileSync(stateFileOf(into, moved.id, moved.stateTaskId), 'utf8'), 'last report 42');
  assert.equal(stateFileOf(into, jobs[2].id, jobs[2].stateTaskId), legacy);
});

test('Merge refuses a schedule conflict before answering the card or archiving the task', async () => {
  const into = work('Morning report');
  const gone = work('Morning checks');
  const report = { id: '11111111', cron: '0 9 * * *', prompt: 'Report', nextRunAt: Date.now() + 3_600_000 };
  const check = { ...report, id: '22222222', prompt: 'Check' };
  store.updateTask(into.id, { workflow: { jobs: [report] } });
  store.updateTask(gone.id, { workflow: { jobs: [check] } });
  s.proposeMerge(gone, into, 'same branch');
  const card = cards(gone.id)[0];
  assert.equal((await reply(gone.id, 'merge', card.id)).status, 409);
  assert.ok(!cards(gone.id)[0].answered);
  assert.notEqual(store.getTask(gone.id)?.status, 'archived');
  assert.deepEqual(store.getTask(gone.id)?.workflow?.jobs, [check]);
  assert.deepEqual(store.getTask(into.id)?.workflow?.jobs, [report]);

  const sameId = { ...check, id: report.id, cron: '0 11 * * *' };
  store.updateTask(gone.id, { workflow: { jobs: [sameId] } });
  assert.equal((await reply(gone.id, 'merge', card.id)).status, 409);
  assert.ok(!cards(gone.id)[0].answered);
  assert.deepEqual(store.getTask(gone.id)?.workflow?.jobs, [sameId]);
});

test('Keep separate: that pair never gets a card again', async () => {
  for (const t of store.listTasks()) if (t.status !== 'archived') store.updateTask(t.id, { status: 'archived', busy: false });
  const a = work('Login fix');
  const b = work('Login copy');
  store.updateTask(a.id, { createdAt: Date.now() - 60_000, status: 'working', busy: true });
  edit(a.id, path.join(wt, 'src/login.ts'));
  edit(b.id, path.join(wt, 'src/login.ts'));
  const t0 = Date.now() + 5 * 3600_000;
  assert.equal(s.checkCollisions(t0), 1);
  const card = cards(b.id)[0];
  assert.deepEqual(card.proposal, { kind: 'merge', other: a.id });
  assert.equal((await reply(b.id, 'keep', card.id)).status, 200);
  assert.equal(cards(b.id)[0].answered, true);
  assert.equal(s.checkCollisions(t0 + 3 * 24 * 3600_000), 0);
  s.resetStreams(); // the decision is on disk, not only in memory
  assert.equal(s.checkCollisions(t0 + 4 * 24 * 3600_000), 0);
  store.updateTask(a.id, { status: 'archived', busy: false });
  store.updateTask(b.id, { status: 'archived' });
});

test('agents start no tasks on their own: no new_task tool, a split goes through the card', () => {
  const t = work('Website and billing');
  const tools = taskdeskTools(t.id, () => ({ ask: null, done: null }));
  const names = tools.map((x) => x.name);
  assert.ok(!names.includes('new_task'));
  assert.ok(names.includes('propose_split'));
});

test('Split: one card per part, no repeat of an open one; Split starts the task with the brief and tells the agent', async () => {
  const t = store.listTasks().find((x) => x.title === 'Website and billing')!;
  const split = taskdeskTools(t.id, () => ({ ask: null, done: null })).find((x) => x.name === 'propose_split')!;
  const before = store.listTasks().length;
  const r1 = await split.handler({ title: 'Billing export', brief: 'Build the CSV export of invoices in src/billing.', reason: 'Billing is another area than the website.' });
  assert.equal(r1.isError, undefined);
  assert.equal(store.listTasks().length, before, 'no task yet: only the card');
  const card = cards(t.id)[0];
  assert.equal(card.question, 'Split “Billing export” into its own task?');
  assert.match(card.context ?? '', /The new task's brief: Build the CSV export of invoices in src\/billing\./);
  assert.deepEqual(card.options.map((o: { reply?: string }) => o.reply), ['split', 'together']);
  const again = await split.handler({ title: 'Billing export', brief: 'x', reason: 'y' });
  assert.equal(again.isError, true, 'the same part is not asked twice while its card is open');
  const r2 = await split.handler({ title: 'Docs', brief: 'Write the docs.', reason: 'Docs are another area.' });
  assert.equal(r2.isError, undefined, 'another part gets its own card at once');
  const r = await reply(t.id, 'split', card.id);
  assert.equal(r.status, 200);
  const next = store.getTask(r.body.newTaskId)!;
  assert.equal(next.title, 'Billing export');
  assert.equal(next.owner, 'ann');
  assert.equal(next.cwd, t.cwd);
  assert.equal(next.parentTaskId, t.id);
  assert.match(next.prompt, /^Build the CSV export of invoices in src\/billing\.\n\n\(Split off from the Taskdesk task “Website and billing”/);
  assert.deepEqual(acts(t.id).map((e) => [e.act, e.text, e.ref?.id]), [['split', 'Split off', next.id]], 'a split row in this task');
  assert.deepEqual(acts(next.id).map((e) => [e.act, e.text, e.ref?.id]), [['split', 'Split off from', t.id]], 'and in the new one');
  await settle();
  // The agent was idle: it hears it with its next turn.
  assert.match((store.getTask(t.id)?.notes ?? []).join(''), /split “Billing export” off/);
  const r3 = await split.handler({ title: 'Tests', brief: 'Add tests.', reason: 'Tests are their own stream.' });
  assert.equal(r3.isError, undefined, 'no waiting time between proposals');
});

test('Keep together: remembered for that part of that task', async () => {
  const t = work('App and docs');
  const split = taskdeskTools(t.id, () => ({ ask: null, done: null })).find((x) => x.name === 'propose_split')!;
  await split.handler({ title: 'Docs site', brief: 'Write the docs site.', reason: 'Docs are another area.' });
  const card = cards(t.id)[0];
  assert.equal((await reply(t.id, 'together', card.id)).status, 200);
  assert.equal(cards(t.id)[0].answered, true);
  assert.deepEqual(acts(t.id).map((e) => [e.act, e.text]), [['kept', 'Kept “Docs site” in this task (no split)']]);
  s.resetStreams(); // also after a restart (the decision is on disk)
  const again = await split.handler({ title: 'docs site', brief: 'Write the docs site.', reason: 'Docs are another area.' });
  assert.equal(again.isError, true);
  assert.match(again.content[0].text, /keeps “docs site” in this task/);
});

test('Follow-ups in the same task (a setting of the person): no split card, and a "new" next step goes on here', async () => {
  const { saveSettings } = await import('./settings.ts');
  saveSettings({ sameTask: true }, 'ann');
  try {
    const t = work('Shop texts');
    const tools = taskdeskTools(t.id, () => ({ ask: null, done: null }));
    const r = await tools.find((x) => x.name === 'propose_split')!.handler({ title: 'Test box', brief: 'Build it.', reason: 'Product work.' });
    assert.equal(r.isError, true);
    assert.match(r.content[0].text, /keeps follow-ups in the same task/);
    assert.equal(cards(t.id).length, 0, 'no card');
    await tools.find((x) => x.name === 'report_done')!.handler({
      summary: 'Done.',
      next_steps: [
        { label: 'Build the test box', description: 'A product change.', kind: 'new', prompt: 'Build the test box in src/box.' },
        { label: 'Check again', description: 'Look once more.', kind: 'here', reply: 'Check again.' },
      ],
    });
    const done = store.getEvents(t.id).filter((e) => e.kind === 'done').at(-1) as { nextSteps?: { kind: string; reply?: string; prompt?: string }[] };
    assert.deepEqual(
      done.nextSteps?.map((x) => [x.kind, x.reply, x.prompt]),
      [
        ['here', 'Build the test box in src/box.', undefined],
        ['here', 'Check again.', undefined],
      ],
    );
  } finally {
    saveSettings({ sameTask: false }, 'ann');
  }
});

async function post(taskId: string, action: string, body: Record<string, unknown>, ctx: unknown) {
  const r = new Router();
  register(r);
  const url = `/api/tasks/${taskId}/${action}`;
  const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { method: 'POST', url, headers: {} });
  let status = 0;
  let out = '';
  const res = { headersSent: false, writeHead: (x: number) => ((status = x), res), setHeader: () => res, end: (x?: unknown) => ((out += x ?? ''), res) };
  await r.handle(ctx as never, req as never, res as never, new URL(`http://localhost${url}`));
  return { status, body: out ? JSON.parse(out) : null };
}

test('Mac card: only the owner answers; Don’t run tells the agent; Always switches the setting on and queues it', async () => {
  const mc = await import('./macchannel.ts');
  const t = work('Mac step');
  const c1 = mc.askMacCard(t.id, 'Check macOS', { label: 'Command', command: 'sw_vers', where: 'mac' }, true);
  const bob = { person: 'bob', actor: { kind: 'person' as const, person: 'bob' } };
  assert.equal((await reply(t.id, 'mac-run', c1.id, bob)).status, 403, 'another person never approves');
  assert.equal((await reply(t.id, 'mac-no', c1.id)).status, 200);
  await settle();
  assert.equal((store.getEvents(t.id).find((e) => e.id === c1.id) as AskEv).answered, true);
  assert.ok(store.getEvents(t.id).some((e) => e.kind === 'user' && /did not let this run on their Mac/.test(e.text)));
  const c2 = mc.askMacCard(t.id, 'Check macOS', { label: 'Command', command: 'sw_vers', where: 'mac' }, true);
  assert.equal(mc.macAuto('ann').on, false);
  const r = await reply(t.id, 'mac-always', c2.id);
  assert.deepEqual(r.body, { mac: 'queued' }, 'the Mac is offline: it waits');
  assert.equal(mc.macAuto('ann').on, true);
  assert.equal(mc.macAuto('bob').on, false);
  mc.setMacAuto('ann', false);
});

test('An agent never answers its own Mac or move card: not through api, not with Always', async () => {
  const mc = await import('./macchannel.ts');
  fs.writeFileSync(path.join(data, 'mac.json'), JSON.stringify({ macs: { ann: { id: 'nMac', name: 'anns-mac', pairedAt: 1 } }, pending: {} }));
  const t = work('Agent on the Mac');
  // The task's own agent (multiplayer actor) and the single-user form (actor system, via the task): both are the agent.
  const agents = [
    { person: 'ann', actor: { kind: 'agent' as const, taskId: t.id, person: 'ann' }, via: t.id },
    { person: 'ann', actor: { kind: 'person' as const, person: 'ann' }, via: t.id },
  ];
  const self = (picked: string, askId: string, ctx: (typeof agents)[number]) =>
    callApi(ctx as never, 'POST', resolveSelfPath('/api/tasks/self/reply', t.id), { text: picked, askId, mode: 'continue' });
  const macCard = mc.askMacCard(t.id, 'Check macOS', { label: 'Command', command: 'sw_vers', where: 'mac' }, true);
  assert.equal((await post(t.id, 'place', { place: 'my-mac' }, agents[0])).status, 202);
  const moveCard = cards(t.id).find((x) => x.proposal?.kind === 'move')!;
  for (const ctx of agents) {
    for (const [picked, card] of [['mac-run', macCard], ['mac-always', macCard], ['move', moveCard], ['move-always', moveCard]] as const) {
      assert.equal((await self(picked, card.id, ctx)).status, 403, `${picked} by the agent`);
    }
  }
  assert.equal(mc.macAuto('ann').on, false, 'Always stays off');
  assert.equal(store.getTask(t.id)?.place, undefined, 'not moved');
  assert.ok(!(store.getEvents(t.id).find((e) => e.id === macCard.id) as AskEv).answered, 'the Mac card stays open');
  assert.ok(!(store.getEvents(t.id).find((e) => e.id === moveCard.id) as AskEv).answered, 'the move card stays open');
  // The owner's own click still works.
  assert.equal((await reply(t.id, 'mac-run', macCard.id)).status, 200);
  assert.equal(mc.macAuto('ann').on, false);
  patchAnswered(t.id, moveCard.id);
});

test('Move to the Mac: a card while the setting is off, at once (and logged) while it is on', async () => {
  const mc = await import('./macchannel.ts');
  fs.writeFileSync(path.join(data, 'mac.json'), JSON.stringify({ macs: { ann: { id: 'nMac', name: 'anns-mac', pairedAt: 1 } }, pending: {} }));
  const t = work('Needs the Mac');
  const agentCtx = { person: 'ann', actor: { kind: 'agent' as const, taskId: t.id, person: 'ann' } };
  const a = await post(t.id, 'place', { place: 'my-mac' }, agentCtx);
  assert.equal(a.status, 202);
  assert.equal(store.getTask(t.id)?.place, undefined, 'not moved yet');
  const card = cards(t.id).find((x) => x.proposal?.kind === 'move')!;
  assert.ok(card.options.some((o) => o.reply === 'move-always'));
  patchAnswered(t.id, card.id);
  mc.setMacAuto('ann', true);
  const b = await post(t.id, 'place', { place: 'my-mac' }, agentCtx);
  assert.equal(b.status, 200);
  assert.equal(store.getTask(t.id)?.place, 'my-mac');
  assert.match(mc.macLog('ann')[0].command, /move the task to/);
  // An agent of another person's task never moves Ann's task without the card.
  const t2 = work('Ann again');
  const bobAgent = { person: 'bob', actor: { kind: 'agent' as const, taskId: 'x', person: 'bob' } };
  assert.notEqual((await post(t2.id, 'place', { place: 'my-mac' }, bobAgent)).status, 200);
  assert.equal(store.getTask(t2.id)?.place, undefined);
  mc.setMacAuto('ann', false);
});

const patchAnswered = (taskId: string, id: string) => store.patchEvent(taskId, id, { answered: true });

test('an edit keeps the branch it was made on: a shared checkout switched later is no collision', () => {
  const a = work('Stamp A');
  edit(a.id, path.join(repo, 'src/one.ts'));
  fs.writeFileSync(path.join(repo, '.git', 'HEAD'), 'ref: refs/heads/other\n');
  try {
    const b = work('Stamp B');
    edit(b.id, path.join(repo, 'src/two.ts'));
    const ia = s.workInfo(a);
    const ib = s.workInfo(b);
    assert.equal(ia.edits[0].branch, 'main');
    assert.equal(ib.edits[0].branch, 'other');
    assert.equal(s.findConflicts([ia, ib]).length, 0);
  } finally {
    fs.writeFileSync(path.join(repo, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  }
});

test('an edit from before the branch stamp has no branch: no collision through the checkout\'s branch now', () => {
  const old = { id: 'old', at: 1, kind: 'tool' as const, name: 'Edit', summary: '', input: '', file: path.join(repo, 'src/w.ts') };
  const now = { id: 'now', at: 2, kind: 'tool' as const, name: 'Edit', summary: '', input: '', file: path.join(repo, 'src/v.ts'), branch: 'main' };
  const a = s.workInfo({ id: 'a', title: 'A', cwd: repo }, [old]);
  const b = s.workInfo({ id: 'b', title: 'B', cwd: repo }, [now]);
  assert.equal(a.edits[0].branch, null);
  assert.equal(s.findConflicts([a, b]).length, 0);
  // The same file is no collision either: without a branch nothing says it is one work stream.
  const c = s.workInfo({ id: 'c', title: 'C', cwd: repo }, [{ ...now, file: path.join(repo, 'src/w.ts') }]);
  assert.equal(s.findConflicts([a, c]).length, 0);
});

test('the WhatsApp chat never gets a merge card', () => {
  const chat = work('Chat');
  store.updateTask(chat.id, { channel: 'whatsapp', status: 'working' });
  const other = work('Other');
  store.updateTask(other.id, { status: 'working' });
  edit(chat.id, path.join(wt, 'src/chat.ts'));
  edit(other.id, path.join(wt, 'src/chat.ts'));
  s.checkCollisions(Date.now() + 10 * 86_400_000);
  for (const t of [chat, other]) assert.equal(store.getEvents(t.id).some((e) => e.kind === 'ask' && e.proposal?.kind === 'merge' && (e.proposal.other === chat.id || e.proposal.other === other.id)), false);
});

test('two tasks on their own branches that change the same hub file get no card; an open card of an older rule closes', () => {
  for (const t of store.listTasks()) if (t.status !== 'archived') store.updateTask(t.id, { status: 'archived', busy: false });
  const git = path.join(repo, '.git');
  fs.mkdirSync(path.join(git, 'worktrees', 'inbox'), { recursive: true });
  const wt2 = path.join(annHome, 'repo-inbox');
  fs.mkdirSync(path.join(wt2, 'web'), { recursive: true });
  fs.writeFileSync(path.join(wt2, '.git'), `gitdir: ${path.join(git, 'worktrees', 'inbox')}\n`);
  fs.writeFileSync(path.join(git, 'worktrees', 'inbox', 'HEAD'), 'ref: refs/heads/inbox\n');
  fs.writeFileSync(path.join(git, 'worktrees', 'inbox', 'commondir'), '../..\n');
  fs.mkdirSync(path.join(wt, 'web'), { recursive: true });
  const chrome = work('Chrome bridge', wt);
  const inbox = work('Inbox mockups', wt2);
  store.updateTask(chrome.id, { status: 'working', busy: true });
  store.updateTask(inbox.id, { createdAt: Date.now() - 60_000, status: 'working', busy: true });
  edit(chrome.id, path.join(wt, 'web/App.tsx'));
  edit(inbox.id, path.join(wt2, 'web/App.tsx'));
  // A card an older rule put up (same file only).
  store.addEvent(chrome.id, { kind: 'ask', question: 'Merge with “Inbox mockups”?', options: [], links: [], commands: [], proposal: { kind: 'merge', other: inbox.id } });
  assert.equal(s.checkCollisions(Date.now() + 30 * 86_400_000), 0);
  const [card] = cards(chrome.id);
  assert.equal(card.answered, true);
  assert.equal(card.closed, s.STALE_MERGE);
  assert.equal(cards(inbox.id).length, 0);
  store.updateTask(chrome.id, { status: 'archived', busy: false });
  store.updateTask(inbox.id, { status: 'archived', busy: false });
});

test('candidates: only tasks that could make or close a card are read; the same conflicts as reading all', () => {
  type Task = import('./store.ts').Task;
  const day = 86_400_000;
  const now = 100 * day;
  const t = (id: string, extra: Partial<Task> = {}) => ({ id, title: id, cwd: '/w', status: 'input', busy: false, ...extra }) as Task;
  const edit = (branch: string, at: number) => ({ repo: '/r/.git', branch, file: 'x.ts', at });
  const infos: Record<string, import('./streams.ts').WorkInfo> = {
    a: { id: 'a', title: 'a', edits: [edit('feat', now)] },
    b: { id: 'b', title: 'b', edits: [edit('feat', now - day)] },
    old: { id: 'old', title: 'old', edits: [edit('feat', now - 40 * day)] },
    p: { id: 'p', title: 'p', edits: [edit('other', now - 50 * day)] },
    q: { id: 'q', title: 'q', edits: [edit('other', now - 50 * day)] },
  };
  const last: Record<string, number> = { a: now, b: now - day, old: now - 40 * day, p: now - 50 * day, q: now - 50 * day };
  const mine = [t('a', { status: 'working', busy: true }), t('b'), t('old'), t('p'), t('q')];
  const read: string[] = [];
  const info = (x: Task) => (read.push(x.id), infos[x.id]);
  const merge = (other: string) => [{ id: 'm', at: 1, kind: 'ask' as const, question: '', options: [], links: [], commands: [], proposal: { kind: 'merge' as const, other } }];
  const out = s.candidates(mine, info, (id) => last[id], (id) => (id === 'p' ? merge('q') : []));
  assert.deepEqual(out.map((w) => w.id), ['a', 'b', 'p', 'q'], '"old" has nothing near a working task’s edits and no card: not read');
  assert.deepEqual(read.sort(), ['a', 'b', 'p', 'q']);
  assert.deepEqual(s.findConflicts(out), s.findConflicts(Object.values(infos)), 'the same pairs as when every task is read');
  // Nothing works and no card is open: nothing is read.
  read.length = 0;
  assert.deepEqual(s.candidates(mine.map((x) => ({ ...x, busy: false, status: 'input' as const })), info, (id) => last[id], () => []), []);
  assert.deepEqual(read, []);
});

test('candidates: a task not read this time (null) waits for the next check; working tasks and open cards are always read', () => {
  type Task = import('./store.ts').Task;
  const t = (id: string, extra: Partial<Task> = {}) => ({ id, title: id, cwd: '/w', status: 'input', busy: false, ...extra }) as Task;
  const w = (id: string) => ({ id, title: id, edits: [{ repo: '/r/.git', branch: 'feat', file: 'x.ts', at: 10 }] });
  const musts: string[] = [];
  const out = s.candidates(
    [t('a', { busy: true, status: 'working' }), t('b'), t('p'), t('q')],
    (x, must) => (must ? (musts.push(x.id), w(x.id)) : null),
    () => 10,
    (id) => (id === 'p' ? [{ id: 'm', at: 1, kind: 'ask' as const, question: '', options: [], links: [], commands: [], proposal: { kind: 'merge' as const, other: 'q' } }] : []),
  );
  assert.deepEqual(out.map((x) => x.id), ['a', 'p', 'q']);
  assert.deepEqual(musts.sort(), ['a', 'p', 'q']);
});

test('cachedWorkInfo: a task’s chat is read again only after it changed (or after an hour)', () => {
  const t = store.createTask({ prompt: 'p', cwd: repo, model: 'm' });
  let made = 0;
  const make = () => (made++, { id: t.id, title: t.title, edits: [] });
  const now = Date.now();
  s.cachedWorkInfo(t, now, make);
  s.cachedWorkInfo(t, now + 1000, make);
  assert.equal(made, 1);
  const ev = store.addEvent(t.id, { kind: 'tool', name: 'Edit', summary: '', input: '{}' });
  s.cachedWorkInfo(t, now + 2000, make);
  assert.equal(made, 2, 'a new event');
  store.patchEvent(t.id, ev.id, { result: 'ok' });
  s.cachedWorkInfo(t, now + 3000, make);
  assert.equal(made, 3, 'a patch');
  s.cachedWorkInfo(t, now + 3000 + 3600_000, make);
  assert.equal(made, 4, 'after an hour');
});

// Side chats (the side-chats note) are chats of their main task: a tab, in the same folder, on the same branch. They are
// one work stream with it, never a pair of their own, and their collisions with other tasks are their main task's.
const sideChat = (main: { id: string }, title: string) => store.createTask({ prompt: `Do: ${title}`, cwd: wt, model: 'opus', title, owner: 'ann', sideOf: main.id });

test('side chats: no merge card with their own task or with each other; an open one from before closes by itself', () => {
  for (const t of store.listTasks()) if (t.status !== 'archived') store.updateTask(t.id, { status: 'archived', busy: false });
  const main = work('Plans page', wt);
  const tests = sideChat(main, 'Plans tests');
  const docs = sideChat(main, 'Plans docs');
  store.updateTask(tests.id, { status: 'working', busy: true });
  for (const t of [main, tests, docs]) edit(t.id, path.join(wt, 'src/plans.ts'));
  // A card an older rule put into a side chat, about its own task.
  store.addEvent(docs.id, { kind: 'ask', question: 'Merge with “Plans page”?', options: [], links: [], commands: [], proposal: { kind: 'merge', other: main.id } });
  assert.equal(s.checkCollisions(Date.now() + 40 * 86_400_000), 0);
  assert.deepEqual(cards(main.id), []);
  assert.deepEqual(cards(tests.id), []);
  const [old] = cards(docs.id);
  assert.equal(old.answered, true);
  assert.equal(old.closed, s.SAME_TASK_MERGE);
  for (const t of [main, tests, docs]) assert.equal(statuses(t.id).some((x) => x.startsWith('Same work stream')), false, t.title);
});

test("a side chat's collision with another task is its main task's: one card, in the newer main task, while only the side chat works", () => {
  const main = store.listTasks().find((x) => x.title === 'Plans page')!;
  const tests = store.listTasks().find((x) => x.title === 'Plans tests')!;
  const other = work('Checkout flow', wt);
  store.updateTask(other.id, { createdAt: main.createdAt - 60_000 });
  edit(other.id, path.join(wt, 'src/plans.ts'));
  // Only the side chat works (a new task starts as working).
  for (const t of [main, other, ...store.listTasks().filter((x) => x.sideOf === main.id && x.id !== tests.id)]) store.updateTask(t.id, { status: 'input', busy: false });
  store.updateTask(tests.id, { status: 'working', busy: true });
  assert.equal(s.checkCollisions(Date.now() + 41 * 86_400_000), 1);
  const [card] = cards(main.id);
  assert.equal(card.question, 'Merge with “Checkout flow”?');
  assert.deepEqual(card.proposal, { kind: 'merge', other: other.id });
  assert.match(card.context ?? '', /is archived with its side chats \(an agent at work in one stops\)/, 'the card says the side chats go with it');
  for (const t of [tests, other, ...store.listTasks().filter((x) => x.sideOf === main.id)]) assert.deepEqual(cards(t.id).filter((x) => !x.answered), [], `no open card in ${t.title}`);
  assert.match(statuses(other.id).at(-1) ?? '', /Same work stream as “Plans page”\?/);
  // The card stays while the pair holds, also when no chat of the task works any more.
  store.updateTask(tests.id, { status: 'input', busy: false });
  store.updateTask(other.id, { status: 'working', busy: true });
  assert.equal(s.checkCollisions(Date.now() + 41 * 86_400_000 + 11 * 60_000), 0);
  assert.equal(cards(main.id)[0].answered, undefined, 'still open');
  store.updateTask(other.id, { status: 'input', busy: false });
});

test('Merge: the open side chats go with the task (their agents stop), the handover names them and their files; Unarchive brings them back', async () => {
  const main = store.listTasks().find((x) => x.title === 'Plans page')!;
  const other = store.listTasks().find((x) => x.title === 'Checkout flow')!;
  const sides = store.listTasks().filter((x) => x.sideOf === main.id);
  assert.equal(sides.length, 2);
  // A side chat closed before (its tab's ×) stays archived as it was.
  const closed = sideChat(main, 'Plans copy');
  store.updateTask(closed.id, { status: 'archived' });
  store.addEvent(closed.id, { kind: 'ask', question: 'Old copy question?', options: [{ label: 'Yes' }], links: [], commands: [] });
  edit(sides[0].id, path.join(wt, 'src/plans-tests.ts'));
  store.addEvent(sides[1].id, { kind: 'ask', question: 'Which docs site?', options: [{ label: 'Wiki' }, { label: 'Repo' }], links: [], commands: [] });
  const card = cards(main.id)[0];
  const r = await reply(main.id, 'merge', card.id);
  assert.equal(r.status, 200);
  assert.equal(r.body.mergedInto, other.id);
  assert.equal(store.getTask(main.id)?.status, 'archived');
  for (const x of sides) assert.equal(store.getTask(x.id)?.status, 'archived', `${x.title} goes with its task`);
  const handover = await until('the handover reaches the other task', () => store.getEvents(other.id).find((e) => e.kind === 'user' && e.by === 'system' && e.text.includes('Plans page')));
  assert.ok(handover.kind === 'user');
  for (const part of ['Its side chats (read one with api GET /api/tasks/<id>/events)', `“Plans tests” (${sides.find((x) => x.title === 'Plans tests')!.id})`, `“Plans docs”`, `“Plans copy” (${closed.id})`, 'src/plans-tests.ts', `(side chat “${sides[1].title}”) Which docs site?`]) {
    assert.ok(handover.text.includes(part), `handover has "${part}"`);
  }
  assert.equal(handover.text.includes('Old copy question?'), false, 'a side chat closed before hands over no open question');
  const back = await taskAction(main.id, 'unarchive');
  assert.equal(back.status, 200);
  for (const x of sides) assert.notEqual(store.getTask(x.id)?.status, 'archived', `${x.title} comes back with its task`);
  assert.equal(store.getTask(closed.id)?.status, 'archived', 'a side chat closed before the merge stays closed');
});

test('candidates: a task and its side chats are read together, when one of them works or has an open card', () => {
  type Task = import('./store.ts').Task;
  const t = (id: string, extra: Partial<Task> = {}) => ({ id, title: id, cwd: '/w', status: 'input', busy: false, ...extra }) as Task;
  const w = (id: string) => ({ id, title: id, edits: [{ repo: '/r/.git', branch: 'feat', file: 'x.ts', at: 10 }] });
  const read = (mine: Task[], cardIn?: [string, string]) => {
    const musts: string[] = [];
    s.candidates(mine, (x, must) => (must ? (musts.push(x.id), w(x.id)) : null), () => 10, (id) =>
      cardIn && id === cardIn[0] ? [{ id: 'm', at: 1, kind: 'ask' as const, question: '', options: [], links: [], commands: [], proposal: { kind: 'merge' as const, other: cardIn[1] } }] : [],
    );
    return musts.sort();
  };
  // A side chat works: its main task and the other side chat are read too, not the unrelated task.
  assert.deepEqual(read([t('m'), t('s1', { sideOf: 'm', busy: true, status: 'working' }), t('s2', { sideOf: 'm' }), t('x')]), ['m', 's1', 's2']);
  // The main task works: its side chats are read.
  assert.deepEqual(read([t('m', { busy: true }), t('s1', { sideOf: 'm' }), t('x')]), ['m', 's1']);
  // An open card in the main task about x: both tasks with all their chats (the card may come from a side chat).
  assert.deepEqual(read([t('m'), t('s1', { sideOf: 'm' }), t('x'), t('xs', { sideOf: 'x' }), t('y')], ['m', 'x']), ['m', 's1', 'x', 'xs']);
  // A side chat whose main task is not open stands for itself (also next to another side chat of that task).
  assert.deepEqual(read([t('s1', { sideOf: 'gone', busy: true }), t('s2', { sideOf: 'gone' }), t('x')]), ['s1']);
});

test('onMainTasks: side chats count for their main task; a pair within one task goes, the first conflict of a pair stays', () => {
  const c = (a: string, b: string, reason = `${a}-${b}`) => ({ a, b, reason, files: [] });
  const mainOf = (id: string) => ({ s1: 'm', s2: 'm', xs: 'x' })[id] ?? id;
  assert.deepEqual(s.onMainTasks([c('m', 's1'), c('s1', 's2'), c('s1', 'x'), c('m', 'x'), c('s2', 'xs'), c('y', 'z')], mainOf), [
    { a: 'm', b: 'x', reason: 's1-x', files: [] },
    { a: 'y', b: 'z', reason: 'y-z', files: [] },
  ]);
});

test('a merge card on a task waits while one of its side chats works, Needs you once all its chats stopped; other cards count by their own chat', () => {
  const main = work('Waiting card', wt);
  const side = sideChat(main, 'Waiting card tests');
  for (const t of [main, side]) store.updateTask(t.id, { status: 'input', busy: false });
  store.addEvent(main.id, { kind: 'ask', question: 'Merge with “Other”?', options: [{ label: 'Merge', reply: 'merge' }, { label: 'Keep separate', reply: 'keep' }], links: [], commands: [], proposal: { kind: 'merge', other: 'none' } });
  store.syncAsking(main.id);
  assert.equal(store.getTask(main.id)!.asking, true, 'nothing works: the card waits for the person');
  store.updateTask(side.id, { status: 'working', busy: true });
  assert.equal(store.getTask(main.id)!.asking, false, 'its side chat works: the suggestion waits, the row stays in Working');
  store.updateTask(side.id, { status: 'input', busy: false });
  assert.equal(store.getTask(main.id)!.asking, true, 'all its chats stopped: now it needs the person');
  // Other suggestions are about their own chat and count by it, as before: a split card in the side chat needs the
  // person once that chat stopped, also while the main chat works.
  store.addEvent(side.id, { kind: 'ask', question: 'Split “Docs” into its own task?', options: [{ label: 'Split', reply: 'split' }, { label: 'Keep together', reply: 'together' }], links: [], commands: [], proposal: { kind: 'split', title: 'Docs', brief: 'b' } });
  store.syncAsking(side.id);
  store.updateTask(main.id, { status: 'working', busy: true });
  assert.equal(store.getTask(side.id)!.asking, true);
  store.updateTask(main.id, { status: 'input', busy: false });
  // A question (not a suggestion) needs the person at once, whoever works.
  const q = sideChat(main, 'Waiting card question');
  store.updateTask(q.id, { status: 'input', busy: false });
  store.addEvent(q.id, { kind: 'ask', question: 'Which port?', options: [{ label: '3000' }], links: [], commands: [] });
  store.updateTask(main.id, { status: 'working', busy: true });
  assert.equal(store.getTask(q.id)!.asking, true);
  for (const t of [main, side, q]) store.updateTask(t.id, { status: 'archived', busy: false });
});

test('a side chat that stops leaves a reminder of its task as it is; one deleted while it works lets the merge card count', () => {
  const main = work('Waiting card later', wt);
  const side = sideChat(main, 'Waiting card later tests');
  for (const t of [main, side]) store.updateTask(t.id, { status: 'input', busy: false });
  store.addEvent(main.id, { kind: 'ask', question: 'Merge with “Other”?', options: [{ label: 'Merge', reply: 'merge' }, { label: 'Keep separate', reply: 'keep' }], links: [], commands: [], proposal: { kind: 'merge', other: 'none' } });
  store.syncAsking(main.id);
  // The person puts the task away with the card open, with a follow-up for its agent.
  const at = Date.now() + 3600_000;
  store.updateTask(main.id, { remindAt: at, remindThen: { reply: 'Look at the deploy again' } });
  store.updateTask(side.id, { status: 'working', busy: true });
  assert.equal(store.getTask(main.id)!.asking, false);
  store.updateTask(side.id, { status: 'input', busy: false });
  const after = store.getTask(main.id)!;
  assert.equal(after.asking, true, 'the card counts again');
  assert.equal(after.remindAt, at, 'no card opened: the reminder stays');
  assert.deepEqual(after.remindThen, { reply: 'Look at the deploy again' });
  store.updateTask(main.id, { remindAt: null });
  // A chat put away while its agent still stops (busy until its run ends) no longer holds the card.
  const other = sideChat(main, 'Waiting card later docs');
  store.updateTask(other.id, { status: 'working', busy: true });
  assert.equal(store.getTask(main.id)!.asking, false);
  store.updateTask(other.id, { status: 'archived' });
  assert.equal(store.getTask(main.id)!.asking, true, 'an archived chat does not work for its task');
  store.updateTask(side.id, { status: 'working', busy: true });
  assert.equal(store.getTask(main.id)!.asking, false);
  store.deleteTask(side.id);
  assert.equal(store.getTask(main.id)!.asking, true, 'its last working chat is gone');
  store.updateTask(main.id, { status: 'archived', busy: false });
});

test('the handover names the newest side chats first', () => {
  const main = work('Many chats', wt);
  for (let i = 1; i <= 10; i++) sideChat(main, `Chat ${i}`);
  const text = s.handover(store.getTask(main.id)!);
  const line = text.split('\n').find((l) => l.startsWith('- Its side chats'))!;
  assert.match(line, /“Chat 10”.*“Chat 3” \(\w+\) and 2 older$/);
  assert.equal(line.includes('“Chat 2”') || line.includes('“Chat 1”'), false);
  for (const t of store.listTasks().filter((x) => x.id === main.id || x.sideOf === main.id)) store.updateTask(t.id, { status: 'archived', busy: false });
});

test('side chats and older cards: Keep separate said in a side chat holds for its task; a card that moves closes as moved', async () => {
  for (const t of store.listTasks()) if (t.status !== 'archived') store.updateTask(t.id, { status: 'archived', busy: false });
  const other = work('Billing export', wt);
  const main = work('Billing page', wt);
  store.updateTask(other.id, { createdAt: main.createdAt - 60_000 });
  const side = sideChat(main, 'Billing tests');
  for (const t of [other, main]) store.updateTask(t.id, { status: 'input', busy: false });
  store.updateTask(side.id, { status: 'working', busy: true });
  for (const t of [other, side]) edit(t.id, path.join(wt, 'src/billing.ts'));
  // A card of before, in the side chat, about the other task: "Keep separate".
  const kept = store.addEvent(side.id, { kind: 'ask', question: 'Merge with “Billing export”?', options: [{ label: 'Merge', reply: 'merge' }, { label: 'Keep separate', reply: 'keep' }], links: [], commands: [], proposal: { kind: 'merge', other: other.id } });
  assert.equal((await reply(side.id, 'keep', kept.id)).status, 200);
  assert.equal(s.checkCollisions(Date.now() + 50 * 86_400_000), 0, 'kept: no card for the task either');
  assert.deepEqual(cards(main.id), []);
  // Another pair: a card of before in the side chat, still open, moves to the task itself.
  const other2 = work('Billing emails', wt);
  store.updateTask(other2.id, { createdAt: main.createdAt - 120_000, status: 'input', busy: false });
  edit(other2.id, path.join(wt, 'src/billing.ts'));
  const old = store.addEvent(side.id, { kind: 'ask', question: 'Merge with “Billing emails”?', options: [{ label: 'Merge', reply: 'merge' }, { label: 'Keep separate', reply: 'keep' }], links: [], commands: [], proposal: { kind: 'merge', other: other2.id } });
  assert.equal(s.checkCollisions(Date.now() + 51 * 86_400_000), 1);
  const was = store.getEvents(side.id).find((e) => e.id === old.id) as AskEv;
  assert.equal(was.closed, s.MOVED_MERGE, 'the old card says where the question went');
  assert.deepEqual(cards(main.id).map((c) => [c.question, c.proposal]), [['Merge with “Billing emails”?', { kind: 'merge', other: other2.id }]]);
  for (const t of [other, main, side, other2]) store.updateTask(t.id, { status: 'archived', busy: false });
});

test('a side chat of an archived task gets no merge card (it shows in no list)', () => {
  const main = work('Archived main', wt);
  const side = sideChat(main, 'Archived main tests');
  const other = work('Next to it', wt);
  store.updateTask(main.id, { status: 'archived', busy: false });
  store.updateTask(side.id, { status: 'working', busy: true });
  store.updateTask(other.id, { createdAt: side.createdAt - 60_000, status: 'input', busy: false });
  for (const t of [side, other]) edit(t.id, path.join(wt, 'src/next.ts'));
  assert.equal(s.checkCollisions(Date.now() + 52 * 86_400_000), 0);
  assert.deepEqual(cards(side.id), []);
  for (const t of [side, other]) store.updateTask(t.id, { status: 'archived', busy: false });
});

// Before this change Merge left a task's side chats open, and the check then put "Merge with <the task it went
// into>?" into them: such a card closes by itself, so the side chat stops needing the person (the phone apps list it).
test('an open merge card of before in a side chat of an archived task closes by itself', () => {
  const main = work('Merged before', wt);
  const side = sideChat(main, 'Merged before tests');
  const into = work('Took it over', wt);
  store.updateTask(main.id, { status: 'archived', busy: false });
  store.updateTask(side.id, { status: 'input', busy: false });
  store.updateTask(into.id, { status: 'working', busy: true });
  store.addEvent(side.id, { kind: 'ask', question: 'Merge with “Took it over”?', options: [{ label: 'Merge', reply: 'merge' }, { label: 'Keep separate', reply: 'keep' }], links: [], commands: [], proposal: { kind: 'merge', other: into.id } });
  store.syncAsking(side.id);
  assert.equal(store.getTask(side.id)!.asking, true);
  s.checkCollisions(Date.now() + 53 * 86_400_000);
  const [old] = cards(side.id);
  assert.equal(old.answered, true);
  assert.equal(old.closed, s.STALE_MERGE);
  assert.equal(store.getTask(side.id)!.asking, false, 'it no longer needs the person');
  for (const t of [side, into]) store.updateTask(t.id, { status: 'archived', busy: false });
});

test('candidates: an open card in a side chat reads both tasks with all their chats', () => {
  type Task = import('./store.ts').Task;
  const t = (id: string, extra: Partial<Task> = {}) => ({ id, title: id, cwd: '/w', status: 'input', busy: false, ...extra }) as Task;
  const w = (id: string) => ({ id, title: id, edits: [{ repo: '/r/.git', branch: 'feat', file: 'x.ts', at: 10 }] });
  const musts: string[] = [];
  s.candidates([t('m'), t('s1', { sideOf: 'm' }), t('x'), t('xs', { sideOf: 'x' }), t('y')], (x, must) => (must ? (musts.push(x.id), w(x.id)) : null), () => 10, (id) =>
    id === 's1' ? [{ id: 'c', at: 1, kind: 'ask' as const, question: '', options: [], links: [], commands: [], proposal: { kind: 'merge' as const, other: 'xs' } }] : [],
  );
  assert.deepEqual(musts.sort(), ['m', 's1', 'x', 'xs']);
});
