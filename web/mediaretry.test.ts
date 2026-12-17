import assert from "node:assert/strict";
import { test } from "node:test";
import { RETRY_DELAYS, retryDelay, retrySrc } from "./mediaretry.ts";

test("retryDelay grows and then stops", () => {
  assert.equal(retryDelay(0), 1000);
  assert.equal(retryDelay(RETRY_DELAYS.length - 1), 60000);
  assert.equal(retryDelay(RETRY_DELAYS.length), null);
  assert.equal(retryDelay(-1), null);
});

test("retrySrc asks the server again with a new address", () => {
  const src = "/media?path=%2Fhome%2Fa%2Fui-walkthroughs%2Fx.png";
  assert.equal(retrySrc(src, 0), src);
  assert.equal(retrySrc(src, 2), `${src}&retry=2`);
  assert.equal(retrySrc("/x.png", 1), "/x.png?retry=1");
});

test("retrySrc keeps local previews as they are", () => {
  assert.equal(retrySrc("blob:http://localhost/abc", 3), "blob:http://localhost/abc");
  assert.equal(retrySrc("data:image/png;base64,AAAA", 3), "data:image/png;base64,AAAA");
});
