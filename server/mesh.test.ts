// The Taskdesk network (mesh.ts): invite links, devices, and mesh logins as people.
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'td-mesh-'));
after(() => fs.rmSync(data, { recursive: true, force: true }));
process.env.TASKDESK_DATA = data;
const { joinCode, joinedWithOwnCode, meshConfig, meshDevices, removeDevice, removePersonDevices, personOfMeshLogin, setHeadscaleForTest, meshLogin, notAPersonText, deviceKind, selfDeviceId, deviceOnline, PHONE_ONLINE_MS } = await import('./mesh.ts');
const { reloadPeople, personByLogin } = await import('./people.ts');

const person = (id: string, port: number) => ({
  id,
  name: id,
  linuxUser: `td-${id}`,
  admin: false,
  git: { name: id, email: `${id}@example.com` },
  gateway: { port },
  accountOrder: [],
  allowAgentWake: 'no',
});
const peopleFile = path.join(data, 'people.json');
function setPeople(list: unknown[] | null) {
  if (list === null) fs.rmSync(peopleFile, { force: true });
  else fs.writeFileSync(peopleFile, JSON.stringify({ people: list }));
  reloadPeople();
}

const alice = { person: 'alice', actor: { kind: 'person' as const, person: 'alice' } };
const aliceAgent = { person: 'alice', actor: { kind: 'agent' as const, taskId: 't1', person: 'alice' } } as never;

/** A fake Headscale: users and nodes in memory, every call recorded. */
function fakeHeadscale() {
  const calls: string[][] = [];
  let nextKey = 42;
  const users: { id: number; name: string }[] = [{ id: 1, name: 'taskdesk' }];
  const nodes = [
    { id: 1, given_name: 'taskdesk', user: { name: 'tagged-devices' }, tags: ['tag:taskdesk'], ip_addresses: ['100.64.0.1'], online: true },
    { id: 2, given_name: 'alice-mac', user: { name: 'alice@taskdesk.invalid' }, ip_addresses: ['100.64.0.2'], online: true, last_seen: { seconds: 1796650953 }, pre_auth_key: { id: 42 } },
    { id: 3, given_name: 'bob-phone', user: { name: 'bob@taskdesk.invalid' }, ip_addresses: ['100.64.0.3'], online: false },
  ];
  setHeadscaleForTest(async (args) => {
    calls.push(args);
    const [what, verb] = args;
    if (what === 'users' && verb === 'list') return users;
    if (what === 'users' && verb === 'create') {
      const u = { id: users.length + 10, name: args[2] };
      users.push(u);
      return u;
    }
    if (what === 'preauthkeys' && verb === 'create') return { key: 'hskey-auth-TEST', id: nextKey++ };
    if (what === 'nodes' && verb === 'list') return nodes;
    if (what === 'nodes' && verb === 'delete') return {};
    throw new Error(`unexpected ${args.join(' ')}`);
  });
  return { calls, users };
}

beforeEach(() => {
  process.env.TASKDESK_MESH_CONTROL = 'https://mesh.example.com';
  process.env.TASKDESK_MESH_NAME = 'taskdesk.mesh.internal';
  setPeople([person('alice', 7400), person('bob', 7401)]);
});
after(() => setHeadscaleForTest(null));

test('meshConfig: only an https control URL and a plain name', () => {
  assert.deepEqual(meshConfig({ TASKDESK_MESH_CONTROL: 'https://mesh.example.com', TASKDESK_MESH_NAME: 'taskdesk.mesh.internal' }), {
    control: 'https://mesh.example.com',
    target: 'taskdesk.mesh.internal:80',
    mobileTarget: 'taskdesk.mesh.internal:5272',
  });
  assert.equal(meshConfig({ TASKDESK_MESH_CONTROL: 'http://mesh.example.com', TASKDESK_MESH_NAME: 'x' }), null);
  assert.equal(meshConfig({ TASKDESK_MESH_CONTROL: 'https://mesh.example.com/evil?x', TASKDESK_MESH_NAME: 'x' }), null);
  assert.equal(meshConfig({ TASKDESK_MESH_NAME: 'x' }), null);
});

test('mesh logins: only <id>@taskdesk.invalid', () => {
  assert.equal(meshLogin('alice'), 'alice@taskdesk.invalid');
  assert.equal(personOfMeshLogin('alice@taskdesk.invalid'), 'alice');
  assert.equal(personOfMeshLogin('Alice@TASKDESK.invalid'), 'alice');
  assert.equal(personOfMeshLogin('alice@taskdesk.invalid.example.com'), null);
  assert.equal(personOfMeshLogin('alice@github'), null);
});

