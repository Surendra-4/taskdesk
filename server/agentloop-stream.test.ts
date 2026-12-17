// Clean SSE EOF is not completion without a terminal marker (#3855).
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { complete } from './agentloop.ts';

const options = { baseUrl: 'http://127.0.0.1:1/v1', model: 'fake/model' };
const messages = [{ role: 'user' as const, content: 'hi' }];
const sse = (...parts: unknown[]) => new Response(parts.map((p) => `data: ${typeof p === 'string' ? p : JSON.stringify(p)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } });
const text = (content: string, finish?: string) => ({ choices: [{ delta: { content }, finish_reason: finish }] });

// Drive the existing retry backoff without waiting real seconds.
async function retries<T>(t: TestContext, run: () => Promise<T>): Promise<T> {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const p = run();
  let done = false;
  p.finally(() => (done = true)).catch(() => {});
  while (!done) {
    await new Promise((r) => setImmediate(r));
    t.mock.timers.tick(1000);
  }
  return p;
}

test('a clean premature EOF retries and discards the partial text and usage', async (t) => {
  let calls = 0;
  const ans = await retries(t, () => complete({
    ...options,
    fetch: async () => ++calls === 1
      ? sse(text('Partial'), { usage: { prompt_tokens: 99, completion_tokens: 4 } })
      : sse(text('Complete', 'stop'), '[DONE]'),
  }, messages, []));
  assert.equal(calls, 2);
  assert.equal(ans.content, 'Complete');
  assert.equal(ans.finish, 'stop');
  assert.equal(ans.usage, null);
});
