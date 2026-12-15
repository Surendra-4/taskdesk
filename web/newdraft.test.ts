import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDraft, readWaiting, saveDraft, saveWaiting, shownError } from './newdraft.ts';
import { onViewOnly, setViewOnly, VIEW_ONLY } from './api.ts';

test('a failed start waits across a reopen and further edits to another draft', () => {
  saveDraft('Write the release notes', 'Docs');
  saveWaiting([{ text: 'Check the totals', project: 'Reports', error: 'Offline' }]);
  assert.deepEqual(openDraft(readWaiting()), { text: 'Write the release notes', project: 'Docs' });
  saveDraft('Write the release notes for Friday', 'Docs');
  assert.equal(openDraft(readWaiting()).text, 'Write the release notes for Friday');
  saveDraft();
  assert.deepEqual(openDraft(readWaiting()), { text: 'Check the totals', project: 'Reports' });
});

test('a failed start keeps its own folder without changing a newer draft (#2736)', () => {
  const failed = { text: 'Check the latest commit', project: null, folder: '~/maintenance' };
  saveWaiting([{ ...failed, error: 'This folder does not exist.' }]);
  saveDraft('Write release notes', null, '~/docs');
  assert.deepEqual(openDraft(readWaiting()), { text: 'Write release notes', project: null, folder: '~/docs' });

  saveDraft();
  const recovered = openDraft(readWaiting());
  assert.deepEqual(recovered, failed);
  saveWaiting([]);
  saveDraft(recovered.text, recovered.project, recovered.folder);
  assert.deepEqual(openDraft([]), failed);
  saveDraft();
  assert.deepEqual(openDraft([]), { text: '', project: null });
});

test('checking a recovered folder replaces only the stale folder error', () => {
  const missing = 'This folder does not exist.';
  assert.equal(shownError(missing, false, VIEW_ONLY, false), missing);
  assert.equal(shownError(missing, false, VIEW_ONLY, true), null);
  const model = 'Pick a model for Test first.';
  assert.equal(shownError(model, false, VIEW_ONLY, true), model);
});

test('the offline refusal under New task shows only while the app is view only (#3019)', () => {
  assert.equal(shownError(VIEW_ONLY, true, VIEW_ONLY), VIEW_ONLY);
  assert.equal(shownError(VIEW_ONLY, false, VIEW_ONLY), null);
  // Any other failure of the start stays: it is about the draft, not the connection.
  assert.equal(shownError('Folder not found', false, VIEW_ONLY), 'Folder not found');
  assert.equal(shownError(undefined, true, VIEW_ONLY), null);
});

test('view-only changes reach listeners, once per change', () => {
  const seen: boolean[] = [];
  const off = onViewOnly((v) => seen.push(v));
  setViewOnly(true);
  setViewOnly(true);
  setViewOnly(false);
  off();
  setViewOnly(true);
  setViewOnly(false);
  assert.deepEqual(seen, [true, false]);
});
