import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CLOSED, activeTab, hidePanel, keepOnly, closeTab, filePath, fileTab, instanceFor, instId, instKey, instOf, isNarrow, newTab, nextInstance, openTab, splitKey, toolOf, panelMode, readAll, restore, setOne, showPanel, toggleTab, visibleTabs, writeAll, type PanelTabs, type TabId } from './paneltabs.ts';

const all = () => true;

test('open: a new tab goes to the end and shows; an open one only gets focus (no duplicate)', () => {
  let s = openTab(CLOSED, 'preview');
  s = openTab(s, 'changes');
  assert.deepEqual(s, { tabs: ['preview', 'changes'], active: 'changes', open: true });
  s = openTab(s, 'preview');
  assert.deepEqual(s.tabs, ['preview', 'changes']);
  assert.equal(s.active, 'preview');
  s = openTab(s, fileTab('a/b.md'));
  assert.deepEqual(s.tabs, ['preview', 'changes', 'file:a/b.md']);
  assert.equal(filePath(s.active!), 'a/b.md');
  assert.equal(filePath('changes'), null);
});

test('close: the right neighbour shows, else the left one; the last tab closes the panel', () => {
  const s: PanelTabs = { tabs: ['preview', 'changes', 'details'], active: 'changes', open: true };
  assert.equal(closeTab(s, 'changes').active, 'details');
  assert.equal(closeTab({ ...s, active: 'details' }, 'details').active, 'changes');
  // Closing another tab keeps the one on screen.
  assert.equal(closeTab(s, 'preview').active, 'changes');
  assert.deepEqual(closeTab(s, 'terminal'), s);
  const one = openTab(CLOSED, 'files');
  assert.deepEqual(closeTab(one, 'files'), { tabs: [], active: null, open: false });
});

test('toggle: a key closes its tab only when that tab is on screen, else opens or focuses it', () => {
  const s: PanelTabs = { tabs: ['preview', 'details'], active: 'details', open: true };
  assert.equal(toggleTab(s, 'preview', 'details').active, 'preview');
  assert.deepEqual(toggleTab(s, 'details', 'details').tabs, ['preview']);
  assert.equal(toggleTab(s, 'terminal', 'details').active, 'terminal');
});

test('visible tabs: only tools that are there; the docked browser is added at the end once', () => {
  const s: PanelTabs = { tabs: ['preview', 'browser', 'terminal'], active: 'terminal', open: true };
  const noTerm = (id: TabId) => id !== 'terminal';
  assert.deepEqual(visibleTabs(s, noTerm, ['browser']), ['preview', 'browser']);
  assert.deepEqual(visibleTabs({ ...s, tabs: ['preview'] }, all, ['browser']), ['preview', 'browser']);
  assert.deepEqual(visibleTabs({ ...s, tabs: ['preview'] }, (id) => id !== 'browser', ['browser']), ['preview']);
});

test('active tab: the kept one when it shows, else the newest that shows', () => {
  const s: PanelTabs = { tabs: ['preview', 'changes'], active: 'terminal', open: true };
  assert.equal(activeTab(s, ['preview', 'changes']), 'changes');
  assert.equal(activeTab({ ...s, active: 'preview' }, ['preview', 'changes']), 'preview');
  assert.equal(activeTab(s, []), null);
});

test('panel mode: tabs, the launcher alone, or no column', () => {
  assert.equal(panelMode(CLOSED, []), null);
  assert.equal(panelMode(showPanel(CLOSED), []), 'empty');
  assert.equal(panelMode(openTab(CLOSED, 'preview'), ['preview']), 'tabs');
  // A task whose only tab is gone for now (the browser closed): no column, no launcher.
  assert.equal(panelMode(openTab(CLOSED, 'browser'), []), null);
  // The docked browser shows on a task without a panel of its own.
  assert.equal(panelMode(CLOSED, ['browser']), 'tabs');
  // Hidden by the person: no column until the next open, which brings the tabs back.
  const hidden = hidePanel(openTab(CLOSED, 'preview'));
  assert.equal(panelMode(hidden, ['preview', 'browser']), null);
  assert.deepEqual(showPanel(hidden), openTab(CLOSED, 'preview'));
  assert.equal(panelMode(openTab(hidden, 'files'), ['preview', 'files']), 'tabs');
});

test('narrow tools take the details width', () => {
  assert.equal(isNarrow('details'), true);
  assert.equal(isNarrow('jobs'), true);
  assert.equal(isNarrow('preview'), false);
  assert.equal(isNarrow(null), false);
});

test('restore: the preview and the side pane as they were open, details from the person’s pick', () => {
  assert.deepEqual(restore({}), CLOSED);
  assert.deepEqual(restore({ preview: true }), { tabs: ['preview'], active: 'preview', open: true });
  const pane = { tabs: [{ kind: 'changes' as const }, { kind: 'file' as const, path: 'src/a.ts' }, { kind: 'files' as const }], active: 1 };
  assert.deepEqual(restore({ pane, details: true }), { tabs: ['changes', 'files', 'details'], active: 'files', open: true });
  assert.deepEqual(restore({ preview: true, pane, details: true }).active, 'preview');
  assert.deepEqual(restore({ details: true }), { tabs: ['details'], active: 'details', open: true });
});

