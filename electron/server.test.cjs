const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DEFAULT_URL, normalize, read, write, resolve, localBeside } = require('./server.cjs');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-app-server-'));
const file = path.join(dir, 'settings', 'server.json');
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

test('the app opens the local service by default', () => {
  assert.equal(resolve({ env: {}, file }), DEFAULT_URL);
});

test('a saved server address survives app updates', () => {
  assert.equal(write(file, 'https://taskdesk.example.com/'), 'https://taskdesk.example.com');
  assert.equal(read(file), 'https://taskdesk.example.com');
  assert.equal(resolve({ env: {}, file }), 'https://taskdesk.example.com');
});

test('TASKDESK_URL overrides the saved address without replacing it', () => {
  write(file, 'https://taskdesk.example.com');
  assert.equal(resolve({ env: { TASKDESK_URL: 'http://127.0.0.1:5271' }, file }), 'http://127.0.0.1:5271');
  assert.equal(read(file), 'https://taskdesk.example.com');
});

test('a missing or invalid saved address falls back to the local service', () => {
  fs.writeFileSync(file, '{broken');
  assert.equal(read(file), null);
  assert.equal(resolve({ env: {}, file }), DEFAULT_URL);
});

test('only server root addresses without credentials are accepted', () => {
  for (const value of ['file:///tmp/taskdesk', 'https://user:secret@example.com', 'https://example.com/taskdesk', 'https://example.com/?x=1', 'not a URL']) {
    assert.throws(() => normalize(value));
  }
  assert.equal(normalize('http://127.0.0.1:5270'), DEFAULT_URL);
});

test('the local service runs beside a server, only while the app shows one', () => {
  assert.equal(localBeside('https://taskdesk.example.com'), DEFAULT_URL);
  assert.equal(localBeside(DEFAULT_URL), null);
  assert.equal(localBeside('http://localhost:5271'), null);
});

test('a server on the Taskdesk network: its proxy is the address, the mesh entry says which server', () => {
  const { readMesh, writeMesh } = require('./server.cjs');
  const f = path.join(dir, 'mesh', 'server.json');
  assert.equal(readMesh(f), null);
  assert.equal(writeMesh(f, { control: 'https://mesh.example.com', target: 'taskdesk.mesh.internal:80', port: 31234 }), 'http://127.0.0.1:31234');
  assert.deepEqual(readMesh(f), { control: 'https://mesh.example.com', target: 'taskdesk.mesh.internal:80', port: 31234 });
  // The Chrome relay's port stays with the server (the extension keeps its address), also when the proxy port moves.
  writeMesh(f, { control: 'https://mesh.example.com', target: 'taskdesk.mesh.internal:80', port: 31234, chromePort: 41000 });
  writeMesh(f, { control: 'https://mesh.example.com', target: 'taskdesk.mesh.internal:80', port: 31235 });
  assert.equal(readMesh(f).chromePort, 41000);
  writeMesh(f, { control: 'https://mesh.example.com', target: 'other.mesh.internal:80', port: 31235 });
  assert.equal(readMesh(f).chromePort, undefined, 'another server: no old relay port');
  writeMesh(f, { control: 'https://mesh.example.com', target: 'taskdesk.mesh.internal:80', port: 31234 });
  assert.equal(resolve({ env: {}, file: f }), 'http://127.0.0.1:31234');
  if (process.platform !== 'win32') assert.equal(fs.statSync(f).mode & 0o777, 0o600);
  // A plain address saved later replaces the mesh entry.
  write(f, 'https://other.example.com');
  assert.equal(readMesh(f), null);
  // The proxy is on 127.0.0.1, yet the Mac's own service still runs beside it.
  assert.equal(localBeside('http://127.0.0.1:31234'), null);
  assert.equal(localBeside('http://127.0.0.1:31234', true), DEFAULT_URL);
});

test('a server this app created: provider and id stay with it (never a token), and go with another server', () => {
  const { readCloud, writeMesh } = require('./server.cjs');
  const f = path.join(dir, 'cloud', 'server.json');
  const at = { control: 'https://mesh.example.com', target: 'taskdesk.mesh.internal:80', port: 31234 };
  writeMesh(f, { ...at, cloud: { provider: 'hetzner', id: '4711', name: 'taskdesk', ip: '192.0.2.10', consoleUrl: 'x', token: 'secret' } });
  assert.deepEqual(readCloud(f), { provider: 'hetzner', id: '4711', name: 'taskdesk', ip: '192.0.2.10' });
  assert.ok(!fs.readFileSync(f, 'utf8').includes('secret'));
  // A new port for the same server keeps it.
  writeMesh(f, { ...at, port: 31235 });
  assert.equal(readCloud(f).id, '4711');
  // Another server drops it.
  writeMesh(f, { ...at, target: 'other.mesh.internal:80' });
  assert.equal(readCloud(f), null);
  writeMesh(f, { ...at, cloud: { provider: 'Bad Provider', id: '1' } });
  assert.equal(readCloud(f), null);
});