test('personByLogin: a mesh login is its person, nobody else', () => {
  assert.equal(personByLogin('alice@taskdesk.invalid')?.id, 'alice');
  assert.equal(personByLogin('bob@taskdesk.invalid')?.id, 'bob');
  assert.equal(personByLogin('carol@taskdesk.invalid'), undefined);
  assert.equal(personByLogin('alice@example.com'), undefined, 'an old Tailscale login is nobody');
});

test('joinCode: makes the person\'s user once, a 30-minute key, a taskdesk://join link', async () => {
  const hs = fakeHeadscale();
  const r = await joinCode(alice, 'desktop', Date.parse('2026-12-07T12:00:00Z'));
  assert.ok(r.ok);
  if (!r.ok) return;
  const u = new URL(r.code);
  assert.equal(u.protocol, 'taskdesk:');
  assert.equal(u.searchParams.get('control'), 'https://mesh.example.com');
  assert.equal(u.searchParams.get('target'), 'taskdesk.mesh.internal:80');
  assert.equal(u.searchParams.get('key'), 'hskey-auth-TEST');
  assert.equal(r.expires, '2026-12-07T12:30:00.000Z');
  assert.ok(hs.users.some((x) => x.name === 'alice@taskdesk.invalid'));
  const key = hs.calls.find((c) => c[0] === 'preauthkeys')!;
  assert.deepEqual(key.slice(2), ['--user', '11', '--expiration', '30m']);
  // Again: the user is not made twice.
  await joinCode(alice);
  assert.equal(hs.users.filter((x) => x.name === 'alice@taskdesk.invalid').length, 1);
});

test('joinCode: the phone gets the phone listener as its target', async () => {
  fakeHeadscale();
  const r = await joinCode(alice, 'phone');
  assert.ok(r.ok && new URL(r.code).searchParams.get('target') === 'taskdesk.mesh.internal:5272');
});

test('joinCode: never for an agent, nobody, or without the network', async () => {
  const hs = fakeHeadscale();
  assert.equal(((await joinCode(aliceAgent)) as { status: number }).status, 403);
  assert.equal(((await joinCode({ person: null, actor: { kind: 'person', person: null } } as never)) as { status: number }).status, 403);
  assert.equal(hs.calls.length, 0);
  delete process.env.TASKDESK_MESH_CONTROL;
  assert.equal(((await joinCode(alice)) as { status: number }).status, 409);
});

test('devices: only my own untagged nodes; I can remove only those', async () => {
  const hs = fakeHeadscale();
  const mine = await meshDevices(alice);
  assert.deepEqual(mine, [{ id: '2', name: 'alice-mac', ip: '100.64.0.2', online: true, lastSeen: new Date(1796650953 * 1000).toISOString(), kind: 'phone' }]); // key 42 is the phone code alice made in the test above: the code says the kind, not the name
  assert.equal(await removeDevice(alice, '3'), false); // bob's
  assert.equal(await removeDevice(alice, '1'), false); // the server
  assert.equal(await removeDevice(aliceAgent, '2'), false);
  assert.equal(await removeDevice(alice, '2; rm -rf /'), false);
  assert.ok(!hs.calls.some((c) => c[1] === 'delete'));
  assert.equal(await removeDevice(alice, '2'), true);
  assert.deepEqual(hs.calls.at(-1), ['nodes', 'delete', '--identifier', '2']);
});

test('deviceKind: the join code says it, else the phone apps\' names; everything else is a computer', () => {
  assert.equal(deviceKind('iphone'), 'phone');
  assert.equal(deviceKind('ipad-2'), 'phone');
  assert.equal(deviceKind('android-pixel-8'), 'phone');
  assert.equal(deviceKind('alex-macbook'), 'computer');
  assert.equal(deviceKind('iphone-backup', 'desktop'), 'phone'); // the name of the phone apps wins over a desktop code
  assert.equal(deviceKind('studio', 'phone'), 'phone');
  assert.equal(deviceKind('studio', 'desktop'), 'computer');
  assert.equal(deviceKind('atlas-taskdesk-server'), 'server');
  assert.equal(deviceKind('iphoneish'), 'computer');
});

