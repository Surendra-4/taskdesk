// The phone listener's calls for Projects (web/projects.ts): scoped edits and file operations.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { allowed } from './mobile.ts';

test('the phone reads projects and a project’s chats and can only edit through the dedicated project routes', () => {
  assert.equal(allowed('GET', ['api', 'projects']), true);
  assert.equal(allowed('GET', ['api', 'tasks']), true);
  assert.equal(allowed('POST', ['api', 'tasks']), true);
  assert.equal(allowed('POST', ['api', 'projects']), false);
  assert.equal(allowed('GET', ['api', 'projects', 'p1', 'files']), true);
  assert.equal(allowed('POST', ['api', 'projects', 'p1', 'files']), true);
  assert.equal(allowed('POST', ['api', 'projects', 'change']), true);
  assert.equal(allowed('GET', ['api', 'projects', 'change']), false);
  assert.equal(allowed('POST', ['api', 'projects', 'p1', 'files', 'other']), false);
  assert.equal(allowed('DELETE', ['api', 'projects', 'p1', 'files']), false);
  assert.equal(allowed('POST', ['api', 'projects', '..', 'files']), false);
  assert.equal(allowed('POST', ['api', 'settings']), false);
  // The list's filter menu sets only how it sorts.
  assert.equal(allowed('POST', ['api', 'settings', 'sidebar-sort']), true);
  assert.equal(allowed('GET', ['api', 'settings', 'sidebar-sort']), false);
});

import { projectChange } from './projectchange.ts';
import { DEFAULT_SIDEBAR } from '../web/sidesort.ts';

test('phone edits preserve other projects, assignments and sorting, and remove only the chosen project', () => {
  const original = { ...DEFAULT_SIDEBAR, projects: [{ id: 'existing', name: 'Work' }], taskProjects: { a: 'existing' } };
  const create = { action: 'create', name: 'Notes', cwd: '', instructions: '' };
  const first = projectChange(original, create);
  assert.ok('sidebar' in first && first.id);
  assert.ok('error' in projectChange(first.sidebar, create));
  assert.ok('error' in projectChange(first.sidebar, { action: 'move', task: 'b', id: 'deleted' }));
  const move = projectChange(first.sidebar, { action: 'move', task: 'b', id: first.id });
  assert.ok('sidebar' in move);
  assert.deepEqual(move.sidebar.taskProjects, { a: 'existing', b: first.id });
  const edit = projectChange(move.sidebar, { action: 'edit', id: first.id, cwd: '~/work', instructions: ' hello ', color: 'green', icon: 'star', sort: 'list' });
  assert.ok('sidebar' in edit);
  assert.equal(edit.sidebar.projects[1].instructions, 'hello');
  assert.equal(edit.sidebar.projects[1].icon, 'star');
  assert.equal(edit.sidebar.sort, 'folders');
  const removed = projectChange(edit.sidebar, { action: 'remove', id: first.id });
  assert.deepEqual(removed, { sidebar: { ...original, sort: 'folders' } });
  assert.deepEqual(original.taskProjects, { a: 'existing' });
});
