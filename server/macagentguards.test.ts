// Mac channel: changing default computer, renaming and unpairing are the person's own clicks; agents get 403.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-macguards-'));
const data = path.join(dir, 'data');
fs.mkdirSync(path.join(data, 'events'), { recursive: true });
process.env.TASKDESK_DATA = data;
process.env.TASKDESK_MODE = 'server';
process.env.TASKDESK_MOBILE = '0';
process.env.HOME = dir;
process.env.TASKDESK_CLAUDE = path.join(dir, 'no-claude');
fs.writeFileSync(path.join(data, 'mac.json'), JSON.stringify({
  macs: {},
  all: { '': [{ id: 'nA', name: 'Alpha Mac', pairedAt: 1, platform: 'mac' }, { id: 'nB', name: 'Beta Mac', pairedAt: 2, platform: 'mac' }] },
  primary: { '': 'nA' }, pending: {}, pendingAll: {}, lastGuard: {}, quiet: {}, multi: true,
}));

const { callApi } = await import('./tools.ts');
const mc = await import('./macchannel.ts');

test('agents cannot switch, rename or unpair computers; the person still can', async () => {
  const agent = { person: null, actor: { kind: 'system' as const }, via: 't1' };
  for (const [action, body] of [['primary', { mac: 'nB' }], ['rename', { mac: 'nB', name: 'X' }], ['unpair', { mac: 'nB' }]] as const) {
    assert.equal((await callApi(agent, 'POST', `/api/mac/${action}`, body)).status, 403, action);
  }
  assert.equal(mc.macStatus(null).primaryId, 'nA');
  const person = { person: null, actor: { kind: 'system' as const } };
  assert.equal((await callApi(person, 'POST', '/api/mac/primary', { mac: 'nB' })).status, 200);
  assert.equal((await callApi(person, 'POST', '/api/mac/rename', { mac: 'nB', name: 'Work Mac' })).status, 200);
  assert.equal((await callApi(person, 'POST', '/api/mac/unpair', { mac: 'nB' })).status, 200);
  assert.deepEqual(mc.macStatus(null).macs.map((m) => m.id), ['nA']);
});
