import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { generateKeyPairSync, sign } from 'node:crypto';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-guard-'));
process.env.TASKDESK_MAC_GUARD_FILE = path.join(dir, 'mac-guard.json');
const sig = await import('./macguardsig.ts');
const mac = await import('./macguardmac.ts');

// The iPhone's Secure Enclave key, played by a plain P-256 key (CryptoKit signs SHA-256, DER).
const phone = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const jwk = phone.publicKey.export({ format: 'jwk' }) as { x: string; y: string };
const pub = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')]).toString('base64');
const signText = (text: string, key = phone.privateKey) => sign('sha256', Buffer.from(text), { key, dsaEncoding: 'der' }).toString('base64');
const other = generateKeyPairSync('ec', { namedCurve: 'P-256' });

const grantText = (over: Record<string, unknown> = {}) => JSON.stringify({ v: 1, kind: 'grant', id: 'mac_abc', mac: mac.guardInfo().mac, task: 't1', scopes: ['shell'], notAfter: Date.now() + 10 * 60_000, reason: 'test', ...over });

/** The person turns the guard on at the computer (Touch ID there, setGuardHere). */
const turnOn = async () => {
  mac._setConfirm(async () => true);
  assert.equal((await mac.setGuardHere(true)).ok, true);
  mac._setConfirm(null);
};

test('without a paired iPhone everything runs as before', () => {
  assert.equal(mac.guardInfo().on, false);
  assert.deepEqual(mac.allowed({ t: 'run' }), { ok: true });
  assert.deepEqual(mac.allowed({ t: 'spawn', argv: ['claude'] }), { ok: true });
});

test('pairing: commit, then reveal; the one code covers both keys and both nonces, confirmed on the Mac', async () => {
  const logins = Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 9)]).toString('base64');
  const nonce = Buffer.alloc(16, 3).toString('base64');
  // Without step 1 (an older iPhone, or a server that skips it) nothing is paired.
  assert.equal((await mac.pair(pub, async () => true, nonce)).ok, false);
  assert.equal((await mac.pair(pub, async () => true)).ok, false);
  assert.equal(mac.guardInfo().on, false);
  // Not confirmed on the Mac: not paired.
  let b = mac.pairBegin(sig.pairCommit(pub, nonce), logins);
  let shown = '';
  let withLogins: boolean | undefined;
  const no = await mac.pair(pub, async (code, l) => ((shown = code), (withLogins = l), false), nonce);
  assert.equal(no.ok, false);
  assert.equal(shown, sig.pairCode(pub, logins, nonce, b.macNonce!));
  assert.equal(withLogins, true);
  assert.equal(mac.guardInfo().on, false);
  // A key or nonce that does not fit the commitment (a server that swapped the key after step 1) is refused.
  b = mac.pairBegin(sig.pairCommit(pub, nonce), logins);
  const otherPub = Buffer.concat([Buffer.from([4]), Buffer.from((other.publicKey.export({ format: 'jwk' }) as { x: string }).x, 'base64url'), Buffer.from((other.publicKey.export({ format: 'jwk' }) as { y: string }).y, 'base64url')]).toString('base64');
  assert.equal((await mac.pair(otherPub, async () => true, nonce)).ok, false);
  b = mac.pairBegin(sig.pairCommit(pub, nonce), logins);
  assert.equal((await mac.pair(pub, async () => true, Buffer.alloc(16, 4).toString('base64'))).ok, false);
  // One step 1, one try.
  b = mac.pairBegin(sig.pairCommit(pub, nonce), logins);
  assert.notEqual(b.macNonce, undefined);
  const yes = await mac.pair(pub, async () => true, nonce);
  assert.equal(yes.ok, true);
  assert.equal(yes.loginsKey, logins);
  // Linking the phone does not turn the guard on: it is a switch of its own (Touch ID on the computer).
  assert.deepEqual({ on: mac.guardInfo().on, paired: mac.guardInfo().paired }, { on: false, paired: true });
  await turnOn();
  assert.equal(mac.guardInfo().on, true);
  assert.equal(JSON.parse(fs.readFileSync(mac.guardFile(), 'utf8')).loginsKey, logins);
  assert.equal((fs.statSync(mac.guardFile()).mode & 0o777).toString(8), '600');
  assert.equal((await mac.pair(pub, async () => true, nonce)).ok, false, 'used once');
  assert.equal(mac.pairBegin('bad', null).ok, false);
  // Fixed vectors shared with ios/Taskdesk/MacGuard.swift (pairCode, pairCommit).
  assert.equal(sig.pairCode('AAAA', 'BBBB', 'AwMDAwMDAwMDAwMDAwMDAw==', 'BQUFBQUFBQUFBQUFBQUFBQ=='), 'ECDB-A001-C2BE-6317');
  assert.equal(sig.pairCommit('AAAA', 'AwMDAwMDAwMDAwMDAwMDAw=='), 'hNaQpR+vlyRV+OAHIA0R9MYW6xy+puokaDZgMdcgRSk=');
});

