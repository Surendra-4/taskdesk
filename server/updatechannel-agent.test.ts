// A computer's update channel: the owner's own click, never an agent's.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-updatechannel-'));
const data = path.join(dir, 'data');
fs.mkdirSync(path.join(data, 'events'), { recursive: true });
process.env.TASKDESK_DATA = data;
process.env.TASKDESK_MOBILE = '0';
process.env.HOME = dir;
process.env.TASKDESK_CLAUDE = path.join(dir, 'no-claude');
delete process.env.TASKDESK_MODE;
fs.writeFileSync(path.join(data, 'update-channel'), 'stable\n');

const { callApi } = await import('./tools.ts');
const su = await import('./serverupdate.ts');

test('an agent cannot change the computer update channel; the owner can', async () => {
  const agent = { person: null, actor: { kind: 'system' as const }, via: 'task-1234' };
  assert.equal((await callApi(agent, 'POST', '/api/update-channel', { channel: 'edge' })).status, 403);
  assert.equal(su.computerChannel(), 'stable');
  const owner = { person: null, actor: { kind: 'system' as const } };
  assert.equal((await callApi(owner, 'POST', '/api/update-channel', { channel: 'beta' })).status, 200);
  assert.equal(su.computerChannel(), 'beta');
});
