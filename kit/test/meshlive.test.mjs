// The Taskdesk network on this computer for the kit (lib/meshlive.mjs): the desktop app's live file, ssh through its
// forward with the server's host keys pinned, the gateway through the app's proxy. Other hosts and the person's own ssh
// config stay as they were. Run: node --test test/*.test.mjs
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ckmesh-')))
process.env.HOME = root
process.env.TASKDESK_KIT_HOME = path.join(root, '.config', 'taskdesk')
const { appDir, liveFiles, readLive, sshDest, sshConfigOf, pinHostKeys, proxyHeaders, onMesh, mayCall, meshGatewayBase } = await import('../lib/meshlive.mjs')
const { gatewayUrl } = await import('../lib/export.mjs')
const { gatewayHeaders } = await import('../lib/connectors.mjs')
const { sshRemote } = await import('../lib/memsync.mjs')
const appMesh = createRequire(import.meta.url)('../../electron/mesh.cjs')

const SECRET = 'ab'.repeat(32)
const KEY = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExample'
const live = { url: 'http://127.0.0.1:31000', secret: SECRET, ssh: '127.0.0.1:31022', name: 'taskdesk.mesh.internal', hostKeys: [KEY] }
const alive = () => true
const plain = () => ({ hostname: 'taskdesk.mesh.internal' }) // what `ssh -G` says for a name with no Host block of its own
const KNOWN = path.join(root, 'known')

test('appDir is the desktop app\'s own folder on every platform (Electron userData, productName "Taskdesk")', () => {
  assert.equal(appDir({ platform: 'darwin', home: '/Users/alice' }), '/Users/alice/Library/Application Support/Taskdesk')
  assert.equal(appDir({ platform: 'linux', home: '/home/alice', env: {} }), '/home/alice/.config/Taskdesk')
  assert.equal(appDir({ platform: 'linux', home: '/home/alice', env: { XDG_CONFIG_HOME: '/x' } }), '/x/Taskdesk')
  assert.equal(appDir({ platform: 'win32', home: 'C:\\Users\\alice', env: { APPDATA: 'C:\\Users\\alice\\AppData\\Roaming' } }), path.join('C:\\Users\\alice\\AppData\\Roaming', 'Taskdesk'))
  assert.deepEqual(liveFiles({ platform: 'linux', home: '/home/alice', env: {} }), ['/home/alice/.config/Taskdesk/mesh-live.json', '/home/alice/.config/taskdesk/mesh-live.json'], 'Linux is case-sensitive: also a development run')
  assert.equal(liveFiles({ platform: 'darwin', home: '/Users/alice' }).length, 1)
})

test('readLive reads what the desktop app writes (electron/mesh.cjs writeLive), and refuses anything else', () => {
  const f = path.join(root, 'mesh-live.json')
  assert.equal(readLive({ file: f, alive }), null, 'no app running')
  appMesh.writeLive(f, { ...live, chromePort: 41000 })
  assert.deepEqual(readLive({ file: f }), live, 'this process wrote it: its pid runs')
  appMesh.writeLive(f, { url: live.url, secret: live.secret })
  assert.deepEqual(readLive({ file: f }), { ...live, ssh: '', name: '', hostKeys: [] }, 'an older app: proxy only')
  fs.writeFileSync(f, JSON.stringify({ url: 'http://example.com:80', secret: SECRET, pid: process.pid }))
  assert.equal(readLive({ file: f }), null, 'never a proxy beyond loopback')
  fs.writeFileSync(f, JSON.stringify({ ...live, ssh: '192.0.2.1:22; rm -rf /', name: 'x y', hostKeys: ['ssh-ed25519 AAAA\nevil', 'x', KEY], pid: process.pid }))
  assert.deepEqual(readLive({ file: f }), { ...live, ssh: '', name: '' }, 'only well-formed fields')
  fs.writeFileSync(f, 'nope')
  assert.equal(readLive({ file: f, alive }), null)
})