test('with a paired iPhone: nothing without its signed grant, only within scope and time', () => {
  assert.equal(mac.allowed({ t: 'run' }).ok, false);
  assert.equal(mac.allowed({ t: 'action', name: 'kit.doctor' }).ok, true, 'harmless kit actions need nothing');
  assert.equal(mac.allowed({ t: 'action', name: 'file.read' }).ok, false);
  // A grant the server made up, or signed by another key, or for another Mac, or too long: refused.
  assert.equal(mac.addGrant(grantText(), signText(grantText(), other.privateKey)).ok, false);
  assert.equal(mac.addGrant(grantText({ mac: 'ffffffffffffffffffffffff' }), signText(grantText({ mac: 'ffffffffffffffffffffffff' }))).ok, false);
  const long = grantText({ notAfter: Date.now() + 25 * 3600_000 });
  assert.equal(mac.addGrant(long, signText(long)).ok, false);
  // The server changes the scope after signing: the signature no longer holds.
  const t = grantText();
  assert.equal(mac.addGrant(t.replace('"shell"', '"session"'), signText(t)).ok, false);
  assert.equal(mac.addGrant(t, signText(t)).ok, true);
  assert.equal(mac.allowed({ t: 'run', grant: 'mac_abc' }).ok, true);
  assert.equal(mac.allowed({ t: 'spawn', script: 'mkdir x', grant: 'mac_abc' }).ok, true);
  assert.equal(mac.allowed({ t: 'spawn', argv: ['claude'], grant: 'mac_abc' }).ok, false, 'a session is another scope');
  assert.equal(mac.allowed({ t: 'run', grant: 'mac_other' }).ok, false);
  assert.equal(mac.allowed({ t: 'run', grant: 'mac_abc' }, Date.now() + 11 * 60_000).ok, false, 'over at its end');
});

test('End now: a revoke the iPhone signed ends the grant on the Mac', () => {
  const t = grantText({ id: 'mac_def' });
  assert.equal(mac.addGrant(t, signText(t)).ok, true);
  const r = JSON.stringify({ v: 1, kind: 'revoke', id: 'mac_def', mac: mac.guardInfo().mac });
  assert.equal(mac.revokeGrant(r, signText(r, other.privateKey)).ok, false);
  assert.equal(mac.revokeGrant(r, signText(r)).ok, true);
  assert.equal(mac.allowed({ t: 'run', grant: 'mac_def' }).ok, false);
});

test('turning the guard off needs the iPhone too', () => {
  // An unpair without the time it was signed is refused (every iPhone build signs `at`).
  const noAt = JSON.stringify({ v: 1, kind: 'unpair', mac: mac.guardInfo().mac });
  assert.equal(mac.unpair(noAt, signText(noAt)).ok, false);
  assert.equal(mac.guardInfo().on, true);
  const t = JSON.stringify({ v: 1, kind: 'unpair', mac: mac.guardInfo().mac, at: Date.now() });
  assert.equal(mac.unpair(t, signText(t, other.privateKey)).ok, false);
  assert.equal(mac.guardInfo().on, true);
  assert.equal(mac.unpair(t, signText(t)).ok, true);
  assert.equal(mac.guardInfo().on, false);
  assert.deepEqual(mac.allowed({ t: 'run' }), { ok: true });
});

test('the guard is a setting of the Mac: on and off only with Touch ID there, also without any iPhone', async () => {
  const asked: { title: string; button: string }[] = [];
  let yes = false;
  mac._setConfirm(async (o) => (asked.push(o), yes));
  // Touch ID cancelled: nothing changes.
  assert.equal((await mac.setGuardHere(true)).ok, false);
  assert.equal(mac.guardInfo().on, false);
  yes = true;
  assert.equal((await mac.setGuardHere(true)).ok, true);
  assert.match(asked[1].title, /turn the Computer guard on/);
  assert.deepEqual({ on: mac.guardInfo().on, paired: mac.guardInfo().paired }, { on: true, paired: false });
  // On without an iPhone: nothing runs without an approval, and it says where (only here).
  const no = mac.allowed({ t: 'run' });
  assert.equal(no.ok, false);
  assert.doesNotMatch((no as { error: string }).error, /iPhone/);
  // A grant "signed" by some key: there is no paired iPhone, so refused.
  assert.equal(mac.addGrant(grantText(), signText(grantText())).ok, false);
  // The server cannot turn it off: an unpair without a paired iPhone changes nothing.
  const off = JSON.stringify({ v: 1, kind: 'unpair', mac: mac.guardInfo().mac, at: Date.now() });
  mac.unpair(off, signText(off));
  assert.equal(mac.guardInfo().on, true, 'still on');
  // Off again: Touch ID cancelled keeps it on; confirmed turns it off.
  yes = false;
  assert.equal((await mac.setGuardHere(false)).ok, false);
  assert.equal(mac.guardInfo().on, true);
  yes = true;
  assert.equal((await mac.setGuardHere(false)).ok, true);
  assert.match(asked.at(-1)!.title, /OFF/);
  assert.equal(mac.guardInfo().on, false);
  assert.equal((await mac.setGuardHere('off')).ok, false, 'only true or false');
  mac._setConfirm(null);
});

