import test from 'node:test';
import assert from 'node:assert/strict';
import { MS_DEVICE_PAGE, msDeviceOf } from './msdevice.ts';

const MSAL =
  '\x1b[2m$ taskdesk login microsoft-work\x1b[0m\r\nSign in as a@work.example: open the link below and enter the code.\r\n\r\nTo sign in, use a web browser to open the page https://microsoft.com/devicelogin and enter the code \x1b[1mFQK8L2XMP\x1b[0m to authenticate.\r\n';

test("msDeviceOf: the code and Microsoft's page from MSAL's line; done and ok from the exit code", () => {
  assert.deepEqual(msDeviceOf(MSAL, null), { code: 'FQK8L2XMP', url: 'https://microsoft.com/devicelogin', done: false, ok: false });
  assert.deepEqual(msDeviceOf(MSAL, 0), { code: 'FQK8L2XMP', url: 'https://microsoft.com/devicelogin', done: true, ok: true });
});

test("msDeviceOf: no code yet; a later code wins; a failure says the kit's last line", () => {
  assert.deepEqual(msDeviceOf('$ taskdesk login microsoft-work\r\n', null), { code: null, url: MS_DEVICE_PAGE, done: false, ok: false });
  const again = `${MSAL}To sign in, use a web browser to open the page https://www.microsoft.com/link and enter the code ABCD2345 to authenticate.\r\n`;
  const r = msDeviceOf(again, null);
  assert.equal(r.code, 'ABCD2345');
  assert.equal(r.url, 'https://www.microsoft.com/link');
  const failed = msDeviceOf(`${MSAL}microsoft-work: the Microsoft login did not finish (exit 1).\r\n\x1b[2m[exited with code 1]\x1b[0m\r\n`, 1);
  assert.equal(failed.done, true);
  assert.equal(failed.ok, false);
  assert.equal(failed.error, 'microsoft-work: the Microsoft login did not finish (exit 1).');
});

test("msDeviceOf: an address that is not Microsoft's own is never the page", () => {
  for (const bad of ['https://evil.example.com/devicelogin', 'http://microsoft.com/devicelogin', 'https://microsoft.com.evil.example/x', 'https://name:pw@microsoft.com/devicelogin', 'https://microsoft.com:8443/devicelogin']) { // private-scan: allow a URL with a user part, not a mail address
    const out = `To sign in, use a web browser to open the page ${bad} and enter the code ABCD2345 to authenticate.\n`;
    assert.equal(msDeviceOf(out, null).url, MS_DEVICE_PAGE, bad);
    assert.equal(msDeviceOf(out, null).code, 'ABCD2345');
  }
});
