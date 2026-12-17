import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { channelServer, meshChromePort, meshHeaders, refuseLocalData } from './linkedserver.ts';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'td-linked-home-'));
test.after(() => fs.rmSync(home, { recursive: true, force: true }));

test("the server may not read or write this computer's own Taskdesk data", () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'td-local-data-'));
  const linkDir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-local-link-'));
  try {
    fs.mkdirSync(path.join(data, 'events'));
    fs.writeFileSync(path.join(data, 'events', 'a.jsonl'), '');
    assert.ok(refuseLocalData(path.join(data, 'events', 'a.jsonl'), data));
    assert.ok(refuseLocalData(path.join(data, 'tasks.json'), data));
    assert.ok(refuseLocalData(path.join(data, 'private-memory', 'new.md'), data));
    assert.ok(refuseLocalData(path.join(data, 'private-memory', 'nested', 'deep.md'), data));
    // A symlink to the data folder must not bypass the check for new nested files.
    const dataLink = path.join(linkDir, 'alias');
    fs.symlinkSync(data, dataLink);
    assert.ok(refuseLocalData(path.join(dataLink, 'events', 'sub', 'new.jsonl'), data));
    if (process.platform === 'darwin' || process.platform === 'win32') assert.ok(refuseLocalData(path.join(data, 'TASKS.JSON'), data));
    assert.equal(refuseLocalData(path.join(data, 'dictation.log'), data), null);
    assert.equal(refuseLocalData(path.join(home, 'notes.txt'), data), null);
  } finally {
    fs.rmSync(data, { recursive: true, force: true });
    fs.rmSync(linkDir, { recursive: true, force: true });
  }
});

test("a server on the Taskdesk network: the desktop app's proxy is the server, its secret goes on the channel", () => {
  const h = fs.mkdtempSync(path.join(os.tmpdir(), 'td-linked-mesh-'));
  const dir = path.join(h, 'Library/Application Support/Taskdesk');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'server.json'), JSON.stringify({ url: 'http://127.0.0.1:31234', mesh: { control: 'https://mesh.example.com', target: 'taskdesk.mesh.internal:80', port: 31234 } }));
  try {
    assert.equal(channelServer({}, h), 'http://127.0.0.1:31234');
    assert.equal(channelServer({ TASKDESK_MAC_CHANNEL: 'off' }, h), null);
    assert.deepEqual(meshHeaders('http://127.0.0.1:31234', h), {}, 'the app is not running');
    const secret = 'ab'.repeat(32);
    fs.writeFileSync(path.join(dir, 'mesh-live.json'), JSON.stringify({ url: 'http://127.0.0.1:31234', secret }));
    assert.deepEqual(meshHeaders('http://127.0.0.1:31234', h), { 'X-Taskdesk-Net': secret });
    assert.deepEqual(meshHeaders('https://td.example.com', h), {}, 'only for the proxy');
    assert.equal(meshChromePort('http://127.0.0.1:31234', h), 0, 'no relay yet');
    fs.writeFileSync(path.join(dir, 'mesh-live.json'), JSON.stringify({ url: 'http://127.0.0.1:31234', secret, chromePort: 41000 }));
    assert.equal(meshChromePort('http://127.0.0.1:31234', h), 41000);
    assert.equal(meshChromePort('https://td.example.com', h), 0, 'only for the proxy');
    fs.writeFileSync(path.join(dir, 'mesh-live.json'), JSON.stringify({ url: 'http://127.0.0.1:31234', secret, chromePort: 80 }));
    assert.equal(meshChromePort('http://127.0.0.1:31234', h), 0, 'a low port is no relay');
  } finally {
    fs.rmSync(h, { recursive: true, force: true });
  }
});
