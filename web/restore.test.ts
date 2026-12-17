import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ATTACHED, fileLine } from './imagerefs.ts';
import { splitForRestore } from './restore.ts';

test('restoring a file without a caption leaves the reply box empty and keeps one tile', () => {
  const path = '/uploads/report.pdf';
  const restored = splitForRestore(`${ATTACHED}\n${fileLine(path)}`);
  assert.equal(restored.body, '');
  assert.deepEqual(restored.files, [{ path, image: false }]);
});
