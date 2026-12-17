import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildsOfNotes, channelBuilds, joinActions, phoneChannels, trackReport, type ChannelBuilds } from './track.ts';

const NOTES = 'Stable from v0.3.2-beta.2. iPhone build: 2116. Android: 1.0.182 (182). Desktop app: desktop-v0.3.74.';
const builds: ChannelBuilds = { stable: { ios: 2100, android: 170 }, beta: { ios: 2116, android: 182 } };

test('the builds a release names', () => {
  assert.deepEqual(buildsOfNotes(NOTES), { ios: 2116, android: 182 });
  assert.deepEqual(buildsOfNotes('Beta of 0.3.3. iPhone build: -. Android: -. Desktop app: -.'), {});
  assert.deepEqual(buildsOfNotes(null), {});
  // Since #1008 the versionName is package.json's ("Android: 0.3.4 (201)", release-lib buildsLine); "(build 201)" reads too.
  assert.deepEqual(buildsOfNotes('Beta of 0.3.4. iPhone build: 2140. Android: 0.3.4 (201). Desktop app: desktop-v0.3.120.'), { ios: 2140, android: 201 });
  assert.deepEqual(buildsOfNotes('Beta of 0.3.4. iPhone build: 2140. Android: 0.3.4 (build 201). Desktop app: desktop-v0.3.120.'), { ios: 2140, android: 201 });
});

test('channel builds: stable is the newest release, beta the newest beta or release', () => {
  const b = channelBuilds([
    { tag_name: 'v0.3.2', body: NOTES },
    { tag_name: 'v0.3.3-beta.1', body: 'Beta of 0.3.3. iPhone build: 2130. Android: 1.0.190 (190).' },
    { tag_name: 'desktop-v0.3.74', body: '' },
  ]);
  assert.equal(b.stable?.ios, 2116);
  assert.equal(b.beta?.ios, 2130);
  assert.equal(b.beta?.android, 190);
});

test('which channels a phone build can be on', () => {
  assert.deepEqual(phoneChannels('ios', 2090, builds), ['stable']);
  assert.deepEqual(phoneChannels('ios', 2100, builds), ['stable']);
  assert.deepEqual(phoneChannels('ios', 2110, builds), ['beta']);
  assert.deepEqual(phoneChannels('ios', 2116, builds), ['beta', 'edge']);
  assert.deepEqual(phoneChannels('ios', 2200, builds), ['edge']);
  // the beta has nothing newer than stable: the same build is on both
  const same: ChannelBuilds = { stable: { ios: 2100 }, beta: { ios: 2100 } };
  assert.deepEqual(phoneChannels('ios', 2100, same), ['stable', 'beta', 'edge']);
  assert.deepEqual(phoneChannels('android', 175, builds), ['beta']);
});

test('the store tells stable from the test tracks', () => {
  assert.deepEqual(phoneChannels('ios', 2100, { stable: { ios: 2100 }, beta: { ios: 2100 } }, 'store'), ['stable']);
  assert.deepEqual(phoneChannels('ios', 2100, { stable: { ios: 2100 }, beta: { ios: 2100 } }, 'testflight'), ['beta', 'edge']);
});

test('unknown when there is nothing to compare', () => {
  assert.deepEqual(phoneChannels('ios', 0, builds), []);
  assert.deepEqual(phoneChannels('ios', 2100, {}), []);
  assert.equal(trackReport('beta', 'ios', 2100, {}).state, 'unknown');
});

test('on the track: no warning', () => {
  const r = trackReport('beta', 'ios', 2110, builds);
  assert.equal(r.state, 'ok');
  assert.equal(r.warning, undefined);
  assert.deepEqual(r.actions, []);
});

test('off the track: warning, switch and the way to the right build', () => {
  const r = trackReport('beta', 'ios', 2090, builds);
  assert.equal(r.state, 'mismatch');
  assert.match(r.warning ?? '', /Stable/);
  assert.deepEqual(r.actions[0], { kind: 'switch', channel: 'stable', label: 'Switch the server and the desktop app to Stable' });
  assert.equal(r.actions[1].kind, 'link');
  assert.match((r.actions[1] as { url: string }).url, /testflight/);
});

test('edge means asking the team, stable the store', () => {
  // without a configured address the people ask in the Discussions
  assert.match((joinActions('android', 'edge')[0] as { url: string }).url, /discussions$/);
  assert.match((joinActions('android', 'stable')[0] as { url: string }).url, /play\.google\.com/);
  assert.match((joinActions('ios', 'stable')[0] as { url: string }).url, /^https:/);
  // the iPhone app is on the App Store: stable opens its page (unless a fork sets its own), beta the public TestFlight
  if (!process.env.TASKDESK_APP_STORE_URL) assert.match((joinActions('ios', 'stable')[0] as { url: string }).url, /^https:\/\/apps\.apple\.com\/app\/id\d+$/);
  assert.match((joinActions('ios', 'beta')[0] as { url: string }).url, /testflight\.apple\.com\/join\//);
});

test('desktop stable keeps the public phone beta above its stable builds', () => {
  const b = channelBuilds([
    { tag_name: 'v0.5.0', body: 'iPhone build: 2163. Android: 0.4.0 (223).\nPlatforms: server,desktop' },
    { tag_name: 'v0.5.0-beta.3', body: 'iPhone build: 2200. Android: 0.4.0 (223).\nPlatforms: server,desktop' },
    { tag_name: 'v0.5.0-beta.2', body: 'iPhone build: 2200. Android: 0.4.0 (223).\nPlatforms: server,desktop,ios' },
  ]);
  assert.deepEqual(b, { stable: { ios: 2163, android: 223 }, beta: { ios: 2200, android: 223 } });
  assert.equal(trackReport('beta', 'ios', 2200, b, 'testflight').state, 'ok');
  assert.equal(trackReport('stable', 'android', 223, b).state, 'ok');
});
