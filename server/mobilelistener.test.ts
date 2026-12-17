import test from 'node:test';
import assert from 'node:assert/strict';
import { phoneListenerWanted } from './mobile.ts';

test('the phone listener: the real service opens it, a second instance on another port does not', () => {
  assert.equal(phoneListenerWanted({}), true);
  assert.equal(phoneListenerWanted({ TASKDESK_PORT: '5270' }), true);
  // A test instance (SETUP.md: TASKDESK_DATA=/tmp/td-test TASKDESK_PORT=5271) must not take the phone port.
  assert.equal(phoneListenerWanted({ TASKDESK_PORT: '5271' }), false);
  // Asked for on purpose: a port of its own, or the switch.
  assert.equal(phoneListenerWanted({ TASKDESK_PORT: '5290', TASKDESK_MOBILE_PORT: '6272' }), true);
  assert.equal(phoneListenerWanted({ TASKDESK_PORT: '5271', TASKDESK_MOBILE: '1' }), true);
  // The desktop app's own service may move off 5270 when it is taken: still the person's real install.
  assert.equal(phoneListenerWanted({ TASKDESK_PORT: '5280', TASKDESK_DESKTOP: '0.3.2' }), true);
  assert.equal(phoneListenerWanted({ TASKDESK_MOBILE: '0' }), false);
});
