// An agent's issue text for GitHub (issue #963): the agent puts it on a card, only the person's Send approves it, and
// the task that posts it gets exactly that text. Bugs and ideas alike.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-reportdraft-'));
process.env.TASKDESK_DATA = path.join(dir, 'data');
process.env.HOME = dir;
process.env.TASKDESK_MOBILE = '0';
process.env.TASKDESK_CLAUDE = path.join(dir, 'no-claude');
delete process.env.TASKDESK_REPORT_URL;

const br = await import('./bugreport.ts');
const store = await import('./store.ts');
const { callApi } = await import('./tools.ts');
const { githubReportPrompt } = await import('./prompts.ts');
const { LOCAL_CTX } = await import('./ctx.ts');

type Ask = Extract<ReturnType<typeof store.getEvents>[number], { kind: 'ask' }>;
// Single-user mode: an agent's call is the system actor with `via` naming its task (tools.ts callApi).
const agentOf = (taskId: string) => ({ person: null, actor: { kind: 'system' as const }, via: taskId });
const draftCard = (taskId: string) => store.getEvents(taskId).find((e): e is Ask => e.kind === 'ask' && !!e.report && !e.answered);

test('offer with text: a card with the exact, masked text and Send; it replaces the agent\'s open card', async () => {
  const t = store.createTask({ prompt: 'x', cwd: dir, model: 'opus' });
  store.addEvent(t.id, { kind: 'ask', question: 'Older question?', options: [{ label: 'A' }], links: [], commands: [] });
  const r = await callApi(agentOf(t.id), 'POST', '/api/bug-reports/offer', { task: 'self', kind: 'idea', title: 'Sort To-dos by due date', text: 'Problem: long lists.\nMail me at alice@example.com' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const card = draftCard(t.id)!;
  assert.ok(card, 'the card is up');
  assert.equal(card.proposal, undefined, 'a plain question card: every client shows its whole text');
  assert.match(card.question, /idea/);
  assert.match(card.context ?? '', /\*\*Sort To-dos by due date\*\*/);
  assert.match(card.context ?? '', /Problem: long lists\./);
  assert.doesNotMatch(card.context ?? '', /alice@example\.com/, 'masked as it will be posted');
  assert.deepEqual(card.options.map((o) => o.reply), ['report-send', 'report-no']);
  const older = store.getEvents(t.id).find((e): e is Ask => e.kind === 'ask' && e.question === 'Older question?')!;
  assert.ok(older.closed, 'one open card at a time');
  assert.equal(store.getTask(t.id)?.pending, 'ask');
  const s = br.getStored(card.report!)!;
  assert.equal(s.status, 'offered');
  assert.equal(s.report.kind, 'idea');
  assert.equal(s.draft?.title, 'Sort To-dos by due date');

  const empty = await callApi(agentOf(t.id), 'POST', '/api/bug-reports/offer', { task: 'self', kind: 'bug', title: '', text: 'x' });
  assert.equal(empty.status, 400, 'a title is needed');
});

test('only the person approves: an agent can neither post nor press Send', async () => {
  const t = store.createTask({ prompt: 'y', cwd: dir, model: 'opus' });
  await callApi(agentOf(t.id), 'POST', '/api/bug-reports/offer', { task: 'self', kind: 'bug', title: 'Archive loses the draft', text: 'Steps: …' });
  const card = draftCard(t.id)!;
  const gh = await callApi(agentOf(t.id), 'POST', '/api/bug-reports/github', { kind: 'bug', text: 'x' });
  assert.equal(gh.status, 403);
  assert.match(String((gh.body as { error: string }).error), /bug-reports\/offer/, 'the refusal points to the card');
  const self = await callApi(agentOf(t.id), 'POST', `/api/tasks/${t.id}/reply`, { text: 'report-send', askId: card.id });
  assert.equal(self.status, 403);
  assert.equal(br.getStored(card.report!)?.status, 'offered');
  assert.ok(!draftCard(t.id)?.answered);
});

test('Not now: nothing is posted, the agent is told', async () => {
  const t = store.createTask({ prompt: 'z', cwd: dir, model: 'opus' });
  await callApi(agentOf(t.id), 'POST', '/api/bug-reports/offer', { task: 'self', kind: 'bug', title: 'T', text: 'B' });
  const card = draftCard(t.id)!;
  const r = await callApi(LOCAL_CTX, 'POST', `/api/tasks/${t.id}/reply`, { text: 'report-no', askId: card.id });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(br.getStored(card.report!)?.status, 'declined');
  const answered = store.getEvents(t.id).find((e): e is Ask => e.kind === 'ask' && e.id === card.id)!;
  assert.ok(answered.answered, 'the card is answered like any card');
});

test('the posting task gets exactly the approved text, and no second card', () => {
  const p = githubReportPrompt({ n: 'Alice', repo: 'taskdeskdev/taskdesk', kind: 'idea', note: 'Also on the phone', report: '{}', approved: { title: 'Sort by due date', body: 'Problem: long lists.' } });
  assert.match(p, /exactly this title and text/);
  assert.match(p, /Title: Sort by due date/);
  assert.match(p, /Problem: long lists\./);
  assert.match(p, /> Also on the phone/);
  assert.match(p, /do not show it on another card/);
  assert.doesNotMatch(p, /before you post/);
  assert.match(p, /Do not merge/);
  assert.match(githubReportPrompt({ n: 'A', repo: 'r/r', kind: 'bug', note: '', report: '{}' }), /before you post/, 'the old flow is unchanged');
});

test('review follow-ups: another task\'s agent, a second Send, a closed card', async () => {
  const t = store.createTask({ prompt: 'w', cwd: dir, model: 'opus' });
  const other = store.createTask({ prompt: 'v', cwd: dir, model: 'opus' });
  const foreign = await callApi(agentOf(other.id), 'POST', '/api/bug-reports/offer', { task: t.id, kind: 'bug', title: 'T', text: 'B' });
  assert.equal(foreign.status, 403, 'another task\'s agent puts no card into this task');
  assert.equal(draftCard(t.id), undefined);
  await callApi(agentOf(t.id), 'POST', '/api/bug-reports/offer', { task: 'self', kind: 'bug', title: 'T', text: 'B' });
  const card = draftCard(t.id)!;
  store.patchEvent(t.id, card.id, { answered: true, closed: 'Replaced by a newer card.' });
  const late = await callApi(LOCAL_CTX, 'POST', `/api/tasks/${t.id}/reply`, { text: 'report-send', askId: card.id });
  assert.equal(late.status, 409, 'a closed card posts nothing and sends nothing to the agent');
  assert.equal(br.getStored(card.report!)?.status, 'offered');
});

test('an offered report goes to GitHub once: the report dialog twice at once, a retry, then the card', async () => {
  const t = store.createTask({ prompt: 'w', cwd: dir, model: 'opus' });
  await callApi(agentOf(t.id), 'POST', '/api/bug-reports/offer', { task: 'self', summary: 'The login page loops after sign-in.' });
  const card = store.getEvents(t.id).find((e): e is Ask => e.kind === 'ask' && e.proposal?.kind === 'bug')!;
  const offer = card.proposal?.kind === 'bug' ? card.proposal.report : '';
  const posting = () => store.listTasks().filter((x) => x.parentTaskId === t.id && /^Bug on GitHub/.test(x.title)).length;
  // "See it first" open on two devices, Take it to GitHub on both at the same moment.
  const both = await Promise.all([1, 2].map(() => callApi(LOCAL_CTX, 'POST', '/api/bug-reports/github', { offer, task: t.id })));
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
  // A retry after an error the client saw, and the card's own GitHub button.
  assert.equal((await callApi(LOCAL_CTX, 'POST', '/api/bug-reports/github', { offer, task: t.id })).status, 409);
  assert.equal((await callApi(LOCAL_CTX, 'POST', `/api/tasks/${t.id}/reply`, { text: 'bug-github', askId: card.id })).status, 409);
  assert.equal(posting(), 1, 'one task posts it');
});
