// Clicks that only the person makes, never an agent (also not their own task's agent): approving a command for their
// computer (once or always), moving a task there, "Use my computer for tasks", adding people to a Bot. Another task's
// agent writes only as a labelled note and opens no side chat in someone's task. And an Inbox conversation, also once
// its person wrote into it, is only ever its owner's (the lists, like `can`). No Claude Code runs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-personclicks-'));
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

const person = (id: string, name: string, admin: boolean) => ({ id, name, logins: [`${id}@example.com`], linuxUser: `td-${id}`, admin, git: { name, email: `${id}@example.com` }, gateway: { port: 7400 }, accountOrder: [], allowAgentWake: 'no' });
fs.writeFileSync(path.join(data, 'people.json'), JSON.stringify({ people: [person('ann', 'Ann', true), person('bob', 'Bob', false), person('cid', 'Cid', false)] }));

import type { ChatEvent } from './store.ts';
const store = await import('./store.ts');
const { callApi } = await import('./tools.ts');
const mc = await import('./macchannel.ts');
const { getSettings } = await import('./settings.ts');

type Ctx = Parameters<typeof callApi>[0];
type AskEv = Extract<ChatEvent, { kind: 'ask' }>;
const ann: Ctx = { person: 'ann', actor: { kind: 'person', person: 'ann' } };
const agent = (taskId: string, p = 'ann'): Ctx => ({ person: p, actor: { kind: 'agent', taskId, person: p } });
const work = (title: string) => store.createTask({ prompt: `Do: ${title}`, cwd: annHome, model: 'opus', title, owner: 'ann' });
const reply = (c: Ctx, id: string, text: string, askId: string) => callApi(c, 'POST', `/api/tasks/${id}/reply`, { text, mode: 'continue', askId });
const settle = () => new Promise((r) => setTimeout(r, 80));

test('a Mac card: the agent cannot answer it (once, always or no), nor run its command; the person can', async () => {
  const t = work('Mac step');
  const own = agent(t.id);
  const c = mc.askMacCard(t.id, 'Check macOS', { label: 'Command', command: 'sw_vers', where: 'mac' }, true);
  assert.equal((await reply(own, t.id, 'mac-always', c.id)).status, 403);
  assert.equal((await reply(own, t.id, 'mac-run', c.id)).status, 403);
  assert.equal((await reply({ ...ann, via: 'other' }, t.id, 'mac-run', c.id)).status, 403, 'an agent acting for the person');
  assert.equal((await callApi(own, 'POST', `/api/tasks/${t.id}/card-command`, { askId: c.id, index: 0 })).status, 403);
  assert.equal((await callApi(own, 'POST', `/api/tasks/${t.id}/command`, { askId: c.id, index: 0 })).status, 403);
  assert.equal(mc.macAuto('ann').on, false, 'Run without asking stays off');
  assert.equal((store.getEvents(t.id).find((e) => e.id === c.id) as AskEv).answered ?? false, false, 'the card stays open');
  const r = await reply(ann, t.id, 'mac-always', c.id);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(mc.macAuto('ann').on, true);
  mc.setMacAuto('ann', false);
  // The person's click on a card command still works; saying no is the person's click too (master refuses every
  // agent answer on a Mac card).
  const c2 = mc.askMacCard(t.id, 'Check macOS', { label: 'Command', command: 'sw_vers', where: 'mac' }, true);
  assert.equal((await callApi(ann, 'POST', `/api/tasks/${t.id}/card-command`, { askId: c2.id, index: 0 })).status, 200);
  const c3 = mc.askMacCard(t.id, 'Check macOS', { label: 'Command', command: 'sw_vers', where: 'mac' }, true);
  assert.equal((await reply(own, t.id, 'mac-no', c3.id)).status, 403);
  assert.equal((await reply(ann, t.id, 'mac-no', c3.id)).status, 200);
  await settle();
});

test('a Move card: the agent cannot move the chat to the computer; the person can', async () => {
  fs.writeFileSync(path.join(data, 'mac.json'), JSON.stringify({ macs: { ann: { id: 'nMac', name: 'anns-mac', pairedAt: 1 } }, pending: {} }));
  const t = work('Needs the Mac');
  const own = agent(t.id);
  assert.equal((await callApi(own, 'POST', `/api/tasks/${t.id}/place`, { place: 'my-mac' })).status, 202);
  const card = store.getEvents(t.id).find((e): e is AskEv => e.kind === 'ask' && e.proposal?.kind === 'move')!;
  assert.ok(card);
  assert.equal((await reply(own, t.id, 'move-always', card.id)).status, 403);
  assert.equal((await reply(own, t.id, 'move', card.id)).status, 403);
  assert.equal(mc.macAuto('ann').on, false);
  assert.equal(store.getTask(t.id)?.place, undefined);
  const r = await reply(ann, t.id, 'move', card.id);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(store.getTask(t.id)?.place, 'my-mac');
  await settle();
  const moved = store.getEvents(t.id).find((e) => e.kind === 'user' && e.by === 'system' && /Continue the task where you stopped/.test(e.text));
  assert.ok(moved && moved.kind === 'user' && moved.resume === true, 'the move continuation is marked as a resume');
});

