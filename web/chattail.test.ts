import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tailParam } from './chattail.ts';

test('tail parameter', () => {
  assert.equal(tailParam('60'), 60);
  assert.equal(tailParam('5000'), 5000);
  for (const v of [null, '', '0', '-1', '1.5', 'x', '5001']) assert.equal(tailParam(v), undefined);
});
