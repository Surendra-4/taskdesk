import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loopbackPorts, originAllowed } from './routes/router.ts';

// The desktop app on the Taskdesk network: its helper sends the page's Origin as http://<the server's network name>.
// Without that the page's WebSocket was refused and the app stayed "offline · view only".
test('the network name over http is a page of this service', () => {
  const hosts = ['taskdesk.example.com', 'taskdesk.mesh.internal'];
  assert.equal(originAllowed('http://taskdesk.mesh.internal', hosts, 'taskdesk.mesh.internal'), true);
  assert.equal(originAllowed('http://TASKDESK.mesh.internal:80', hosts, 'taskdesk.mesh.internal'), true);
  // Only that name, only without another port, and not without a network.
  assert.equal(originAllowed('http://taskdesk.mesh.internal:8080', hosts, 'taskdesk.mesh.internal'), false);
  assert.equal(originAllowed('http://taskdesk.example.com', hosts, 'taskdesk.mesh.internal'), false);
  assert.equal(originAllowed('http://evil.example', hosts, 'taskdesk.mesh.internal'), false);
  assert.equal(originAllowed('http://taskdesk.mesh.internal', hosts, null), false);
});

test('the other rules stay', () => {
  const hosts = ['taskdesk.example.com'];
  assert.equal(originAllowed('https://taskdesk.example.com', hosts, null), true);
  assert.equal(originAllowed('http://127.0.0.1:5270', hosts, null), true);
  assert.equal(originAllowed('http://taskdesk.localhost:5270', hosts, null), true);
  assert.equal(originAllowed('https://evil.example', hosts, null), false);
  // Per-share origins must never be accepted as Taskdesk's own Origin (prevents cross-origin /ws takeover).
  assert.equal(originAllowed('http://0123456789abcdef.share.localhost:5270', hosts, null), false);
  assert.equal(originAllowed('http://0123456789abcdef.share.taskdesk.mesh.internal', hosts, 'taskdesk.mesh.internal'), false);
});

// The whole origin counts, port included: a page on another port of the same machine (another program, on a shared
// server possibly another person's) is not a page of this service.
test('loopback pages only on the service port', () => {
  const ports = ['5270'];
  assert.equal(originAllowed('http://127.0.0.1:5270', [], null, ports), true);
  assert.equal(originAllowed('http://localhost:5270', [], null, ports), true);
  assert.equal(originAllowed('http://taskdesk.localhost:5270', [], null, ports), true);
  assert.equal(originAllowed('http://127.0.0.1:5173', [], null, ports), false);
  assert.equal(originAllowed('http://localhost:5173', [], null, ports), false);
  assert.equal(originAllowed('http://127.0.0.1:41000', [], null, ports), false);
  assert.equal(originAllowed('http://127.0.0.1', [], null, ports), false);
  assert.equal(originAllowed('http://127.0.0.1:5270.evil.example', [], null, ports), false);
});

test('public names only on the default https port', () => {
  const hosts = ['taskdesk.example.com'];
  assert.equal(originAllowed('https://taskdesk.example.com', hosts, null, []), true);
  assert.equal(originAllowed('https://taskdesk.example.com:443', hosts, null, []), true);
  assert.equal(originAllowed('https://taskdesk.example.com:5173', hosts, null, []), false);
  assert.equal(originAllowed('https://taskdesk.example.com:8443', hosts, null, []), false);
  assert.equal(originAllowed('http://taskdesk.example.com', hosts, null, []), false);
});

test('the Vite dev server only outside server mode', () => {
  assert.deepEqual(loopbackPorts({}, false), ['5270', '5271']);
  assert.deepEqual(loopbackPorts({}, true), ['5270']);
  assert.deepEqual(loopbackPorts({ TASKDESK_PORT: '6000' }, true), ['6000']);
  assert.equal(originAllowed('http://localhost:5271', [], null, loopbackPorts({}, true)), false);
  assert.equal(originAllowed('http://localhost:5271', [], null, loopbackPorts({}, false)), true);
});