test('readLive: a file an app left behind (its pid no longer runs) is no network: its ports may be anyone\'s now', () => {
  const f = path.join(root, 'stale.json')
  fs.writeFileSync(f, JSON.stringify({ ...live, pid: 2 ** 22 + 12345 }))
  assert.equal(readLive({ file: f }), null, 'a pid that does not run')
  fs.writeFileSync(f, JSON.stringify({ ...live }))
  assert.equal(readLive({ file: f }), null, 'no pid at all (an app before this check)')
  let asked = null
  fs.writeFileSync(f, JSON.stringify({ ...live, pid: 4242 }))
  assert.deepEqual(readLive({ file: f, alive: pid => ((asked = pid), true) }), live)
  assert.equal(asked, 4242)
  const later = path.join(root, 'later.json')
  fs.writeFileSync(later, JSON.stringify({ ...live, pid: process.pid }))
  assert.deepEqual(readLive({ files: [f, later], alive: pid => pid === process.pid }), live, 'the next place')
})

test('ssh goes through the app\'s forward only for the server\'s network name, with its host keys pinned', () => {
  const pin = (name, keys) => pinHostKeys(name, keys, KNOWN)
  assert.deepEqual(sshDest('td-alice@taskdesk.mesh.internal', live, { config: plain, pin }), ['-o', 'HostName=127.0.0.1', '-o', 'Port=31022', '-o', 'HostKeyAlias=taskdesk.mesh.internal', '-o', `UserKnownHostsFile=${KNOWN}`, '-o', 'StrictHostKeyChecking=yes', 'td-alice@taskdesk.mesh.internal'], 'the host stays, so the person\'s Host block (User, IdentityFile) still applies')
  assert.equal(fs.readFileSync(KNOWN, 'utf8'), `taskdesk.mesh.internal ${KEY}\n`)
  assert.equal(fs.statSync(KNOWN).mode & 0o777, 0o600)
  assert.ok(!sshDest('Taskdesk.Mesh.Internal', live, { config: plain, pin }).includes('StrictHostKeyChecking=accept-new'), 'never trust on first use')
  assert.deepEqual(sshDest('taskdesk.mesh.internal', { ...live, hostKeys: [] }, { config: plain, pin: () => assert.fail('nothing to pin') }), ['-o', 'HostName=127.0.0.1', '-o', 'Port=31022', '-o', 'HostKeyAlias=taskdesk.mesh.internal', 'taskdesk.mesh.internal'], 'an older server: the person\'s own known_hosts and checking decide')
  assert.deepEqual(sshDest('root@myserver', live, { config: () => assert.fail('not asked') }), ['root@myserver'], 'another host: as before')
  assert.deepEqual(sshDest('taskdesk.mesh.internal', null), ['taskdesk.mesh.internal'], 'the app not running')
  assert.deepEqual(sshDest('taskdesk.mesh.internal', { ...live, ssh: '' }), ['taskdesk.mesh.internal'])
  assert.equal(onMesh('x@taskdesk.mesh.internal', live), true)
  assert.equal(onMesh('x@taskdesk.mesh.internal.example.com', live), false)
})

test('pinHostKeys replaces only that name\'s lines', () => {
  const f = path.join(root, 'known2')
  fs.writeFileSync(f, `other.example ${KEY}\ntaskdesk.mesh.internal ssh-rsa AAAAold\n`)
  pinHostKeys('taskdesk.mesh.internal', [KEY], f)
  assert.equal(fs.readFileSync(f, 'utf8'), `other.example ${KEY}\ntaskdesk.mesh.internal ${KEY}\n`)
})

