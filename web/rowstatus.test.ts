import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { rowKind, rowMark, rowWord } from './rowstatus.ts';

const { cases } = JSON.parse(readFileSync(new URL('./rowstatus.cases.json', import.meta.url), 'utf8'));

test('every row status case', () => {
  assert.ok(cases.length > 10);
  for (const c of cases) {
    assert.equal(rowKind(c.task, c.view, c.needsYou), c.kind, `${c.name}: kind`);
    assert.equal(rowWord(c.task, c.view, c.needsYou, c.hasRun), c.word, `${c.name}: word`);
    assert.equal(rowMark(c.task, c.view, c.needsYou), c.mark, `${c.name}: mark`);
  }
});

test('a limit mark says what the wait really is: no model or an expired login, else Limit (#1361)', async () => {
  const { rowMarkLabel } = await import('./rowstatus.ts');
  const wait = { busy: false, status: 'input', pending: 'limit' };
  assert.equal(rowMarkLabel({ ...wait, limitNoModel: true }, 'limit'), 'No model');
  assert.equal(rowMarkLabel({ ...wait, limitLogin: true }, 'limit'), 'Login expired');
  assert.equal(rowMarkLabel({ ...wait, limitRemoved: 'gone-provider' }, 'limit'), 'No model');
  assert.equal(rowMarkLabel(wait, 'limit'), null, 'a real usage limit keeps "Limit"');
  assert.equal(rowMarkLabel({ ...wait, limitNoModel: true }, 'question'), null);
});
