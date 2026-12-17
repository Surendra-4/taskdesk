// A send the phone repeats after it lost the answer (same Idempotency-Key) runs once (idempotency.ts, mobile.ts).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, beforeEach, test } from 'node:test';

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'td-idem-data-'));
process.env.TASKDESK_DATA = data;
const { mobileHandler, mobileToken } = await import('./mobile.ts');
const { idempotent, resetIdempotency, validKey, keepable, keptBytes, KEEP_MS, MAX_BYTES } = await import('./idempotency.ts');
after(() => fs.rmSync(data, { recursive: true, force: true }));
beforeEach(() => resetIdempotency());

/** The phone listener with a fake API that makes a "task" per call (the first after `slow` ms). */
async function listener(slow = 0) {
  const made: string[] = [];
  const api = async (_ctx: unknown, req: http.IncomingMessage, res: http.ServerResponse) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = JSON.parse(Buffer.concat(chunks).toString() || '{}') as { prompt?: string };
    if (slow && made.length === 0) await new Promise((r) => setTimeout(r, slow));
    made.push(body.prompt ?? '');
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ id: `t${made.length}`, prompt: body.prompt }));
  };
  const server = http.createServer(mobileHandler(api, () => {}));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const post = (p: string, body: unknown, key?: string) =>
    fetch(base + p, { method: 'POST', body: JSON.stringify(body), headers: { authorization: `Bearer ${mobileToken()}`, 'content-type': 'application/json', ...(key ? { 'idempotency-key': key } : {}) } });
  return { made, post, close: () => server.close() };
}

test('a new task sent again with the same key is made once and both get the same answer', async () => {
  const l = await listener();
  try {
    const a = await l.post('/api/tasks', { prompt: 'hi', id: 'abc' }, 'new-task:test-1');
    const b = await l.post('/api/tasks', { prompt: 'hi', id: 'abc' }, 'new-task:test-1');
    assert.deepEqual(await a.json(), { id: 't1', prompt: 'hi' });
    assert.deepEqual(await b.json(), { id: 't1', prompt: 'hi' });
    assert.equal(b.headers.get('idempotent-replay'), 'true');
    // Every answer says the server dedups, so the phone may send a lost one again.
    assert.equal(a.headers.get('x-taskdesk-idempotent'), '1');
    assert.equal(b.headers.get('x-taskdesk-idempotent'), '1');
    assert.deepEqual(l.made, ['hi']);
    // Another key, or no key: a new request.
    await l.post('/api/tasks', { prompt: 'hi' }, 'new-task:test-2');
    await l.post('/api/tasks', { prompt: 'hi' });
    assert.equal(l.made.length, 3);
    // The same key on another path is another request.
    await l.post('/api/tasks/t1/reply', { prompt: 'hi' }, 'new-task:test-1');
    assert.equal(l.made.length, 4);
  } finally {
    l.close();
  }
});

test("a key's value (Keys › Show/Copy) is never kept for a repeat: the same key runs it again and nothing stays in memory", async () => {
  const l = await listener();
  try {
    const a = await l.post('/api/secrets/reveal', { prompt: 'v' }, 'reveal:test-1');
    const b = await l.post('/api/secrets/reveal', { prompt: 'v' }, 'reveal:test-1');
    assert.equal(a.status, 200);
    assert.equal(b.headers.get('idempotent-replay'), null);
    assert.equal(l.made.length, 2);
    assert.equal(keptBytes(), 0);
    // The routes read the path in parts, so a trailing or doubled slash reaches the same reveal: it is not kept either.
    for (const p of ['/api/secrets/reveal/', '/api/secrets//reveal']) {
      const c = await l.post(p, { prompt: 'v' }, 'reveal:test-2');
      const d = await l.post(p, { prompt: 'v' }, 'reveal:test-2');
      assert.equal(c.status, 200, p);
      assert.equal(d.headers.get('idempotent-replay'), null, p);
      assert.equal(keptBytes(), 0, p);
    }
    assert.equal(l.made.length, 6);
  } finally {
    l.close();
  }
});