test('deviceOnline: a phone seen within a day is online (its app ends its node in the background); a computer only by Headscale', () => {
  const now = Date.parse('2026-12-14T19:11:00Z');
  const ago = (ms: number) => new Date(now - ms).toISOString();
  assert.equal(deviceOnline('phone', false, ago(20_000), now), true); // "Offline · Last seen just now" before
  assert.equal(deviceOnline('phone', false, ago(PHONE_ONLINE_MS - 60_000), now), true);
  assert.equal(deviceOnline('phone', false, ago(PHONE_ONLINE_MS + 60_000), now), false); // an earlier install's node
  assert.equal(deviceOnline('phone', false, null, now), false);
  assert.equal(deviceOnline('phone', false, 'not a date', now), false);
  assert.equal(deviceOnline('computer', false, ago(20_000), now), false); // a computer's node runs while it is awake
  assert.equal(deviceOnline('server', false, ago(20_000), now), false);
  assert.equal(deviceOnline('computer', true, null, now), true);
});

test('selfDeviceId: the device whose network address made the request; none without one', () => {
  const devs = [
    { id: '2', name: 'alex-macbook', ip: '100.64.0.2', online: true, lastSeen: null, kind: 'computer' as const },
    { id: '5', name: 'iphone', ip: 'fd7a:115c:a1e0::5', online: true, lastSeen: null, kind: 'phone' as const },
  ];
  assert.equal(selfDeviceId(devs, '100.64.0.2'), '2');
  assert.equal(selfDeviceId(devs, '::ffff:100.64.0.2'), '2');
  assert.equal(selfDeviceId(devs, 'FD7A:115C:A1E0::5'), '5');
  assert.equal(selfDeviceId(devs, '100.64.0.9'), null);
  assert.equal(selfDeviceId(devs, null), null);
});

test('removePersonDevices: every device of that person leaves, nobody else\'s; then their Headscale user', async () => {
  const hs = fakeHeadscale();
  hs.users.push({ id: 7, name: 'bob@taskdesk.invalid' });
  assert.equal(await removePersonDevices('bob'), 1);
  const deletes = hs.calls.filter((c) => c[1] === 'delete');
  assert.deepEqual(deletes, [['nodes', 'delete', '--identifier', '3']]);
  assert.deepEqual(hs.calls.at(-1), ['users', 'destroy', '--identifier', '7']);
  assert.equal(await removePersonDevices('bob; rm -rf /'), 0);
  delete process.env.TASKDESK_MESH_CONTROL;
  assert.equal(await removePersonDevices('alice'), 0, 'no network here');
});

test('single-user server: the one person is "owner"', async () => {
  setPeople(null);
  const hs = fakeHeadscale();
  const r = await joinCode({ person: null, actor: { kind: 'system' } });
  assert.ok(r.ok);
  assert.equal(((await joinCode({ person: null, actor: { kind: 'agent', taskId: 't', person: null } } as never)) as { status: number }).status, 403);
  assert.ok(hs.users.some((x) => x.name === 'owner@taskdesk.invalid'));
});

test('a computer that joined with the person\'s own desktop code is known as theirs; nothing else is', async () => {
  fs.rmSync(path.join(data, 'mesh-keys.json'), { force: true });
  fakeHeadscale();
  assert.equal(await joinedWithOwnCode('alice', '2'), false, 'no code made yet');
  const r = await joinCode(alice, 'desktop');
  assert.ok(r.ok);
  assert.ok(!JSON.stringify(JSON.parse(fs.readFileSync(path.join(data, 'mesh-keys.json'), 'utf8'))).includes('hskey'), 'the key itself is never kept');
  assert.equal(await joinedWithOwnCode('alice', '2'), true);
  assert.equal(await joinedWithOwnCode('bob', '2'), false, 'another person');
  assert.equal(await joinedWithOwnCode('alice', 'nOther'), false, 'not a mesh node');
  assert.equal(await joinedWithOwnCode('alice', '3'), false, 'another person\'s node');
  // A phone code never pairs a computer (the node's key 42 is a phone code this time).
  fs.rmSync(path.join(data, 'mesh-keys.json'), { force: true });
  fakeHeadscale();
  assert.ok((await joinCode(alice, 'phone')).ok);
  assert.equal(await joinedWithOwnCode('alice', '2'), false);
  // Headscale away: no.
  setHeadscaleForTest(async () => {
    throw new Error('down');
  });
  assert.equal(await joinedWithOwnCode('alice', '2'), false);
});

