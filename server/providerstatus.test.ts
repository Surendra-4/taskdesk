// In-flight provider status probes must not fill caches after a mutation or a newer refresh superseded them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Provider } from './providers.ts';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-providerstatus-'));
fs.mkdirSync(path.join(dir, 'data', 'events'), { recursive: true });
process.env.TASKDESK_DATA = path.join(dir, 'data');
process.env.TASKDESK_SECRETS_DIR = path.join(dir, 'secrets');
process.env.HOME = dir;
process.env.TASKDESK_MOBILE = '0';
process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));

const { putSecret } = await import('./secrets.ts');
const { invalidateProviderStatus, providerStatus } = await import('./providers.ts');

const KEY = 'TEST_OPENROUTER_STATUS_KEY';
putSecret('', { name: KEY, value: 'example-openrouter-status-key' });
const provider: Provider = { id: 'or-status-race', kind: 'openrouter', name: 'OpenRouter', key: KEY, models: ['vendor/test-model'] };

const response = (data: unknown) => new Response(JSON.stringify({ data }), { status: 200, headers: { 'content-type': 'application/json' } });
const gate = () => {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => (open = resolve));
  return { promise, open };
};
const oldStatus = { limit: 50, limit_remaining: 45, limit_reset: 'daily' };
const newStatus = { limit: 50, limit_remaining: 10, limit_reset: 'daily' };

test('invalidation during a status probe: the stale result is not cached', async () => {
  const originalFetch = globalThis.fetch;
  const first = gate();
  let calls = 0;
  globalThis.fetch = (async () => {
    calls++;
    if (calls === 1) {
      await first.promise;
      return response(oldStatus);
    }
    return response(newStatus);
  }) as typeof fetch;
  invalidateProviderStatus(provider.id);
  try {
    const stale = providerStatus(provider, null, { refresh: true });
    assert.equal(calls, 1, 'the first probe started');
    invalidateProviderStatus(provider.id);
    first.open();
    assert.equal((await stale).usage?.[0]?.pct, 10);
    const fresh = await providerStatus(provider, null, { cached: true });
    assert.equal(calls, 2, 'the invalidated result did not satisfy the next cached read');
    assert.equal(fresh.usage?.[0]?.pct, 80, 'the fresh answer was fetched');
  } finally {
    globalThis.fetch = originalFetch;
    invalidateProviderStatus();
  }
});

test('Codex reads limits and identity in one process, matching reversed and partial replies', async () => {
  const { readCodexStatus } = await import('./providers.ts');
  const bin = path.join(dir, 'fake-codex');
  const starts = path.join(dir, 'starts');
  fs.writeFileSync(bin, `#!/usr/bin/env node
    const fs = require('node:fs');
    const starts = ${JSON.stringify(starts)};
    fs.appendFileSync(starts, 'x');
    const first = fs.readFileSync(starts, 'utf8') === 'x';
    const send = msg => console.log(JSON.stringify(msg));
    let limits;
    require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
      const { id, method } = JSON.parse(line);
      if (method === 'initialize') send({ id, result: {} });
      if (method === 'account/rateLimits/read') limits = id;
      if (method === 'account/read') {
        send({ id, result: { account: { email: 'alex@example.com' } } });
        send(first ? { id: limits, result: { rateLimits: { primary: { usedPercent: 23 } } } }
                   : { id: limits, error: { code: 401 } });
      }
    });
  `, { mode: 0o755 });
  const result = await readCodexStatus(bin, null);
  assert.equal(result.email, 'alex@example.com');
  assert.equal(result.usage?.[0].pct, 23);
  assert.deepEqual(await readCodexStatus(bin, null), { email: 'alex@example.com', usage: null });
  assert.equal(fs.readFileSync(starts, 'utf8'), 'xx');
});
