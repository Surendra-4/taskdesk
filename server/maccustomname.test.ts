// A paired computer renamed in Settings › Environments is found and shown by its custom name everywhere.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-macname-'));
const data = path.join(dir, 'data');
fs.mkdirSync(path.join(data, 'events'), { recursive: true });
process.env.TASKDESK_DATA = data;
process.env.TASKDESK_MODE = 'server';
process.env.TASKDESK_MOBILE = '0';
fs.writeFileSync(
  path.join(data, 'people.json'),
  JSON.stringify({ people: [{ id: 'ann', name: 'Ann', linuxUser: 'td-ann', admin: true, git: { name: 'Ann', email: 'ann@example.com' }, gateway: { port: 7400 }, accountOrder: [], allowAgentWake: 'no' }] }),
);
const paired = { id: 'nMac', name: 'anns-mac', label: 'Ann’s MacBook Pro', customName: 'Work Laptop', pairedAt: 1, platform: 'mac' };
fs.writeFileSync(path.join(data, 'mac.json'), JSON.stringify({ macs: { ann: paired }, all: { ann: [paired] }, primary: { ann: 'nMac' }, pending: {}, pendingAll: {}, multi: true }));
const { resolveMac } = await import('./macchannel.ts');
const { callApi } = await import('./tools.ts');
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const ann = { person: 'ann', actor: { kind: 'person' as const, person: 'ann' } };

test('a renamed paired computer resolves by its custom name and every view shows it', async () => {
  for (const target of ['work laptop', 'anns-mac', undefined]) {
    const m = resolveMac('ann', target);
    assert.ok(m.ok && m.id === 'nMac' && m.name === 'Work Laptop', String(target));
  }
  const name = async (p: string) => ((await callApi(ann, 'GET', p)).body as { computer: { name: string } }).computer.name;
  assert.equal(await name('/api/system/history?days=1'), 'Work Laptop');
  assert.equal(await name('/api/chromebridge'), 'Work Laptop');
  assert.equal(await name('/api/import-computer'), 'Work Laptop');
});