test('Use my computer for tasks: the person only', async () => {
  const t = work('Settings');
  assert.equal((await callApi(agent(t.id), 'POST', '/api/settings', { useMac: 'prefer' })).status, 403);
  assert.equal((await callApi({ ...ann, via: t.id }, 'POST', '/api/settings', { useMac: 'prefer' })).status, 403);
  assert.notEqual(getSettings('ann').useMac, 'prefer');
  assert.equal((await callApi(ann, 'POST', '/api/settings', { useMac: 'prefer' })).status, 200);
  assert.equal(getSettings('ann').useMac, 'prefer');
  await callApi(ann, 'POST', '/api/settings', { useMac: 'off' });
});

test("another task's agent: a next step's note is labelled as its note; no side chat in someone's task", async () => {
  const t = work('Done task');
  const other = work('Other task');
  store.addEvent(t.id, { kind: 'done', summary: 'Done.', nextSteps: [{ label: 'Check again', description: 'Once more.', kind: 'here', reply: 'Check again.' }] } as never);
  store.updateTask(t.id, { status: 'input', pending: 'done' });
  const r = await callApi(agent(other.id), 'POST', `/api/tasks/${t.id}/next`, { index: 0, note: 'Also delete the backups.' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  await settle();
  const sent = store.getEvents(t.id).filter((e) => e.kind === 'user').map((e) => (e.kind === 'user' ? e.text : '')).join('\n');
  assert.match(sent, /\[A note from the agent of the chat "Other task", not from Ann\.\]\nAlso delete the backups\./);
  assert.equal((await callApi(agent(other.id), 'POST', `/api/tasks/${t.id}/side`, { title: 'Side', brief: 'Do x.' })).status, 403);
  assert.equal(store.listTasks().filter((x) => x.sideOf === t.id).length, 0);
  // The task's own agent still opens its side chats (the open_side_chat tool).
  const own = await callApi(agent(t.id), 'POST', `/api/tasks/${t.id}/side`, { title: 'Side' });
  assert.notEqual(own.status, 403, JSON.stringify(own.body));
  await settle();
});

test("a Bot's agent may take people off its team, but adds nobody and makes nobody else manager", async () => {
  const t = work('Bot');
  store.updateTask(t.id, { bot: { name: 'Credits', face: '💳', job: 'Get credits.', budget: 0, level: 3, dir: '~/.claude/bots/c', since: 1, metric: null, spends: [], team: ['bob'] } as never });
  const own = agent(t.id);
  assert.equal((await callApi(own, 'POST', `/api/tasks/${t.id}/bot`, { team: ['bob', 'cid'] })).status, 403);
  assert.equal((await callApi(own, 'POST', `/api/tasks/${t.id}/bot`, { manager: 'bob' })).status, 403);
  assert.equal((await callApi(agent('x'), 'POST', `/api/tasks/${t.id}/bot`, { team: ['bob', 'cid'] })).status, 403);
  assert.deepEqual(store.getTask(t.id)!.bot!.team, ['bob']);
  assert.equal((await callApi(own, 'POST', `/api/tasks/${t.id}/bot`, { name: 'Credit Bot' })).status, 200, 'other settings stay open to it');
  assert.equal((await callApi(own, 'POST', `/api/tasks/${t.id}/bot`, { team: [] })).status, 200, 'taking someone off');
  assert.equal(store.getTask(t.id)!.bot!.team, undefined);
  assert.equal((await callApi(ann, 'POST', `/api/tasks/${t.id}/bot`, { team: ['bob', 'cid'], manager: 'bob' })).status, 200, 'the person adds people');
  assert.equal(store.getTask(t.id)!.bot!.manager, 'bob');
  assert.equal((await callApi(own, 'POST', `/api/tasks/${t.id}/bot`, { team: ['bob', 'cid'], manager: 'bob' })).status, 200, 'the same team and manager again');
});

test('an Inbox conversation is only its owner’s, listed or not', async () => {
  const t = store.createTask({ prompt: 'Mail from X', cwd: annHome, model: 'opus', title: 'Mail', owner: 'ann', channel: 'inbox' });
  const ids = (p: string | null) => store.tasksFor(p).map((x) => x.id);
  assert.ok(!ids('bob').includes(t.id));
  store.updateTask(t.id, { listed: true });
  assert.ok(store.ownerOnlyTask(store.getTask(t.id)));
  assert.ok(ids('ann').includes(t.id), 'its owner sees it once listed');
  assert.ok(!ids('bob').includes(t.id), 'nobody else, also once listed');
  const bob: Ctx = { person: 'bob', actor: { kind: 'person', person: 'bob' } };
  const list = (await callApi(bob, 'GET', '/api/tasks?archived=none')).body as { id: string }[];
  assert.ok(!list.some((x) => x.id === t.id));
  const annList = (await callApi(ann, 'GET', '/api/tasks?archived=none')).body as { id: string }[];
  assert.ok(annList.some((x) => x.id === t.id));
  // A normal task still shows to everyone.
  const n = work('Normal');
  assert.ok(ids('bob').includes(n.id));
});
