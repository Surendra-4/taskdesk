// Single-user connectors/rules: agents may read them (GET) but only the person changes them (POST /api/connectors).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-connectors-agent-'));
fs.mkdirSync(path.join(dir, 'data', 'events'), { recursive: true });
process.env.TASKDESK_DATA = path.join(dir, 'data');
process.env.HOME = dir;
process.env.TASKDESK_MOBILE = '0';
process.env.TASKDESK_CLAUDE = path.join(dir, 'no-claude');
delete process.env.TASKDESK_MODE;

const { callApi } = await import('./tools.ts');
const { getSettings } = await import('./settings.ts');

test('a single-user agent reads connectors but cannot change folder rules', async () => {
  const before = getSettings().mcp;
  const agent = { person: null, actor: { kind: 'system' as const }, via: 'task-1' };
  assert.equal((await callApi(agent, 'GET', '/api/connectors')).status, 200);
  assert.equal((await callApi(agent, 'POST', '/api/connectors', { rules: [{ folder: '~/work', servers: ['x'] }], default: ['x'] })).status, 403);
  assert.deepEqual(getSettings().mcp, before);
  const person = { person: null, actor: { kind: 'system' as const } };
  assert.equal((await callApi(person, 'POST', '/api/connectors', { rules: [{ folder: '~/work', servers: ['mine'] }], default: ['mine'] })).status, 200);
  assert.deepEqual(getSettings().mcp.default, ['mine']);
});
