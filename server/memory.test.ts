// Taskdesk memory on the server (memory.ts, memoryday.ts, routes/memory.ts, the retro's prompt): the mode, what a Claude
// Code session gets, the index for other engines, the API as the person, the curator's day and the retro's new step.
// The store itself is tested in kit/test/memstore.test.mjs. No Claude Code runs.
import type { ChatEvent } from './store.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'td-memory-')));
process.env.TASKDESK_DATA = path.join(dir, 'data');
process.env.HOME = dir;
process.env.TASKDESK_MODE = 'server';
process.env.TASKDESK_CLAUDE = path.join(dir, 'no-claude');
delete process.env.TASKDESK_MEMORY;
delete process.env.TASKDESK_MEMORY_DIR;
fs.mkdirSync(path.join(dir, 'data', 'events'), { recursive: true });

const store = await import('./store.ts');
const settings = await import('./settings.ts');
const mem = await import('./memory.ts');
const { dayMessages } = await import('./memoryday.ts');
const prompts = await import('./prompts.ts');
const retro = await import('./retro.ts');
const who = { person: null, priv: false };

test('taskdesk memory is the default; TASKDESK_MEMORY forces another mode for everyone', () => {
  assert.equal(mem.memoryMode(null), 'taskdesk');
  settings.saveSettings({ memory: 'native' });
  assert.equal(mem.memoryMode(null), 'native');
  assert.equal(mem.claudeMemorySettings(who), null);
  settings.saveSettings({ memory: 'taskdesk' });
  assert.equal(mem.memoryMode(null, { TASKDESK_MEMORY: 'off' }), 'off');
  assert.equal(settings.memoryModeOf('nonsense'), 'taskdesk');
});

test('Claude Code gets the store as its auto memory; private sessions and off do not', () => {
  assert.deepEqual(mem.claudeMemorySettings(who), { autoMemoryDirectory: '~/.taskdesk/memory' });
  assert.equal(mem.claudeMemorySettings({ person: null, priv: true }), null);
  assert.deepEqual(mem.claudeMemoryEnv(who), {});
  settings.saveSettings({ memory: 'off' });
  assert.deepEqual(mem.claudeMemoryEnv(who), { CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' });
  settings.saveSettings({ memory: 'taskdesk' });
});

test('a save shows in the next index for other engines, and their prompt explains the tools', async () => {
  const empty = await mem.memoryBrief(who, '/x');
  assert.equal(empty?.total, 0);
  await mem.memoryOp(who, 'save', { type: 'user', description: 'Tim prefers short English answers', body: 'Short, English.' });
  mem.memoryChanged(who);
  const b = (await mem.memoryBrief(who, '/x'))!;
  assert.equal(b.total, 1);
  assert.match(b.text, /tim-prefers-short-english-answers\.md/);
  const note = prompts.memoryNote('Tim', b);
  assert.match(note, /memory_search/);
  assert.match(note, /1 of 1 notes/);
  assert.ok(fs.existsSync(path.join(dir, '.taskdesk', 'memory', 'tim-prefers-short-english-answers.md')));
  settings.saveSettings({ memory: 'native' });
  mem.memoryChanged(who);
  assert.equal(await mem.memoryBrief(who, '/x'), null, 'native: no Taskdesk index');
  settings.saveSettings({ memory: 'taskdesk' });
});

test('import brings Claude Code memory in and points Claude Code at the store', async () => {
  const legacy = path.join(dir, '.claude', 'memory');
  fs.mkdirSync(legacy, { recursive: true });
  fs.writeFileSync(path.join(legacy, 'tado.md'), '---\nname: tado\ndescription: tado CLI controls the heating\nmetadata:\n  type: reference\n---\nx\n');
  fs.writeFileSync(path.join(dir, '.claude', 'settings.json'), JSON.stringify({ autoMemoryDirectory: '~/.claude/memory' }));
  await mem.importAll();
  assert.ok((await mem.memoryOp(who, 'get', { name: 'tado' }))?.body);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, '.claude', 'settings.json'), 'utf8')).autoMemoryDirectory, '~/.taskdesk/memory');
});

// The import names the second of two notes of one name `<name>--<project>`, longer than a slug's 60 characters: the
// nightly curator merges and cleans such a note with memory_save and its name, and Settings › Memory opens it by name.
test('memory_save and Settings › Memory reach a note with a long name from the import, and the save updates it in place', async () => {
  const { z } = await import('zod');
  const { taskdeskTools, callApi } = await import('./tools.ts');
  const { LOCAL_CTX } = await import('./ctx.ts');
  const name = 'feedback_integration_testing--users-alice-documents-projects-payments-service-backend';
  assert.ok(name.length > 81, 'longer than a slug and than the names the route took before');
  const memDir = path.join(dir, '.taskdesk', 'memory');
  fs.mkdirSync(memDir, { recursive: true });
  fs.writeFileSync(path.join(memDir, `${name}.md`), `---\nname: ${name}\ndescription: Run the integration tests against a real database\nmetadata:\n  type: feedback\n---\nReal database.\n\n**Why:** a mock hid a broken migration.\n`);
  assert.equal((await callApi(LOCAL_CTX, 'GET', `/api/memory/notes/${name}`)).status, 200, 'Settings › Memory opens it');
  const task = store.createTask({ prompt: 'p', cwd: dir, model: 'm' });
  const tool = taskdeskTools(task.id, () => ({ ask: null, done: null }) as never).find((t) => t.name === 'memory_save')!;
  // The arguments as the session's tool call checks them (runner.ts: z.object(shape).safeParse).
  const args = z.object(tool.shape).safeParse({ name, type: 'feedback', description: 'Run the integration tests against a real database', body: 'Real database, also for payments.\n\n**Why:** a mock hid a broken migration.' });
  assert.equal(args.success, true, args.success ? '' : args.error.message);
  const r = await tool.handler(args.data!);
  assert.notEqual(r.isError, true, JSON.stringify(r));
  assert.deepEqual(fs.readdirSync(memDir).filter((f) => f.startsWith('feedback')), [`${name}.md`], 'no copy next to it');
  assert.match(fs.readFileSync(path.join(memDir, `${name}.md`), 'utf8'), /also for payments/);
});

