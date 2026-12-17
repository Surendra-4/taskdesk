// Password history keeps the original value (capped at 10) and drops agent-set values before person values.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.TASKDESK_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'td-pw-history-'));
process.env.TASKDESK_SECRETS_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'td-pw-history-secrets-'));
const pw = await import('./pwstore.ts');
const sealed = await import('./sealed.ts');

const P = 'alice';
const storedItem = (slug: string, id: string) => pw.storedVaults(P).find((x) => x.slug === slug)!.items.find((x) => x.id === id)!;

test('history keeps the original value across web and phone edits and drops agent values first', () => {
  const v = pw.createVault(P, { name: 'History', level: 'free' });
  const it = pw.putItem(P, v.slug, { kind: 'login', title: 'Mail', password: 'ORIGINAL' }, undefined, 1000);
  const originalBox = storedItem(v.slug, it.id).fields.password!;
  for (let i = 1; i <= 11; i++) pw.putItem(P, v.slug, { id: it.id, password: `PERSON-${i}` }, undefined, 1000 + i);
  assert.equal(storedItem(v.slug, it.id).history?.length, 10);
  assert.deepEqual(storedItem(v.slug, it.id).history!.at(-1)!.fields.password, originalBox);

  const mixed = [{ n: 1, agent: true as const }, { n: 2 }, { n: 3, agent: true as const }, { n: 4 }];
  assert.deepEqual(pw.trimHistory(mixed, 2).map((x) => x.n), [2, 4]);

  const it2 = pw.putItem(P, v.slug, { kind: 'login', title: 'Phone', password: 'ORIG2' });
  const pub = pw.storedVaults(P).find((x) => x.slug === v.slug)!.publicKey;
  pw.agentChange(P, { op: 'edit', vault: v.slug, item_id: it2.id, fields: { password: 'AGENT' } });
  pw.putSealedItem(P, v.slug, { id: it2.id, fields: { password: sealed.seal(pub, 'PHONE', pw.fieldAad(P, v.slug, it2.id, 'password')) } });
  const after = storedItem(v.slug, it2.id);
  assert.equal(after.history?.[0]?.agent, true);
  assert.equal(after.agentSet, undefined);
});
