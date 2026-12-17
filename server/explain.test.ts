// "Explain this option": a click under an option of a question card or a next step of a done card sends the agent a
// question about it. Nothing is picked: the card keeps its buttons, and the agent answers with the answer tool.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-explain-'));
fs.mkdirSync(path.join(dir, 'data', 'events'), { recursive: true });
process.env.TASKDESK_DATA = path.join(dir, 'data');
process.env.HOME = dir;
process.env.TASKDESK_MOBILE = '0';
process.env.TASKDESK_CLAUDE = path.join(dir, 'no-claude');

const store = await import('./store.ts');
const { explainText } = await import('./asks.ts');
const { send, openAsks } = await import('./runner.ts');
const { agentAppend } = await import('./prompts.ts');

const ask = (taskId: string) =>
  store.addEvent(taskId, {
    kind: 'ask',
    question: 'Which database?',
    options: [{ label: 'Postgres (Recommended)', description: 'Managed, backups included' }, { label: 'SQLite' }],
    links: [],
    commands: [],
  });

test('explainText: the option with its description, and a note only for the agent', () => {
  const t = store.createTask({ prompt: 'x', cwd: dir, model: 'opus' });
  const a = ask(t.id);
  const ex = explainText(store.getEvents(t.id), a.id, 0, 'Ann')!;
  assert.equal(ex.text, 'Explain this option further before I decide: "Postgres (Recommended)" (Managed, backups included). What it does, why you suggest it, trade-offs, what happens if I don\'t.');
  assert.match(ex.note, /Answer in plain text and end your turn/);
  assert.doesNotMatch(ex.note, /mcp__taskdesk__answer/);
  assert.match(ex.note, /Do not pick it/);
  assert.match(explainText(store.getEvents(t.id), a.id, 1, 'Ann')!.text, /"SQLite"\. What it does/, 'no description: no brackets');
  assert.equal(explainText(store.getEvents(t.id), a.id, 2, 'Ann'), null);
  assert.equal(explainText(store.getEvents(t.id), 'nope', 0, 'Ann'), null);
});

test('explainText: a next step of a done card', () => {
  const t = store.createTask({ prompt: 'x', cwd: dir, model: 'opus' });
  const d = store.addEvent(t.id, { kind: 'done', summary: 'Done.', links: [], nextSteps: [{ label: 'Deploy', description: 'Ships it to staging', kind: 'here' }] });
  const ex = explainText(store.getEvents(t.id), d.id, 0, 'Ann')!;
  assert.match(ex.text, /^Explain this next step further before I decide: "Deploy" \(Ships it to staging\)/);
});

test('an explain message answers no card and is marked in the chat; the agent gets the note', async () => {
  const t = store.createTask({ prompt: 'x', cwd: dir, model: 'opus' });
  store.updateTask(t.id, { lastMode: 'wait', status: 'input', pending: 'ask' });
  const a = ask(t.id);
  const ex = explainText(store.getEvents(t.id), a.id, 0, 'Ann')!;
  await send(t.id, ex.text, 'wait', 'person', undefined, { explain: ex.note });
  const msg = store.getEvents(t.id).find((e) => e.kind === 'user');
  assert.equal(msg?.kind === 'user' && msg.explain, true);
  assert.equal(msg?.kind === 'user' && msg.text, ex.text, 'the chat shows the question without the note');
  assert.deepEqual(openAsks(t.id).map((e) => e.id), [a.id], 'the card stays open');
});

test('the task prompt says how to handle an explain click', () => {
  const p = agentAppend('Ann');
  assert.match(p, /Explain this option further before I decide/);
  assert.match(p, /do not pick it or start it/);
});

test('the task prompt shows built pages in the preview next to the chat', async () => {
  const p = agentAppend('Ann');
  assert.match(p, /`ui` open_local_browser/);
  assert.match(p, /put the link on the card too/);
  // The design-options guide lives in the widget tool (loaded when used); the prompt points there.
  assert.match(p, /The `widget` tool says how to build the page/);
  const { taskdeskTools } = await import('./tools.ts');
  const widget = taskdeskTools('t1', () => ({ ask: null, done: null })).find((t) => t.name === 'widget')!;
  assert.match(widget.description, /inside a frame of the product/);
  const { previewCommand } = await import('./prompts.ts');
  assert.equal(previewCommand({}), null);
  assert.equal(previewCommand({ TASKDESK_PREVIEW_COMMAND: ' sudo my-preview <port> ' }), 'sudo my-preview <port>');
});