test('a Host block of the person\'s own for that name wins: ssh as they configured it', () => {
  const nope = () => assert.fail('no pinning')
  for (const cfg of [{ hostname: '192.0.2.10' }, { hostname: 'taskdesk.mesh.internal', proxyjump: 'bastion.example.com' }, { hostname: 'taskdesk.mesh.internal', proxycommand: 'cloudflared access ssh --hostname %h' }]) {
    assert.deepEqual(sshDest('td-alice@taskdesk.mesh.internal', live, { config: () => cfg, pin: nope }), ['td-alice@taskdesk.mesh.internal'], JSON.stringify(cfg))
  }
  assert.equal(sshDest('taskdesk.mesh.internal', live, { config: () => ({ hostname: 'taskdesk.mesh.internal', proxyjump: 'none', proxycommand: 'none' }), pin: () => KNOWN }).length, 11)
  assert.equal(sshDest('taskdesk.mesh.internal', live, { config: () => null, pin: () => KNOWN }).length, 11, 'ssh -G failed: no config of theirs')
  // sshConfigOf reads `ssh -G` output.
  const run = (cmd, a) => (assert.deepEqual([cmd, a], ['ssh', ['-G', 'td-alice@taskdesk.mesh.internal']]), { status: 0, stdout: 'user td-alice\nhostname 192.0.2.10\nport 22\nproxyjump bastion.example.com\n' })
  assert.deepEqual(sshConfigOf('td-alice@taskdesk.mesh.internal', run), { hostname: '192.0.2.10', proxyjump: 'bastion.example.com' })
  assert.equal(sshConfigOf('x', () => ({ status: 255 })), null)
})

test('the gateway: the app\'s proxy for the server\'s network name, nothing else', () => {
  assert.equal(gatewayUrl('td-alice@taskdesk.mesh.internal', { live }), 'http://127.0.0.1:31000/gateway')
  assert.equal(meshGatewayBase(live), 'http://127.0.0.1:31000/gateway')
  assert.throws(() => gatewayUrl('td-alice@taskdesk.mesh.internal', { live: null }), /desktop app/, 'the app not running')
  assert.throws(() => gatewayUrl('root@myserver', { live }), /Taskdesk network/, 'not the server\'s network name')
  assert.equal(gatewayUrl('http://127.0.0.1:31000/gateway/u/alice/'), 'http://127.0.0.1:31000/gateway/u/alice')
})

test('the gateway key goes to the app\'s proxy address only while the app that owns it runs', () => {
  assert.deepEqual(gatewayHeaders('k', { url: 'http://127.0.0.1:31000/gateway/u/alice', live }), { Authorization: 'Bearer k', 'X-Taskdesk-Net': SECRET })
  assert.deepEqual(gatewayHeaders('k', { url: 'http://192.0.2.10:7391/u/alice', live }), { Authorization: 'Bearer k' })
  assert.deepEqual(gatewayHeaders('k', { url: 'http://192.0.2.10:7391/u/alice', live: null }), { Authorization: 'Bearer k' })
  assert.throws(() => gatewayHeaders('k', { url: 'http://127.0.0.1:31000/gateway/u/alice', live: null }), /open the desktop app/, 'app closed: no key to that port')
  assert.throws(() => gatewayHeaders('k', { url: 'http://127.0.0.1:39999/gateway/u/alice', live }), /open the desktop app/, 'another port than the running app\'s')
  assert.equal(mayCall('http://127.0.0.1:31000/gateway/u/alice', live), true)
  assert.equal(mayCall('http://127.0.0.1:7391/u/alice', null), true, 'a gateway of its own on this computer')
  assert.deepEqual(proxyHeaders('http://127.0.0.1:310001/x', live), {}, 'another port')
})

test('memory sync reaches the server through the forward, read at every call', () => {
  const calls = []
  const run = (cmd, a) => (calls.push(a), { status: 0, stdout: '{}' })
  sshRemote('td-alice@taskdesk.mesh.internal', null, { live: { ...live, hostKeys: [] }, run, config: plain })('list', '~/.taskdesk/memory')
  assert.deepEqual(calls[0].slice(0, 10), ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '-o', 'HostName=127.0.0.1', '-o', 'Port=31022', '-o', 'HostKeyAlias=taskdesk.mesh.internal'])
  assert.equal(calls[0][10], 'td-alice@taskdesk.mesh.internal')
  sshRemote('myserver', null, { live, run, config: plain })('list', '~/.taskdesk/memory')
  assert.equal(calls[1][4], 'myserver')
})
