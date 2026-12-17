// A disconnected task keeps ownership of its opened tab and popup so another task cannot share them.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { WebSocket, WebSocketServer } from 'ws';
import { until } from './testuntil.ts';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-chrometabs-owned-'));
process.env.TASKDESK_DATA = path.join(dir, 'data');
process.env.TASKDESK_MODE = 'server';
process.env.TASKDESK_CLAUDE = path.join(dir, 'no-claude');
process.env.TASKDESK_VERSION_CHECK = 'off';
process.env.TASKDESK_REPORT_URL = 'off';

const cb = await import('./chromebridge.ts');
after(() => {
  cb._resetChromeBridges();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a disconnected task keeps its opened tab and popup: another task cannot share them', async () => {
  cb._resetChromeBridges();
  const token = cb.getOrCreateBridgeToken('alice');
  const clientWss = new WebSocketServer({ noServer: true });
  const srv = http.createServer((_req, res) => res.writeHead(404).end());
  srv.on('upgrade', (req, sock, head) => {
    const u = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (u.pathname === '/chromebridge') cb.handleChromeBridgeUpgrade(req, sock, head, { person: 'alice', actor: { kind: 'person', person: 'alice' } });
    else if (u.pathname === '/cdp') clientWss.handleUpgrade(req, sock, head, (ws) => cb.attachBridgeClient('alice', ws, { taskId: u.searchParams.get('task') ?? undefined, label: u.searchParams.get('label') ?? '' }));
    else sock.destroy();
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const port = (srv.address() as import('node:net').AddressInfo).port;

  const ext = new WebSocket(`ws://127.0.0.1:${port}/chromebridge?token=${token}`, { headers: { origin: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop' } });
  await new Promise<void>((r) => ext.once('open', () => r()));
  ext.send(JSON.stringify({ hello: { version: 'Chrome/145.0', userAgent: 'Chrome', extensionVersion: '1.1.5', tabCount: 1 } }));
  let cid = 0;
  ext.on('message', (raw) => {
    const m = JSON.parse(raw.toString()) as { cid?: number; id?: number; ctl?: number; helloClient?: unknown; listTabs?: boolean; method?: string };
    if (m.helloClient) cid = m.cid ?? 0;
    else if (m.listTabs) ext.send(JSON.stringify({ ctlReply: m.ctl, result: [
      { id: 1, targetId: 'T1', title: 'Inbox', url: 'https://mail.example', active: true },
      { id: 2, targetId: 'N1', title: 'Agent tab', url: 'https://secret.example', active: false },
      { id: 3, targetId: 'P1', title: 'Popup', url: 'https://popup.example', active: false },
    ] }));
    else if (m.method === 'Target.createTarget' && m.cid != null) ext.send(JSON.stringify({ cid: m.cid, id: m.id, result: { targetId: 'N1' } }));
  });

  const ws = new WebSocket(`ws://127.0.0.1:${port}/cdp?task=taskA&label=Alpha`);
  await new Promise<void>((r) => ws.once('open', () => r()));
  await new Promise<void>((resolve) => {
    ws.on('message', (d) => { if ((JSON.parse(d.toString()) as { id?: number }).id === 1) resolve(); });
    ws.send(JSON.stringify({ id: 1, method: 'Target.createTarget', params: { url: 'about:blank' } }));
  });
  let popupAttached = false;
  ws.on('message', (d) => {
    const msg = JSON.parse(d.toString()) as { method?: string; params?: { targetInfo?: { targetId?: string } } };
    if (msg.method === 'Target.attachedToTarget' && msg.params?.targetInfo?.targetId === 'P1') popupAttached = true;
  });
  ext.send(JSON.stringify({ cid, method: 'Target.attachedToTarget', params: { sessionId: 'p-own', targetInfo: { targetId: 'P1', type: 'page', openerId: 'N1' } } }));
  await until('popup P1 attached to taskA client', () => popupAttached);
  ws.close();
  await until('taskA client disconnected from bridge', () => cb.chromeBridgeStatus('alice').clients === 0);

  for (const tabId of [2, 3]) {
    const err = await cb.shareChromeTab('alice', 'taskB', tabId).catch((e: Error & { status?: number }) => e);
    assert.equal((err as { status?: number }).status, 409);
  }
  assert.equal((await cb.shareChromeTab('alice', 'taskB', 1)).ok, true);
  ext.close();
  await new Promise<void>((r) => srv.close(() => r()));
});
