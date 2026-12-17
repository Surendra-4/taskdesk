import { test } from 'node:test';
import assert from 'node:assert/strict';
import { artifactMeta, collectArtifacts } from './artifacts.ts';

const w = (id: string, at: number, title: string, html = '<p>x</p>') => ({ id, at, kind: 'activity', act: 'widget', title, html });

test('one tile per widget title, with its versions, newest first', () => {
  const items = collectArtifacts([w('a', 1, 'Designs'), w('b', 2, 'Chart'), w('c', 3, 'Designs', '<p>v2</p>')]);
  assert.deepEqual(items.map((i) => i.key), ['w:Designs', 'w:Chart']);
  const page = items[0];
  assert.equal(page.kind, 'page');
  if (page.kind === 'page') {
    assert.deepEqual(page.versions.map((v) => v.id), ['a', 'c']);
    assert.equal(page.at, 3);
  }
  assert.equal(artifactMeta(page), 'v2 · Page');
  assert.equal(artifactMeta(items[1]), 'Page');
});

test('rewound widgets, non-media files and repeated links are left out', () => {
  const items = collectArtifacts([
    { ...w('a', 1, 'Gone'), hidden: true },
    { id: 'd', at: 2, kind: 'done', summary: 'Merged https://github.com/acme/app/pull/12.', links: [{ url: 'https://github.com/acme/app/pull/12', label: 'PR' }], media: ['/home/u/shot.png', '/home/u/notes.md', '/home/u/walk.mp4'] },
    { id: 't', at: 3, kind: 'assistant', text: 'See https://github.com/acme/app/pull/12 again' },
  ]);
  assert.deepEqual(items.map((i) => i.key).sort(), ['m:/home/u/shot.png', 'm:/home/u/walk.mp4', 'p:https://github.com/acme/app/pull/12']);
  const pr = items.find((i) => i.kind === 'pr');
  assert.equal(pr?.title, 'app #12');
  assert.equal(pr?.at, 2);
  const vid = items.find((i) => i.key.endsWith('mp4'));
  assert.ok(vid?.kind === 'media' && vid.video);
  assert.equal(artifactMeta(items.find((i) => i.key.endsWith('png'))!), 'PNG');
});

test('previews of the task join the tiles', () => {
  const items = collectArtifacts([w('a', 5, 'Designs')], [{ url: 'https://host.example.com:5173/', label: 'Dev server', at: 9 }]);
  assert.deepEqual(items.map((i) => [i.kind, i.title]), [['local-browser', 'Dev server'], ['page', 'Designs']]);
  assert.equal(artifactMeta(items[0]), 'Local browser');
});
