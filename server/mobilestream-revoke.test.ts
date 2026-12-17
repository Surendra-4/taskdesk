import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { until } from './testuntil.ts';

// A revoked or rotated phone token ends its push streams at once (mobile.ts watches the token files), not only at the
// next heartbeat: the heartbeat here is far longer than any wait below.
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'td-mrevoke-data-'));
const homes = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'td-mrevoke-homes-')));
process.env.TASKDESK_DATA = data;
process.env.TASKDESK_PEOPLE_HOME = homes;
process.env.TASKDESK_STREAM_HEARTBEAT_MS = '600000';
for (const u of ['td-ann', 'td-bob', 'td-cy']) fs.mkdirSync(path.join(homes, u));
const person = (id: string) => ({ id, name: id, linuxUser: `td-${id}`, admin: false, git: { name: id, email: `${id}@example.com` }, gateway: { port: 7400 }, accountOrder: [], allowAgentWake: 'no' });
fs.writeFileSync(path.join(data, 'people.json'), JSON.stringify({ people: [person('ann'), person('bob'), person('cy')] }));

const { reloadPeople } = await import('./people.ts');
const orig = console.error;
console.error = () => {};
reloadPeople();
console.error = orig;
const { mobileHandler, mobileTokenFor } = await import('./mobile.ts');
const { streamCount } = await import('./mobilestream.ts');

const server = http.createServer(mobileHandler(async () => {}, () => {}));
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
const port = (server.address() as { port: number }).port;
after(() => {
  server.closeAllConnections();
  server.close();
  fs.rmSync(homes, { recursive: true, force: true });
});

function open(token: string) {
  return new Promise<{ text: () => string; ended: () => boolean; end: () => void }>((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/api/stream', headers: { authorization: `Bearer ${token}` } }, (res) => {
      let text = '';
      let ended = false;
      res.setEncoding('utf8');
      res.on('data', (c: string) => (text += c));
      res.on('end', () => (ended = true));
      res.on('close', () => (ended = true));
      resolve({ text: () => text, ended: () => ended, end: () => req.destroy() });
    });
    req.on('error', reject);
  });
}
const tokenFile = (p: string) => path.join(data, 'mobile-tokens', p);

test("a deleted or rotated token ends that person's streams at once; others stay", async () => {
  const ann = await open(mobileTokenFor('ann'));
  const bob = await open(mobileTokenFor('bob'));
  const cy = await open(mobileTokenFor('cy'));
  await until('all say hello', () => [ann, bob, cy].every((s) => s.text().includes('event: hello')), 3000);

  // Revoked: the file is gone.
  fs.rmSync(tokenFile('bob'));
  await until("bob's stream ends", () => bob.ended(), 3000);
  // Rotated: a new token in the file (written as the pairing tools do, a new file put in place).
  fs.writeFileSync(`${tokenFile('ann')}.tmp`, `${'n'.repeat(43)}\n`, { mode: 0o600 });
  fs.renameSync(`${tokenFile('ann')}.tmp`, tokenFile('ann'));
  await until("ann's stream ends", () => ann.ended(), 3000);

  await until('only cy is left', () => streamCount() === 1, 3000);
  assert.ok(!cy.ended());
  cy.end();
  await until('let go', () => streamCount() === 0, 3000);
});
