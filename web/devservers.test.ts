import { test } from 'node:test';
import assert from 'node:assert/strict';
import { devFixAsk, devServerFor, devStartTarget, isNotListeningDetail, logTail, shareErrorDetail, type DevServer } from './devservers.ts';

const s = (name: string, port: number | null, url: string | null, configured = true): DevServer => ({ name, port, url, running: false, startedAt: null, configured });

test('matches by origin first', () => {
  const list = [s('web', 5774, 'https://host.example.com:5774'), s('api', 5775, 'https://host.example.com:5775')];
  assert.equal(devServerFor('https://host.example.com:5775/v1/models', list)?.name, 'api');
});

test('local addresses match by port', () => {
  const list = [s('web', 3000, 'http://localhost:3000')];
  assert.equal(devServerFor('http://127.0.0.1:3000/', list)?.name, 'web');
  assert.equal(devServerFor('http://localhost:3001/', list), null);
});

test('another host with the same port does not match', () => {
  const list = [s('web', 5774, 'https://host.example.com:5774')];
  assert.equal(devServerFor('https://other.example.com:5774/', list), null);
});

test('only configured servers, only one per port', () => {
  assert.equal(devServerFor('http://localhost:3000/', [s('old', 3000, 'http://localhost:3000', false)]), null);
  assert.equal(devServerFor('http://localhost:3000/', [s('a', 3000, null), s('b', 3000, null)]), null);
});

test('bad page urls and other schemes give nothing', () => {
  assert.equal(devServerFor('not a url', [s('web', 3000, null)]), null);
  assert.equal(devServerFor('file:///tmp/x.html', [s('web', 3000, null)]), null);
});

test('logTail keeps the last lines', () => {
  assert.equal(logTail('a\nb\nc\n\n', 2), 'b\nc');
  assert.equal(logTail(undefined), '');
});

test('devFixAsk names the server, the error and the log', () => {
  const t = devFixAsk({ name: 'web', url: 'http://localhost:3000', error: 'It stopped.', log: 'Error: no such file' });
  assert.match(t, /"web"/);
  assert.match(t, /It stopped\./);
  assert.match(t, /```\nError: no such file\n```/);
  assert.doesNotMatch(devFixAsk({ name: 'web', url: 'x', error: 'e', log: '' }), /```/);
});

test("devServerFor: a share link matches the dev server whose url is the same share, in any form", () => {
  const servers = [
    { name: "web", port: 5173, url: "taskdesk://netshare/0123456789abcdef", running: true, startedAt: 1, configured: true },
    { name: "api", port: 8080, url: "taskdesk://netshare/fedcba9876543210", running: true, startedAt: 1, configured: true },
  ];
  assert.equal(devServerFor("http://0123456789abcdef.share.localhost:23456/x", servers)?.name, "web");
  assert.equal(devServerFor("https://box.example.com/s/fedcba9876543210/", servers)?.name, "api");
  assert.equal(devServerFor("taskdesk://netshare/0123456789abcdef", servers)?.name, "web");
  assert.equal(devServerFor("taskdesk://netshare/aaaaaaaaaaaaaaaa", servers), null);
});

test('devStartTarget resolves autoPort share links and port changes for this client', () => {
  const origin = 'http://127.0.0.1:38649';
  assert.equal(
    devStartTarget('taskdesk://netshare/fedcba9876543210', 'http://0123456789abcdef.share.localhost:38649/', origin),
    'http://fedcba9876543210.share.localhost:38649/',
  );
  assert.equal(
    devStartTarget('taskdesk://netshare/0123456789abcdef', 'http://0123456789abcdef.share.localhost:38649/', origin),
    null,
  );
  assert.equal(
    devStartTarget('http://localhost:5174/', 'http://localhost:5173/', origin),
    'http://localhost:5174/',
  );
  assert.equal(
    devStartTarget('http://localhost:5173/', 'http://localhost:5173/', origin),
    null,
  );
});

test('shareErrorDetail keeps short plain-text proxy errors and ignores HTML or oversized bodies', () => {
  assert.equal(
    shareErrorDetail('  The server on port 5412 returned an invalid or broken response (HPE_INVALID_CONTENT_LENGTH).\n'),
    'The server on port 5412 returned an invalid or broken response (HPE_INVALID_CONTENT_LENGTH).',
  );
  assert.equal(shareErrorDetail('<!doctype html><html><body>502 Bad Gateway</body></html>'), '');
  assert.equal(shareErrorDetail('<html><body>err</body></html>'), '');
  assert.equal(shareErrorDetail('x'.repeat(600)), '');
  assert.equal(isNotListeningDetail('Nothing is listening on port 5412.'), true);
  assert.equal(isNotListeningDetail('The server on port 5412 returned an invalid or broken response.'), false);
});

test('devFixAsk distinguishes a running server that failed to serve from one that failed to start', () => {
  const running = devFixAsk({
    name: 'preview',
    url: 'taskdesk://netshare/0123456789abcdef',
    error: 'HPE_INVALID_CONTENT_LENGTH',
    log: '[preview] ready',
    running: true,
  });
  assert.match(running, /is running, but the page did not load: HPE_INVALID_CONTENT_LENGTH/);
  assert.match(running, /restart it if needed/);
});