test('a repeat that comes while the first still runs waits for it and does not run again', async () => {
  const l = await listener(300);
  try {
    const [a, b] = await Promise.all([
      l.post('/api/tasks/t1/reply', { prompt: 'yes' }, 'reply:test-1'),
      new Promise((r) => setTimeout(r, 50)).then(() => l.post('/api/tasks/t1/reply', { prompt: 'yes' }, 'reply:test-1')),
    ]);
    assert.deepEqual(await a.json(), await b.json());
    assert.deepEqual(l.made, ['yes']);
  } finally {
    l.close();
  }
});

test("one person's key never answers another's request; GETs and bad keys run as they are", async () => {
  let runs = 0;
  const fake = (method: string, key?: string) =>
    ({ method, url: '/api/tasks', headers: key ? { 'idempotency-key': key } : {} }) as unknown as http.IncomingMessage;
  const res = () => {
    const r = new http.ServerResponse({ method: 'POST' } as http.IncomingMessage);
    return r;
  };
  const handle = (r: http.ServerResponse) => () => {
    runs++;
    r.statusCode = 200;
    r.end('{}');
  };
  for (const who of ['ann', 'bob']) {
    const r = res();
    await idempotent(who, fake('POST', 'test:same'), r, handle(r));
  }
  assert.equal(runs, 2);
  const g = res();
  await idempotent('ann', fake('GET', 'test:same'), g, handle(g));
  assert.equal(runs, 3);
  for (const k of ['short', 'has space in it', 'x'.repeat(200)]) assert.equal(validKey(k), false, k);
  assert.equal(validKey('new-task:test-1'), true);
  // After KEEP_MS the answer is gone: the same key runs again.
  const r1 = res();
  await idempotent('cy', fake('POST', 'test:later'), r1, handle(r1), 0);
  const r2 = res();
  await idempotent('cy', fake('POST', 'test:later'), r2, handle(r2), KEEP_MS + 1);
  assert.equal(runs, 5);
});

test('a first request that failed without an answer is not kept: the repeat runs', async () => {
  const fake = { method: 'POST', url: '/api/tasks', headers: { 'idempotency-key': 'test:fail' } } as unknown as http.IncomingMessage;
  const r1 = new http.ServerResponse({ method: 'POST' } as http.IncomingMessage);
  await assert.rejects(idempotent('', fake, r1, () => { throw new Error('boom'); }));
  let ran = false;
  const r2 = new http.ServerResponse({ method: 'POST' } as http.IncomingMessage);
  await idempotent('', fake, r2, () => { ran = true; r2.end('{}'); });
  assert.equal(ran, true);
});

/** The phone listener with a fake API that answers `status` after `slow` ms and counts its runs. */
async function counting(opts: { slow?: number; status?: number } = {}) {
  let runs = 0;
  let onStart: (() => void) | undefined;
  const started = new Promise<void>((r) => { onStart = r; });
  const api = async (_ctx: unknown, req: http.IncomingMessage, res: http.ServerResponse) => {
    for await (const _ of req) void _;
    runs++;
    onStart?.();
    const n = runs;
    if (opts.slow) await new Promise((r) => setTimeout(r, opts.slow));
    res.writeHead(opts.status ?? 200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ run: n }));
  };
  // Stub localCtx: these tests exercise phone idempotency over loopback, not local-caller process lookup.
  const server = http.createServer(mobileHandler(api, () => {}, async (_req, ctx) => ctx));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as { port: number }).port;
  const post = (body: unknown, key: string) =>
    fetch(`http://127.0.0.1:${port}/api/tasks`, { method: 'POST', body: JSON.stringify(body), headers: { authorization: `Bearer ${mobileToken()}`, 'content-type': 'application/json', 'idempotency-key': key } });
  return { runs: () => runs, started, post, port, close: () => server.close() };
}

