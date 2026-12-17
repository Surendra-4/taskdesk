import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

test('the mobile listener caches compact and original lists separately and keeps task detail whole', async (t) => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'td-mobile-list-'));
  process.env.TASKDESK_DATA = data;
  const { mobileHandler, mobileToken } = await import('./mobile.ts');
  const { createTask, updateTask, flushTasks } = await import('./store.ts');
  t.after(() => { flushTasks(); fs.rmSync(data, { recursive: true, force: true }); });
  const prompt = 'x'.repeat(900);
  const task = createTask({ prompt, cwd: data, model: 'opus' });
  updateTask(task.id, { createdAt: Date.now() - 3600_000, sessionId: 'session' });
  const server = http.createServer(mobileHandler(async () => {}, () => {}));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.close(); });
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/tasks`;
  const get = (suffix: string, etag?: string) => fetch(base + suffix, {
    headers: { authorization: `Bearer ${mobileToken()}`, ...(etag ? { 'if-none-match': etag } : {}) },
  });
  const original = '?archived=none';
  const compact = original + '&for=phone';
  const full = await get(original);
  assert.equal((await full.json())[0].prompt, prompt);
  const slim = await get(compact, full.headers.get('etag')!);
  assert.equal(slim.status, 200);
  const [row] = await slim.json();
  assert.equal(row.id, task.id);
  assert.equal(row.prompt, prompt.slice(0, 600));
  assert.equal(row.sessionId, undefined);
  assert.equal((await get(compact, slim.headers.get('etag')!)).status, 304);
  assert.equal((await (await get(original)).json())[0].prompt, prompt);
  assert.equal((await (await get('/' + task.id + '?for=phone')).json()).prompt, prompt);
});