test('the day: the person\'s messages with the agent text before them, newest kept over the limit', () => {
  const t = store.createTask({ prompt: 'go', cwd: dir, model: 'opus', title: 'Deploy' });
  const since = Date.now() - 1000;
  store.addEvent(t.id, { kind: 'assistant', text: 'I will push to main.' });
  store.addEvent(t.id, { kind: 'user', text: 'No, never push to main. Always a PR.', by: 'person', mode: 'continue' });
  store.addEvent(t.id, { kind: 'user', text: 'orchestrator words', by: 'orchestrator', mode: 'continue' });
  store.updateTask(t.id, {});
  const d = dayMessages(store.listTasks(), store.getEvents, null, since);
  const task = d.tasks.find((x) => x.id === t.id)!;
  assert.equal(task.messages.length, 1);
  assert.equal(task.messages[0].before, 'I will push to main.');
  assert.match(task.messages[0].text, /never push to main/);
  assert.equal(dayMessages(store.listTasks(), store.getEvents, 'someone-else', since).messages, 0);
  store.addEvent(t.id, { kind: 'user', text: 'second', by: 'person', mode: 'continue' });
  const cut = dayMessages(store.listTasks(), store.getEvents, null, since, { max: 1 });
  assert.equal(cut.messages, 1);
  assert.equal(cut.tasks.flatMap((x) => x.messages)[0].text, 'second');
});

test('the day keeps the newest messages across tasks with their own context', () => {
  const task = store.createTask({ prompt: 'go', cwd: dir, model: 'opus', title: 'A' });
  const tasks = [{ ...task, id: 'a' }, { ...task, id: 'b' }];
  const user = (at: number) => ({ id: String(at), kind: 'user', by: 'person', mode: 'continue', at, text: String(at) } as const);
  const events = (id: string): ChatEvent[] => id === 'a'
    ? [user(1), { id: 'reply', kind: 'assistant', at: 99, text: 'Before A' }, user(100)]
    : [user(50), user(60)];
  const day = dayMessages(tasks, events, null, 0, { max: 3 });
  assert.equal(day.messages, 3);
  assert.deepEqual(day.tasks.map(t => [t.id, t.messages.map(m => m.at)]), [['b', [50, 60]], ['a', [100]]]);
  assert.equal(day.tasks[1].messages[0].before, 'Before A');
  assert.equal(dayMessages(tasks, events, null, 0, { max: 4 }).messages, 4);
  assert.deepEqual(dayMessages(tasks, events, null, 0, { max: 0 }), { tasks: [], messages: 0 });
  const tied = dayMessages(tasks, () => [user(1)], null, 0, { max: 1 });
  assert.deepEqual(tied.tasks.map(t => t.id), ['b']);
  const full = dayMessages(tasks, id => id === 'a' ? [user(1), user(401)] : Array.from({ length: 399 }, (_, i) => user(i + 2)), null, 0);
  assert.equal(full.messages, 400);
  assert.deepEqual(full.tasks.map(t => t.messages[0].at), [2, 401]);
});

test('the retro runs the memory step every night, and existing retro jobs get the new prompt', () => {
  assert.match(prompts.retroRunPrompt(null), /Memory step \(5\) every night/);
  const made = retro.ensureRetro();
  const t = store.getTask(made[0])!;
  // The text Taskdesk wrote before the Memory step is brought up to date …
  store.updateTask(t.id, { workflow: { jobs: [{ ...t.workflow!.jobs![0], prompt: retro.retroRunPromptV1(null) }] } });
  assert.equal(retro.promptFix(store.getTask(t.id), null), true);
  assert.equal(store.getTask(t.id)!.workflow!.jobs![0].prompt, prompts.retroRunPrompt(null));
  // … one that starts the same but was changed stays as it is.
  const edited = 'Nightly retro run. Follow /opt/taskdesk/kit/retro/NIGHTLY.md exactly (my own steps).';
  store.updateTask(t.id, { workflow: { jobs: [{ ...t.workflow!.jobs![0], prompt: edited }] } });
  assert.equal(retro.promptFix(store.getTask(t.id), null), false, 'an edited prompt stays');
  const mine = 'My own retro: follow kit/retro/NIGHTLY.md';
  store.updateTask(t.id, { workflow: { jobs: [{ ...t.workflow!.jobs![0], prompt: mine }] } });
  assert.equal(retro.promptFix(store.getTask(t.id), null), false, 'a prompt the person wrote stays');
});