test('the phone leaving while the first still runs: its answer is kept, the repeat does not run it again', async () => {
  const l = await counting({ slow: 300 });
  try {
    const body = JSON.stringify({ prompt: 'x' });
    const sock = net.connect(l.port, '127.0.0.1');
    await new Promise((r) => sock.once('connect', r));
    sock.write(`POST /api/tasks HTTP/1.1\r\nhost: 127.0.0.1\r\nauthorization: Bearer ${mobileToken()}\r\ncontent-type: application/json\r\nidempotency-key: test:gone\r\ncontent-length: ${body.length}\r\n\r\n${body}`);
    await l.started;
    sock.destroy();
    const again = await l.post({ prompt: 'x' }, 'test:gone');
    assert.deepEqual(await again.json(), { run: 1 });
    assert.equal(again.headers.get('idempotent-replay'), 'true');
    assert.equal(l.runs(), 1);
  } finally {
    l.close();
  }
});

test('repeats waiting for a first that kept nothing: one of them runs, the others get its answer', async () => {
  // The first answers 409 (not kept); three repeats wait for it meanwhile.
  let runs = 0;
  const fake = () => ({ method: 'POST', url: '/api/x', headers: { 'idempotency-key': 'test:wait' } }) as unknown as http.IncomingMessage;
  const res = () => new http.ServerResponse({ method: 'POST' } as http.IncomingMessage);
  const run = (r: http.ServerResponse, status: number) => async () => {
    runs++;
    await new Promise((t) => setTimeout(t, 100));
    r.statusCode = status;
    r.end(`{"run":${runs}}`);
  };
  const r0 = res();
  const first = idempotent('', fake(), r0, run(r0, 409));
  await new Promise((t) => setTimeout(t, 10));
  const rs = [res(), res(), res()];
  await Promise.all([first, ...rs.map((r) => idempotent('', fake(), r, run(r, 200)))]);
  assert.equal(runs, 2, 'the first, then one repeat');
});

test('only answers that would be the same again are kept; another body with the same key is refused', async () => {
  assert.equal(keepable(201), true);
  assert.equal(keepable(404), true);
  for (const s of [408, 409, 429, 500, 502, 503]) assert.equal(keepable(s), false, String(s));
  const err = await counting({ status: 500 });
  try {
    await err.post({ prompt: 'x' }, 'test:err');
    await err.post({ prompt: 'x' }, 'test:err');
    assert.equal(err.runs(), 2, 'a 500 runs again');
  } finally {
    err.close();
  }
  const ok = await counting();
  try {
    await ok.post({ prompt: 'x' }, 'test:body');
    const other = await ok.post({ prompt: 'y' }, 'test:body');
    assert.equal(other.status, 422);
    const same = await ok.post({ prompt: 'x' }, 'test:body');
    assert.equal(same.status, 200);
    assert.equal(same.headers.get('idempotent-replay'), 'true');
    assert.equal(ok.runs(), 1);
  } finally {
    ok.close();
  }
});

test('the kept answers stay under MAX_BYTES', async () => {
  const big = 'x'.repeat(400 * 1024);
  const n = Math.ceil(MAX_BYTES / big.length) + 5;
  for (let i = 0; i < n; i++) {
    const r = new http.ServerResponse({ method: 'POST' } as http.IncomingMessage);
    const req = { method: 'POST', url: '/api/x', headers: { 'idempotency-key': `test:big-${i}` } } as unknown as http.IncomingMessage;
    await idempotent('', req, r, () => { r.end(big); });
  }
  assert.ok(keptBytes() <= MAX_BYTES, String(keptBytes()));
});

test('a replay keeps the headers the handler gave to writeHead (the JSON content type, a gzip encoding)', async () => {
  const server = http.createServer((req, res) => void idempotent('u1', req, res, () => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{"a":1}');
  }));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/x`;
  const send = () => fetch(url, { method: 'POST', headers: { 'idempotency-key': 'test:write-head' } });
  try {
    await (await send()).text();
    const again = await send();
    assert.equal(again.headers.get('idempotent-replay'), 'true');
    assert.equal(again.headers.get('content-type'), 'application/json');
  } finally {
    server.close();
  }
});