test('storage: broken data is dropped, duplicates and unknown tabs go, the newest tasks stay', () => {
  assert.deepEqual([...readAll(null)], []);
  assert.deepEqual([...readAll('not json')], []);
  assert.deepEqual([...readAll('[1]')], []);
  const got = readAll(JSON.stringify({ a: { tabs: ['preview', 'preview', 'nope', 'file:', 'file:x'], active: 'nope' }, b: { tabs: [], open: true }, c: 5, d: { tabs: ['files'], active: 'files', open: false } }));
  assert.deepEqual(Object.fromEntries(got), { a: { tabs: ['preview', 'files'], active: 'files', open: true }, b: { tabs: [], active: null, open: true }, d: { tabs: ['files'], active: 'files', open: false } });
  let many = new Map<string, PanelTabs>();
  for (let i = 0; i < 5; i++) many = setOne(many, `t${i}`, openTab(CLOSED, 'preview'));
  many = setOne(many, 't0', openTab(CLOSED, 'files'));
  assert.deepEqual([...readAll(writeAll(many, 3)).keys()], ['t3', 't4', 't0']);

  // An all-digit task id keeps its place (a plain object would put it first, and it would be dropped first).
  assert.deepEqual([...readAll(writeAll(setOne(many, '12345678', CLOSED), 2)).keys()], ['t0', '12345678']);
});

test('keep only: tools that cannot show go; with none left the panel closes, so + shows the launcher', () => {
  const s: PanelTabs = { tabs: ['details', 'files'], active: 'files', open: true };
  const noDetails = (id: TabId) => id !== 'details';
  assert.deepEqual(keepOnly(s, noDetails), { tabs: ['files'], active: 'files', open: true });
  assert.equal(keepOnly(s, all), s);
  const left = keepOnly(closeTab(s, 'files'), noDetails);
  assert.deepEqual(left, CLOSED);
  assert.equal(panelMode(showPanel(left), []), 'empty');
});

test('several tabs of one tool: "+" always adds a new one with the lowest free number', () => {
  let s = newTab(CLOSED, 'preview');
  assert.deepEqual(s, { tabs: ['preview'], active: 'preview', open: true });
  s = newTab(s, 'preview');
  s = newTab(s, 'files');
  s = newTab(s, 'preview');
  assert.deepEqual(s.tabs, ['preview', 'preview~2', 'files', 'preview~3']);
  assert.equal(s.active, 'preview~3');
  // A closed tab's number comes free again, and the new tab still goes to the end.
  s = closeTab(s, 'preview~2');
  assert.equal(nextInstance(s, 'preview'), 'preview~2');
  assert.deepEqual(newTab(s, 'preview').tabs, ['preview', 'files', 'preview~3', 'preview~2']);
  // Without the first one, the next new tab is the first again.
  assert.equal(nextInstance(closeTab(s, 'preview'), 'preview'), 'preview');
});

test('tool, number and state key of a tab', () => {
  assert.equal(toolOf('preview~3'), 'preview');
  assert.equal(toolOf('terminal'), 'terminal');
  assert.equal(toolOf(fileTab('a/b~2.md')), 'files');
  assert.equal(instOf('preview'), 1);
  assert.equal(instOf('files~2'), 2);
  assert.equal(instOf(fileTab('a~5')), 1);
  assert.equal(instId('files', 1), 'files');
  assert.equal(instId('files', 4), 'files~4');
  // The first tab keeps the task's own key, so state kept before several tabs stays valid.
  assert.equal(instKey('abc123', 'preview'), 'abc123');
  assert.equal(instKey('abc123', 'preview~2'), 'abc123~2');
  assert.deepEqual(splitKey('abc123~2'), { taskId: 'abc123', n: 2 });
  assert.deepEqual(splitKey('abc123'), { taskId: 'abc123', n: 1 });
  assert.equal(isNarrow('details~2'), true);
  assert.equal(isNarrow('preview~2'), false);
});

test('keys and the agent act on the tool tab on screen, else the one shown last, else the first', () => {
  const s: PanelTabs = { tabs: ['preview', 'files', 'preview~2'], active: 'preview~2', open: true };
  assert.equal(instanceFor(s, 'preview'), 'preview~2');
  assert.equal(instanceFor({ ...s, active: 'files' }, 'preview'), 'preview');
  assert.equal(instanceFor({ ...s, active: 'files' }, 'preview', 'preview~2'), 'preview~2');
  // A last one that is closed no longer counts.
  assert.equal(instanceFor({ ...s, active: 'files' }, 'preview', 'preview~5'), 'preview');
  assert.equal(instanceFor(s, 'terminal'), 'terminal');
  // V while the second preview shows closes that one; F while it shows opens Files.
  assert.deepEqual(toggleTab(s, 'preview', 'preview~2').tabs, ['preview', 'files']);
  assert.equal(toggleTab(s, 'files', 'preview~2').active, 'files');
  // The plain id's toggle is as before.
  assert.deepEqual(toggleTab({ ...s, active: 'preview' }, 'preview', 'preview').tabs, ['files', 'preview~2']);
});

test('readAll keeps the tabs of several instances and drops broken ones', () => {
  const raw = JSON.stringify({ t1: { tabs: ['preview', 'preview~2', 'files~3', 'preview~1', 'preview~x', 'bogus~2', 'file:a.md'], active: 'files~3', open: true } });
  assert.deepEqual(readAll(raw).get('t1'), { tabs: ['preview', 'preview~2', 'files~3', 'files'], active: 'files~3', open: true });
});

test('the Side chat tool has one tab only: "+" focuses it, never a second one; a stored chat~2 is dropped', () => {
  const s = newTab(CLOSED, 'chat');
  assert.deepEqual(s.tabs, ['chat']);
  const again = newTab({ ...s, active: null }, 'chat');
  assert.deepEqual(again.tabs, ['chat']);
  assert.equal(again.active, 'chat');
  assert.equal(nextInstance(s, 'browser'), 'browser');
  const read = readAll(JSON.stringify([['t1', { tabs: ['chat', 'chat~2', 'files'], active: 'chat~2' }]]));
  assert.deepEqual(read.get('t1')?.tabs, ['chat', 'files']);
  assert.equal(read.get('t1')?.active, 'files');
});