// The first computer of a new server joins with a code root made (scripts/server/mesh.sh --join: the setup page's code,
// taskdesk-claim, sudo taskdesk-join), not one of the app's. Its id is noted by mesh.sh's note_join_key into
// mesh-join-keys.json; that join is the person's OK too, so the computer never shows "waits for your OK".
const noteJoinKey = (() => {
  const sh = fs.readFileSync(new URL('../scripts/server/mesh.sh', import.meta.url), 'utf8');
  const m = /^note_join_key\(\) \{[\s\S]*?^\}$/m.exec(sh);
  assert.ok(m, 'mesh.sh has note_join_key');
  return m[0];
})();
const hasJq = (() => {
  try {
    execFileSync('jq', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();
const runNote = (kid: string, user: string) =>
  execFileSync('bash', ['--norc', '-c', `set -euo pipefail\n${noteJoinKey}\nnote_join_key "$1" "$2"`, 'x', kid, user], { env: { ...process.env, TASKDESK_DATA: data }, stdio: ['ignore', 'pipe', 'pipe'] });

test('a code root made for the person (mesh.sh --join) counts as their OK; the key itself is never kept', { skip: !hasJq && 'no jq' }, async () => {
  const rootFile = path.join(data, 'mesh-join-keys.json');
  fs.rmSync(path.join(data, 'mesh-keys.json'), { force: true });
  fs.rmSync(rootFile, { force: true });
  fakeHeadscale();
  assert.equal(await joinedWithOwnCode('alice', '2'), false, 'nothing noted yet');
  // mesh.sh notes key 42 (the one node 2 registered with) for alice.
  runNote('42', 'alice@taskdesk.invalid');
  const noted = JSON.parse(fs.readFileSync(rootFile, 'utf8'));
  assert.deepEqual(Object.keys(noted), ['42']);
  assert.equal(noted['42'].user, 'alice@taskdesk.invalid');
  assert.equal(noted['42'].kind, 'desktop');
  assert.equal((fs.statSync(rootFile).mode & 0o777).toString(8), '600');
  assert.equal(await joinedWithOwnCode('alice', '2'), true, 'the first computer is paired by its setup code');
  assert.equal(await joinedWithOwnCode('bob', '2'), false, 'never another person');
  assert.equal(await joinedWithOwnCode('alice', '3'), false, 'never another node');
  // A second note keeps the first; a non-numeric id is refused; a broken file starts over.
  runNote('43', 'alice@taskdesk.invalid');
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(rootFile, 'utf8'))).sort(), ['42', '43']);
  assert.throws(() => runNote('abc', 'alice@taskdesk.invalid'));
  fs.writeFileSync(rootFile, 'not json');
  runNote('44', 'alice@taskdesk.invalid');
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(rootFile, 'utf8'))), ['44']);
  assert.equal(await joinedWithOwnCode('alice', '2'), false, 'key 42 is no longer noted');
  // A note for another person's user, or an old one, never pairs.
  fs.writeFileSync(rootFile, JSON.stringify({ 42: { user: 'bob@taskdesk.invalid', kind: 'desktop', at: Date.now() } }));
  assert.equal(await joinedWithOwnCode('alice', '2'), false);
  fs.writeFileSync(rootFile, JSON.stringify({ 42: { user: 'alice@taskdesk.invalid', kind: 'desktop', at: Date.now() - 31 * 24 * 3600_000 } }));
  assert.equal(await joinedWithOwnCode('alice', '2'), false);
  fs.rmSync(rootFile, { force: true });
});

