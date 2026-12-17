// A Bot's budget and level cards (proposeBudget, proposeLevel / answerProposal in routes/tasks.ts): approving needs the same
// right as Bot settings (the owner, or an admin of the server); others on the server, also its team, get 403 and the
// card stays open. Keeping what it has stays open to anyone who may answer the card. Approving an old card never
// lowers what the owner already raised by hand.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-botbudget-'));
const data = path.join(dir, 'data');
fs.mkdirSync(path.join(data, 'events'), { recursive: true });
process.env.TASKDESK_DATA = data;
process.env.HOME = dir;
process.env.TASKDESK_MOBILE = '0';
process.env.TASKDESK_CLAUDE = path.join(dir, 'no-claude');
process.env.TASKDESK_PEOPLE_HOME = path.join(dir, 'home');
const person = (id: string, name: string, admin: boolean) => ({ id, name, logins: [`${id}@example.com`], linuxUser: `td-${id}`, admin, git: { name, email: `${id}@example.com` }, gateway: { port: 7400 }, accountOrder: [], allowAgentWake: 'no' });
fs.writeFileSync(path.join(data, 'people.json'), JSON.stringify({ people: [person('ann', 'Ann', false), person('bob', 'Bob', false), person('eve', 'Eve', false)] }));

const store = await import('./store.ts');
const { callApi } = await import('./tools.ts');
const ctx = (p: string) => ({ person: p, actor: { kind: 'person' as const, person: p } });

test('budget card: a teammate or another person cannot approve; the owner can', async () => {
  const t = store.createTask({ prompt: 'x', cwd: dir, model: 'opus', owner: 'ann' });
  store.updateTask(t.id, { bot: { name: 'Ops', face: '🤖', job: 'j', budget: 5, level: 1, dir: '~/.claude/bots/o', since: 1, metric: null, spends: [], team: ['bob'], manager: 'bob' } as never });
  const agent = { person: 'ann', actor: { kind: 'agent' as const, taskId: t.id, person: 'ann' }, via: t.id };
  const up = await callApi(agent, 'POST', `/api/tasks/${t.id}/bot`, { budget: 500 });
  assert.equal(up.status, 200, JSON.stringify(up.body));
  const card = store.getEvents(t.id).find((e) => e.kind === 'ask' && e.proposal?.kind === 'budget')!;
  for (const p of ['bob', 'eve']) {
    const r = await callApi(ctx(p), 'POST', `/api/tasks/${t.id}/reply`, { text: 'budget-yes', askId: card.id });
    assert.equal(r.status, 403, `${p}: ${JSON.stringify(r.body)}`);
    assert.equal(store.getTask(t.id)!.bot!.budget, 5);
  }
  assert.notEqual((store.getEvents(t.id).find((e) => e.id === card.id) as { answered?: boolean }).answered, true, 'the card stays open');
  const ok = await callApi(ctx('ann'), 'POST', `/api/tasks/${t.id}/reply`, { text: 'budget-yes', askId: card.id });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(store.getTask(t.id)!.bot!.budget, 500);
});

test('level card: a teammate or another person cannot approve; an old card does not lower a level the owner raised by hand', async () => {
  const t = store.createTask({ prompt: 'x', cwd: dir, model: 'opus', owner: 'ann' });
  store.updateTask(t.id, { bot: { name: 'Ops', face: '🤖', job: 'j', budget: 5, level: 1, dir: '~/.claude/bots/o', since: 1, metric: null, spends: [], team: ['bob'], manager: 'bob' } as never });
  const agent = { person: 'ann', actor: { kind: 'agent' as const, taskId: t.id, person: 'ann' }, via: t.id };
  assert.equal((await callApi(agent, 'POST', `/api/tasks/${t.id}/bot`, { level: 2 })).status, 200);
  const card = () => store.getEvents(t.id).find((e) => e.kind === 'ask' && e.proposal?.kind === 'level') as { id: string; answered?: boolean };
  const approve = async (p: string) => (await callApi(ctx(p), 'POST', `/api/tasks/${t.id}/reply`, { text: 'level-yes', askId: card().id })).status;
  assert.deepEqual([await approve('bob'), await approve('eve')], [403, 403]);
  assert.equal(store.getTask(t.id)!.bot!.level, 1);
  assert.notEqual(card().answered, true, 'the card stays open');
  assert.equal((await callApi(ctx('ann'), 'POST', `/api/tasks/${t.id}/bot`, { level: 3 })).status, 200);
  assert.equal(await approve('ann'), 200);
  assert.equal(store.getTask(t.id)!.bot!.level, 3, 'the old level 2 card keeps the higher level');
});

test('approving an old budget card does not lower a budget the owner raised by hand', async () => {
  const t = store.createTask({ prompt: 'x', cwd: dir, model: 'opus', owner: 'ann' });
  store.updateTask(t.id, { bot: { name: 'Ops', face: 'x', job: 'j', budget: 5, level: 1, dir: '~/.claude/bots/o', since: 1, metric: null, spends: [] } as never });
  const agent = { person: 'ann', actor: { kind: 'agent' as const, taskId: t.id, person: 'ann' }, via: t.id };
  const up = await callApi(agent, 'POST', `/api/tasks/${t.id}/bot`, { budget: 100 });
  assert.equal(up.status, 200, JSON.stringify(up.body));
  const card = store.getEvents(t.id).find((e) => e.kind === 'ask' && e.proposal?.kind === 'budget')!;
  assert.equal(store.getTask(t.id)!.bot!.budget, 5, 'the agent card does not change it yet');
  const raised = await callApi(ctx('ann'), 'POST', `/api/tasks/${t.id}/bot`, { budget: 200 });
  assert.equal(raised.status, 200, JSON.stringify(raised.body));
  assert.equal(store.getTask(t.id)!.bot!.budget, 200);
  const ok = await callApi(ctx('ann'), 'POST', `/api/tasks/${t.id}/reply`, { text: 'budget-yes', askId: card.id });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(store.getTask(t.id)!.bot!.budget, 200, 'the old $100 card keeps the higher budget');
});

test('a rejected agent Bot change does not create a budget card', async () => {
  const t = store.createTask({ prompt: 'x', cwd: dir, model: 'opus', owner: 'ann' });
  store.updateTask(t.id, { bot: { name: 'Ops', face: 'x', job: 'j', budget: 5, level: 1, dir: '~/.claude/bots/o', since: 1, metric: null, spends: [], team: ['bob'], manager: 'bob' } as never });
  const agent = { person: 'ann', actor: { kind: 'agent' as const, taskId: t.id, person: 'ann' }, via: t.id };
  const cards = () => store.getEvents(t.id).filter((e) => e.kind === 'ask' && e.proposal?.kind === 'budget');
  // The manager is no longer on the team: validation rejects the request.
  const bad = await callApi(agent, 'POST', `/api/tasks/${t.id}/bot`, { budget: 500, team: [] });
  assert.equal(bad.status, 400, JSON.stringify(bad.body));
  assert.equal(cards().length, 0, 'no budget card for a rejected change');
  assert.equal(store.getTask(t.id)!.bot!.budget, 5);
  // The same raise without the invalid team change still creates the card, and the budget stays until approval.
  const ok = await callApi(agent, 'POST', `/api/tasks/${t.id}/bot`, { budget: 500 });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(cards().length, 1);
  assert.equal((cards()[0] as { proposal?: { usd?: number } }).proposal?.usd, 500);
  assert.equal(store.getTask(t.id)!.bot!.budget, 5);
});
