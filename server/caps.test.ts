import { test } from 'node:test';
import assert from 'node:assert/strict';
import { uiCaps, type CapsInput } from './caps.ts';

const base: CapsInput = {
  mode: 'mac',
  multiplayer: false,
  person: null,
  linkedServer: null,
  mobileListening: false,
  pushConfigured: false,
  dictationInstalled: false,
  voice: true,
  loginVaults: false,
  vaultProviders: 0,
  sudoersReady: () => false,
  incognito: false,
  bots: false,
};

test('a plain Mac without anything set up: only what needs nothing', () => {
  assert.deepEqual(uiCaps(base), {
    multiplayer: false, admin: true, serverLinked: false, mobile: false, push: false, dictation: false, voice: true,
    logins: false, vault: false, awakeReady: false, awakeLid: true, incognito: false, bots: false, mesh: false,
  });
});

test('a Mac linked to a server: pairing and push go through the server', () => {
  const c = uiCaps({ ...base, linkedServer: 'https://td.example.com' });
  assert.equal(c.serverLinked, true);
  assert.equal(c.mobile, true);
  assert.equal(c.push, true);
});

test('keep awake: ready on a local computer when allowed; lid follows OS; a server never checks', () => {
  assert.equal(uiCaps({ ...base, sudoersReady: () => true }).awakeReady, true);
  assert.equal(uiCaps({ ...base, sudoersReady: () => true, awakeLid: false }).awakeLid, false);
  let asked = false;
  const c = uiCaps({ ...base, mode: 'server', sudoersReady: () => ((asked = true), true) });
  assert.equal(c.awakeReady, false);
  assert.equal(asked, false);
});

test('a shared server with everything set up (our own setup)', () => {
  const c = uiCaps({
    ...base, mode: 'server', multiplayer: true, person: { admin: true }, linkedServer: 'https://x.example', mobileListening: true,
    pushConfigured: true, dictationInstalled: true, loginVaults: true, vaultProviders: 2, incognito: true,
  });
  assert.deepEqual(c, {
    multiplayer: true, admin: true, serverLinked: false, mobile: true, push: true, dictation: true, voice: true,
    logins: true, vault: true, awakeReady: false, awakeLid: true, incognito: true, bots: false, mesh: false,
  });
});

test('multiplayer: only the admin is admin; logins and vault are server features', () => {
  assert.equal(uiCaps({ ...base, mode: 'server', multiplayer: true, person: { admin: false } }).admin, false);
  assert.equal(uiCaps({ ...base, mode: 'server', multiplayer: true, person: null }).admin, false);
  assert.equal(uiCaps({ ...base, loginVaults: true, vaultProviders: 1, incognito: true }).logins, false);
  assert.equal(uiCaps({ ...base, vaultProviders: 1 }).vault, false);
});

test('voice input off: the person\'s own switch, next to whether transcription is set up', () => {
  const c = uiCaps({ ...base, dictationInstalled: true, voice: false });
  assert.equal(c.dictation, true);
  assert.equal(c.voice, false);
});
