import { test } from 'node:test';
import assert from 'node:assert/strict';
import { quietInPage } from './quiet.ts';

/** A page with media elements, enough DOM for quietInPage. */
function fakePage(n: number) {
  let onPlay: ((e: { target: unknown }) => void) | null = null;
  const media = Array.from({ length: n }, () => {
    const m = {
      paused: false,
      isConnected: true,
      plays: 0,
      pause() {
        m.paused = true;
      },
      play() {
        m.paused = false;
        m.plays++;
        onPlay?.({ target: m });
        return Promise.resolve();
      },
    };
    return m;
  });
  const g = globalThis as unknown as Record<string, unknown>;
  g.window = {};
  g.document = {
    querySelectorAll: () => media,
    addEventListener: (type: string, fn: (e: { target: unknown }) => void, capture: boolean) => {
      assert.equal(type, 'play');
      assert.equal(capture, true, 'play does not bubble: caught on the way down');
      onPlay = fn;
    },
  };
  return media;
}

test('hidden: playing media pause; shown: what it paused plays on, the rest stays paused', () => {
  const [a, b] = fakePage(2);
  b.paused = true; // the person paused this one
  assert.equal(quietInPage(true), 1);
  assert.equal(a.paused, true);
  assert.equal(quietInPage(false), 1);
  assert.equal(a.paused, false);
  assert.equal(b.paused, true, 'a video the person paused does not start');
});

test('media that start while hidden (autoplay, the next track) pause too, and play on when shown', () => {
  const [a] = fakePage(1);
  a.paused = true;
  quietInPage(true);
  void a.play();
  assert.equal(a.paused, true);
  quietInPage(false);
  assert.equal(a.paused, false);
  void a.play();
  assert.equal(a.paused, false, 'shown: playing is the page’s own business again');
});

test('a medium gone from the page is not played again', () => {
  const [a] = fakePage(1);
  quietInPage(true);
  a.isConnected = false;
  quietInPage(false);
  assert.equal(a.paused, true);
});

test('it runs as its own source (the webview and the shim run its text)', () => {
  assert.doesNotThrow(() => new Function(`return (${quietInPage.toString()})`)());
});
