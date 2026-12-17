import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const cs = await import('./chromestore.ts');

const xml = (v: string) =>
  `<?xml version="1.0" encoding="UTF-8"?><gupdate xmlns="http://www.google.com/update2/response" protocol="2.0"><app appid="${'a'.repeat(32)}" status="ok"><updatecheck codebase="https://example.com/x.crx" status="ok" version="${v}"/></app></gupdate>`;
const fakeFetch = (body: string, ok = true) => (async () => ({ ok, text: async () => body })) as unknown as typeof fetch;
const ID = cs.CHROME_STORE_ID;

test.beforeEach(() => {
  delete process.env.TASKDESK_CHROME_STORE_VERSION;
  cs._resetStoreVersion();
});

test('cmpVersion and parseUpdateCheck', () => {
  assert.equal(cs.cmpVersion('0.5.1.1', '0.5.0.999'), 1);
  assert.equal(cs.cmpVersion('0.5.0.999', '0.5.0.4'), 1);
  assert.equal(cs.cmpVersion('0.5', '0.5.0.0'), 0);
  assert.equal(cs.cmpVersion('0.4.9.999', '0.5.0'), -1);
  assert.equal(cs.parseUpdateCheck(xml('0.5.0.4')), '0.5.0.4');
  assert.equal(cs.parseUpdateCheck('<gupdate><app status="error-unknownApplication"/></gupdate>'), null);
});

test('a gated feature stays off until the store has its version, unless the connected extension has it', async () => {
  const need = cs.EXT_NEEDS.relayV2;
  const before = '0.4.9.999';
  (cs.EXT_NEEDS as Record<string, string>).relayV2 = '0.6.0';
  try {
    assert.equal(await cs.refreshStoreVersion(ID, 1_000, fakeFetch(xml('0.5.1.999'))), '0.5.1.999');
    assert.equal(cs.extFeatureOn('relayV2'), false);
    assert.equal(cs.extFeatureOn('relayV2', '0.5.1.999'), false);
    assert.equal(cs.extFeatureOn('relayV2', '0.6.0.1'), true); // a beta of the extension, or an update that came early
    assert.match(cs.notInStoreText('relayV2'), /needs Taskdesk for Chrome 0\.6\.0.*still has 0\.5\.1\.999/);
    // Within 6 hours the answer is reused; after that the store is asked again.
    assert.equal(await cs.refreshStoreVersion(ID, 2_000, fakeFetch(xml('0.6.0.999'))), '0.5.1.999');
    assert.equal(await cs.refreshStoreVersion(ID, 1_000 + 6 * 3600_000, fakeFetch(xml('0.6.0.999'))), '0.6.0.999');
    assert.equal(cs.extFeatureOn('relayV2'), true);
  } finally {
    (cs.EXT_NEEDS as Record<string, string>).relayV2 = need;
  }
  assert.equal(cs.extFeatureOn('relayV2', before), true, 'the store baseline has relayV2');
});

test('offline or a bad answer keeps the baseline; the env override wins and skips the check', async () => {
  const boom = (async () => { throw new Error('offline'); }) as unknown as typeof fetch;
  assert.equal(await cs.refreshStoreVersion(ID, 1_000, boom), cs.STORE_BASELINE);
  cs._resetStoreVersion();
  assert.equal(await cs.refreshStoreVersion(ID, 1_000, fakeFetch(xml('0.4.0.1'))), cs.STORE_BASELINE); // never older
  process.env.TASKDESK_CHROME_STORE_VERSION = '0.6.0.999';
  let asked = false;
  await cs.refreshStoreVersion(ID, 1_000, (async () => { asked = true; return { ok: true, text: async () => '' }; }) as unknown as typeof fetch);
  assert.equal(asked, false);
  assert.equal(cs.storeVersion(), '0.6.0.999');
});

test('the extension in the repo has every gated feature, and the baseline has them too', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '../chrome-extension/extension/manifest.json'), 'utf8')) as { version: string };
  for (const [f, need] of Object.entries(cs.EXT_NEEDS)) {
    assert.ok(cs.cmpVersion(manifest.version, need) >= 0, `${f} needs ${need}, manifest has ${manifest.version}`);
    assert.ok(cs.cmpVersion(cs.STORE_BASELINE, need) >= 0, `${f} needs ${need}, newer than the live store version`);
  }
  assert.match(cs.STORE_BASELINE, /^\d+\.\d+\.\d+\.\d+$/, 'four numbers, from Taskdesk\'s version');
  assert.ok(/^[a-p]{32}$/.test(cs.CHROME_STORE_ID) && cs.CHROME_STORE_ID !== cs.LEGACY_STORE_ID);
  assert.ok(cs.CHROME_BETA_ID === '' || /^[a-p]{32}$/.test(cs.CHROME_BETA_ID));
});

test('the beta item: a beta or edge server points to it only once it is live', async () => {
  await cs.refreshStoreVersion(cs.CHROME_STORE_ID, 1_000, fakeFetch(xml('0.5.0.999')));
  assert.equal(cs.storeChannel('stable'), 'stable');
  if (!cs.CHROME_BETA_ID) {
    assert.equal(cs.betaLive(), false, 'no beta item yet');
    assert.equal(cs.storeChannel('beta'), 'stable');
    return;
  }
  const none = fakeFetch('<gupdate><app status="error-unknownApplication"/></gupdate>');
  await cs.refreshStoreVersion(cs.CHROME_BETA_ID, 1_000, none);
  assert.equal(cs.betaLive(), false);
  assert.equal(cs.storeChannel('beta'), 'stable'); // nothing to install from the beta item yet
  assert.equal(cs.storeVersion(cs.CHROME_BETA_ID), '0.5.0.999');
  await cs.refreshStoreVersion(cs.CHROME_BETA_ID, 1_000 + 10 * 60_000, fakeFetch(xml('0.5.1.1')));
  assert.equal(cs.betaLive(), true);
  assert.equal(cs.storeChannel('beta'), 'beta');
  assert.equal(cs.storeChannel('edge'), 'beta');
  assert.equal(cs.storeChannel(undefined), 'beta');
  assert.equal(cs.storeVersion(cs.CHROME_BETA_ID), '0.5.1.1');
  assert.equal(cs.storeVersion(), '0.5.0.999');
});

test('storeChecked: false until the store answered or failed once, so the status can wait for the first answer (#4672)', async () => {
  const BETA = cs.CHROME_BETA_ID;
  assert.equal(cs.storeChecked(ID), false);
  assert.equal(cs.storeChecked(BETA), false);
  assert.equal(cs.storeChannel('beta'), 'stable', 'before the first answer the beta item is not live yet');
  await cs.refreshStoreVersion(BETA, Date.now(), fakeFetch(xml('0.5.1.2')));
  await cs.refreshStoreVersion(ID, Date.now(), fakeFetch('', false));
  assert.equal(cs.storeChecked(BETA), true);
  assert.equal(cs.storeChecked(ID), true, 'a failed check counts as checked (it retries in 10 minutes)');
  assert.equal(cs.storeChannel('beta'), 'beta');
  assert.equal(cs.storeChecked(''), true, 'no item: nothing to wait for');
  cs._resetStoreVersion();
  process.env.TASKDESK_CHROME_STORE_VERSION = '0.5.1';
  assert.equal(cs.storeChecked(ID), true, 'the override skips the check');
});
