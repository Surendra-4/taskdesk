import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import type http from 'node:http';
import type net from 'node:net';
import { identify, setSelfNode, setWhois } from './macchannel.ts';
import { markSocketConn } from './routes/router.ts';

after(() => {
  setWhois(null);
  setSelfNode(null);
});

function makeServeReq(ip = '100.64.0.5'): http.IncomingMessage {
  const sock = {} as net.Socket;
  markSocketConn(sock);
  return {
    headers: { 'x-forwarded-for': ip },
    socket: sock,
  } as unknown as http.IncomingMessage;
}

test('identify rejects tagged-devices and self nodes even when OS is macOS', async () => {
  setSelfNode(async () => 'self-node-id');
  const req = makeServeReq();

  setWhois(async () => ({ node: { id: 'self-node-id', name: 'my-mac' }, os: 'macOS', login: 'alice@example.com' }));
  assert.equal(await identify(req, { person: null, admin: false, auth: 'serve', via: 'serve' } as never), 'This server cannot be its own computer.');

  setWhois(async () => ({ node: { id: 'tagged-mac-id', name: 'tagged-mac' }, os: 'macOS', login: 'tagged-devices' }));
  assert.equal(await identify(req, { person: null, admin: false, auth: 'serve', via: 'serve' } as never), 'This server cannot be its own computer.');

  setWhois(async () => ({ node: { id: 'other-mac-id', name: 'alice-mac' }, os: 'macOS', login: 'alice@example.com' }));
  assert.deepEqual(await identify(req, { person: null, admin: false, auth: 'serve', via: 'serve' } as never), { id: 'other-mac-id', name: 'alice-mac' });
});
