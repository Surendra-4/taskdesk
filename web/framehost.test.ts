import assert from 'node:assert/strict';
import { test } from 'node:test';
import { framePlace, shownAddress } from './framehost.ts';

const O = 'https://box.example.com';
const start = '/preview/AbCdEfGhIjKlMnOpQrStUv/index.html';

test('the page may say where it is only under its own preview token', () => {
  assert.equal(framePlace(start, `${O}/preview/AbCdEfGhIjKlMnOpQrStUv/docs/a.html#x`, O), `${O}/preview/AbCdEfGhIjKlMnOpQrStUv/docs/a.html#x`);
  for (const bad of [
    "javascript:fetch('/api/tasks')",
    `${O}/preview/OtherTokenOtherToken12/x.html`,
    `${O}/api/tasks`,
    'https://evil.example/preview/AbCdEfGhIjKlMnOpQrStUv/x.html',
    'data:text/html,<script>1</script>',
    'not a url',
    `${O}/preview/AbCdEfGhIjKlMnOpQrStUvX/x.html`,
  ])
    assert.equal(framePlace(start, bad, O), null, bad);
});

test('the address bar shows a file as its path in the folder, a web page as its address', () => {
  assert.equal(shownAddress(`${O}/preview/AbCdEfGhIjKlMnOpQrStUv/docs/a%20b.html#x`, start), '/docs/a b.html#x');
  assert.equal(shownAddress(`${O}/preview/AbCdEfGhIjKlMnOpQrStUv/`, start), '/');
  assert.equal(shownAddress('https://example.com/a?b=1', 'https://example.com/'), 'https://example.com/a?b=1');
});