test('sshHostKeys: the server\'s public host keys (type + key, no comment), nothing else', async () => {
  const { sshHostKeys } = await import('./mesh.ts');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-hostkeys-'));
  try {
    assert.deepEqual(sshHostKeys(dir), [], 'none there');
    fs.writeFileSync(path.join(dir, 'ssh_host_ed25519_key.pub'), 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExample root@td-alice\n');
    fs.writeFileSync(path.join(dir, 'ssh_host_rsa_key.pub'), 'ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABAQ== root@td-alice\n');
    fs.writeFileSync(path.join(dir, 'ssh_host_ecdsa_key.pub'), 'not a key at all\n');
    fs.writeFileSync(path.join(dir, 'ssh_host_ed25519_key'), 'the private key, never read\n');
    assert.deepEqual(sshHostKeys(dir), ['ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExample', 'ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABAQ==']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('notAPersonText: the way in is an invite link to the Taskdesk network, nothing else', () => {
  for (const api of [true, false]) {
    assert.match(notAPersonText(api, true), /Taskdesk network/);
    assert.match(notAPersonText(api, true), /^Forbidden: /);
    assert.doesNotMatch(notAPersonText(api, true), /Tailscale/);
    assert.match(notAPersonText(api, false), /no Taskdesk network yet/);
  }
});

test('keyUsed: true once a node registered with the key, and when Headscale does not answer', async () => {
  const { keyUsed } = await import('./mesh.ts');
  fakeHeadscale();
  assert.equal(await keyUsed('42'), true);
  assert.equal(await keyUsed('43'), false);
  setHeadscaleForTest(async () => {
    throw new Error('down');
  });
  assert.equal(await keyUsed('43'), true);
});

test('POST /api/mesh/join (phone): the typed code only once the sign-in address was reached; DELETE drops it', async () => {
  fakeHeadscale();
  const { Readable } = await import('node:stream');
  const { Router } = await import('./routes/router.ts');
  const { register } = await import('./routes/mesh.ts');
  const S = await import('./signinreturn.ts');
  const P = await import('./paircodes.ts');
  P.resetPairCodes();
  const router = new Router();
  register(router);
  const call = async (method: string, body: unknown, ctx: unknown = alice) => {
    const req = Object.assign(Readable.from([JSON.stringify(body ?? {})]), { method, url: '/api/mesh/join', headers: { 'content-type': 'application/json' }, socket: { remoteAddress: '127.0.0.1' } });
    let status = 0;
    let out = '';
    const res = { writeHead: (s: number) => void (status = s), setHeader: () => {}, end: (c?: string) => void (c && (out += c)) };
    await router.handle(ctx as never, req as never, res as never, new URL('http://127.0.0.1/api/mesh/join'));
    return { status, body: out ? JSON.parse(out) : null };
  };
  const listener = { cfg: { host: '192.0.2.10.sslip.io', port: 8444, addr: '0.0.0.0', cert: '' }, l: { tick: async () => {}, stop: async () => {}, port: () => 8444, problem: () => null } };
  try {
    // Listening but never reached from outside: no code, the port to open (N2).
    S.setSigninReturn(listener, null, null);
    let r = await call('POST', { kind: 'phone' });
    assert.equal(r.status, 200);
    assert.equal(r.body.short, undefined);
    assert.equal(r.body.shortPort, 8444);
    assert.equal(P.pairCodeCount(), 0);
    // Reached: the address and the code; a second click replaces the first code (S2, S3).
    S.setSigninReturn(listener, null, Date.now());
    r = await call('POST', { kind: 'phone' });
    assert.deepEqual(r.body.short.address, '192.0.2.10');
    assert.match(r.body.short.code, /^[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}$/);
    const first = r.body.short.code;
    r = await call('POST', { kind: 'phone' });
    assert.notEqual(r.body.short.code, first);
    assert.equal(P.pairCodeCount(), 1);
    // A computer's code has none.
    r = await call('POST', { kind: 'desktop' });
    assert.equal(r.body.short, undefined);
    assert.equal(P.pairCodeCount(), 1);
    // The box closed: the code goes; an agent may not.
    assert.equal((await call('DELETE', null, aliceAgent)).status, 403);
    assert.equal(P.pairCodeCount(), 1);
    assert.equal((await call('DELETE', null)).status, 200);
    assert.equal(P.pairCodeCount(), 0);
  } finally {
    S.setSigninReturn(null);
    P.resetPairCodes();
  }
});

test('renameDevice: person can rename their own mesh device; removing clears the saved name', async () => {
  fakeHeadscale();
  const bob = { person: 'bob', actor: { kind: 'person' as const, person: 'bob' } };
  const { customDeviceName, renameDevice, removeDevice } = await import('./mesh.ts');
  assert.equal(customDeviceName(alice, '2'), null);
  assert.deepEqual(await renameDevice(alice, '2', '   '), { ok: false, status: 400, error: 'The name is empty.' });
  assert.equal((await renameDevice(bob, '2', 'Not Bob')).ok, false, 'cannot rename another person’s device');
  assert.equal((await renameDevice(aliceAgent, '2', 'By agent')).ok, false, 'an agent cannot rename a device');
  assert.equal(customDeviceName(alice, '2'), null);
  assert.deepEqual(await renameDevice(alice, '2', '  Work MacBook  '), { ok: true, name: 'Work MacBook' });
  assert.equal(customDeviceName(alice, '2'), 'Work MacBook');
  assert.equal(customDeviceName(bob, '2'), null);
  assert.equal(await removeDevice(alice, '2'), true);
  assert.equal(customDeviceName(alice, '2'), null, 'removing the device forgets its custom name');
});

test('DELETE /api/mesh/devices/:id also forgets a paired computer', async () => {
  fakeHeadscale();
  const paired = { id: '2', name: 'alice-mac', pairedAt: 1 };
  fs.writeFileSync(path.join(data, 'mac.json'), JSON.stringify({ macs: { alice: paired }, all: { alice: [paired] }, primary: { alice: '2' }, pending: {}, pendingAll: {} }));
  const { callApi } = await import('./tools.ts');
  assert.equal((await callApi(alice, 'DELETE', '/api/mesh/devices/2')).status, 200);
  assert.deepEqual((await import('./macchannel.ts')).macStatus('alice').macs, []);
});