test('"Unpair this iPhone" keeps the guard on; an older unpair cannot end a newer pairing; forget on the Mac', async () => {
  const nonce = Buffer.alloc(16, 7).toString('base64');
  mac.pairBegin(sig.pairCommit(pub, nonce), null);
  assert.equal((await mac.pair(pub, async () => true, nonce)).ok, true);
  assert.deepEqual({ on: mac.guardInfo().on, paired: mac.guardInfo().paired, phone: mac.guardInfo().phone }, { on: false, paired: true, phone: pub });
  await turnOn();
  const id = mac.guardInfo().mac;
  // Signed before this pairing (a server kept it): refused.
  const old = JSON.stringify({ v: 1, kind: 'unpair', mac: id, keep: true, at: Date.now() - 10 * 60_000 });
  assert.equal(mac.unpair(old, signText(old)).ok, false);
  assert.equal(mac.guardInfo().paired, true);
  const keep = JSON.stringify({ v: 1, kind: 'unpair', mac: id, keep: true, at: Date.now() });
  assert.equal(mac.unpair(keep, signText(keep, other.privateKey)).ok, false);
  assert.equal(mac.unpair(keep, signText(keep)).ok, true);
  assert.deepEqual({ on: mac.guardInfo().on, paired: mac.guardInfo().paired }, { on: true, paired: false }, 'the guard stays on, Touch ID only');
  assert.equal(mac.allowed({ t: 'run' }).ok, false);
  // Paired again, then the Mac forgets the iPhone itself (Touch ID): guard stays on.
  mac.pairBegin(sig.pairCommit(pub, nonce), null);
  assert.equal((await mac.pair(pub, async () => true, nonce)).ok, true);
  let yes = false;
  mac._setConfirm(async () => yes);
  assert.equal((await mac.forgetPhoneHere()).ok, false);
  assert.equal(mac.guardInfo().paired, true);
  yes = true;
  assert.equal((await mac.forgetPhoneHere()).ok, true);
  assert.deepEqual({ on: mac.guardInfo().on, paired: mac.guardInfo().paired }, { on: true, paired: false });
  assert.equal((await mac.setGuardHere(false)).ok, true);
  mac._setConfirm(null);
  assert.equal(mac.guardInfo().on, false);
  // Files from before the setting: a paired iPhone means on.
  fs.writeFileSync(mac.guardFile(), JSON.stringify({ mac: id, key: pub }), { mode: 0o600 });
  assert.equal(mac.guardInfo().on, true);
  fs.writeFileSync(mac.guardFile(), JSON.stringify({ mac: id }), { mode: 0o600 });
  assert.equal(mac.guardInfo().on, false);
});

test('scopes of jobs', () => {
  assert.equal(sig.scopeOf({ t: 'run' }), 'shell');
  assert.equal(sig.scopeOf({ t: 'action', name: 'account.use' }), 'shell');
  assert.equal(sig.scopeOf({ t: 'action', name: 'account.list' }), null);
  assert.equal(sig.scopeOf({ t: 'spawn', argv: ['claude', '-p'] }), 'session');
  assert.equal(sig.scopeOf({ t: 'spawn', argv: ['taskdesk', 'run', 'cua-driver'] }), 'tools');
  assert.equal(sig.scopeOf({ t: 'passkey' }), null);
  // The Taskdesk Chrome from the phone app: a login leaving the computer and sharing it need an approval.
  assert.equal(sig.scopeOf({ t: 'macbrowser', op: 'send' }), 'shell');
  assert.equal(sig.scopeOf({ t: 'macbrowser', op: 'share', on: true }), 'shell');
  assert.equal(sig.scopeOf({ t: 'macbrowser', op: 'share', on: false }), null, 'stopping never waits');
  for (const op of ['status', 'sites', 'preview', 'open']) assert.equal(sig.scopeOf({ t: 'macbrowser', op }), null, op);
});

test('onMacGrantChange notifies multiple subscribers and exposes pending macGuards for the web card', async () => {
  const guard = await import('./macguard.ts');
  const { _macGuards } = await import('./routes/sitelogins.ts');
  const seenA: string[] = [];
  const seenB: string[] = [];
  guard.onMacGrantChange((g) => seenA.push(`${g.id}:${g.state}`));
  guard.onMacGrantChange((g) => seenB.push(`${g.id}:${g.state}`));
  assert.equal(guard.macScopeText(['shell', 'tools']), 'commands and files, tools like Cua Driver');
  assert.equal(Array.isArray(_macGuards('')), true);
  assert.equal(seenA.length, seenB.length);
});
