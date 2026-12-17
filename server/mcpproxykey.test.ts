// A connector's key is replaced while its shared connection runs: the next call uses the new key (mcpproxy.ts kitStamp).
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-proxykey-'));
Object.assign(process.env, { HOME: dir, TASKDESK_DATA: dir, TASKDESK_SECRETS_DIR: path.join(dir, 'secrets'), TASKDESK_KIT_HOME: dir, TASKDESK_KIT_SECRETS: 'file' });
const { proxyServer, closeProxies } = await import('./mcpproxy.ts');
const { findSecret, putSecret } = await import('./secrets.ts');
const { openSecretValue } = await import('./pwstore.ts');

// Stands in for what `taskdesk run` and `taskdesk headers` read when they start.
const current = path.join(dir, 'current');
const save = (value: string) => {
  putSecret('', { name: 'DEMO_KEY', value });
  const f = findSecret('', 'DEMO_KEY')!;
  fs.writeFileSync(current, openSecretValue('', f.vault.slug, f.item.id)!);
};
/** The GitHub App's token is renewed: another token with another end. */
const renew = (token: string, hours: number) => {
  fs.writeFileSync(path.join(dir, 'github-app.json'), JSON.stringify({ access_token: token, expires_at: Date.now() + hours * 3600_000 }));
  fs.writeFileSync(current, token);
};
const init = `{ protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'demo', version: '1' } }`;
const local = `
  const key = require('node:fs').readFileSync(${JSON.stringify(current)}, 'utf8');
  require('node:readline').createInterface({ input: process.stdin }).on('line', (l) => {
    const m = JSON.parse(l);
    if (m.id === undefined) return;
    const result = m.method === 'initialize' ? ${init} : { content: [{ type: 'text', text: key + ' ' + process.pid }] };
    console.log(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }));
  });`;
const remote = http.createServer(async (q, r) => {
  let b = '';
  for await (const d of q) b += d;
  if (q.method !== 'POST') return void r.writeHead(405).end();
  const m = JSON.parse(b) as { id?: number; method: string };
  if (m.id === undefined) return void r.writeHead(202).end();
  const result = m.method === 'initialize' ? { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'demo', version: '1' } } : { content: [{ type: 'text', text: q.headers['x-key'] }] };
  r.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }));
});
await new Promise<void>((r) => remote.listen(0, '127.0.0.1', r));
after(() => {
  closeProxies();
  remote.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
fs.writeFileSync(path.join(dir, 'connectors.json'), JSON.stringify({ connectors: {
  demo: { type: 'stdio', env: { KEY: '${DEMO_KEY}' } },
  far: { type: 'http', headers: { 'x-key': '${DEMO_KEY}' } },
  github: { type: 'http', headers: { 'x-key': '${GITHUB_APP_TOKEN}' } },
} }));
const farCfg = { type: 'http', url: `http://127.0.0.1:${(remote.address() as { port: number }).port}/mcp`, headersHelper: `printf '{"x-key":"%s"}' "$(cat '${current}')"` };

type Wire = { onmessage?: (m: unknown) => void; start(): Promise<void>; send(m: unknown): Promise<void> };
/** One chat's connection to a connector: calls a tool, gives the text (or the error). */
async function chat(name: string, cfg: unknown) {
  const waiting = new Map<number, (text: string) => void>();
  const t: Wire = { start: async () => {}, send: async (m) => {
    const a = m as { id: number; result?: { content: { text: string }[] }; error?: { message: string } };
    waiting.get(a.id)?.(a.result?.content[0].text ?? `error: ${a.error?.message}`);
  } };
  await (proxyServer(name, cfg as never, dir) as unknown as { instance: { connect(t: unknown): Promise<void> } }).instance.connect(t);
  let n = 0;
  return () => new Promise<string>((resolve) => {
    waiting.set(++n, resolve);
    t.onmessage!({ jsonrpc: '2.0', id: n, method: 'tools/call', params: { name: 't', arguments: {} } });
  });
}

test('a replaced key reaches the next call, in a running chat and in a new one; an unchanged key keeps the process', async () => {
  const cfg = { command: process.execPath, args: ['-e', local] };
  save('one');
  const open = await chat('demo', cfg);
  const first = await open();
  assert.match(first, /^one /);
  assert.equal(await open(), first, 'the same process');
  save('two');
  const second = await open();
  assert.match(second, /^two /, 'the running chat');
  assert.equal(await (await chat('demo', cfg))(), second, 'a new chat shares the new process');
});

test('a remote connector with a key sends the new one too', async () => {
  save('three');
  const open = await chat('far', farCfg);
  assert.equal(await open(), 'three');
  save('four');
  assert.equal(await open(), 'four');
});

test('the GitHub connector sends the renewed token', async () => {
  renew('token-1', 1);
  const open = await chat('github', farCfg);
  assert.equal(await open(), 'token-1');
  renew('token-2', 8);
  assert.equal(await open(), 'token-2');
});
