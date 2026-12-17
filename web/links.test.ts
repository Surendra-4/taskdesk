import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Task } from './api.ts';
import { appPage, linksInServerBrowser, localhostIsMac, plainClick, previewable, safeHref, serverBrowserUrl } from './links.ts';

const o = 'https://td.example.com';
const t = (place?: string) => ({ id: 'a', place }) as Task;

test('only my server tasks in server mode send links to the server browser', () => {
  assert.equal(linksInServerBrowser(true, t(), true), true);
  assert.equal(linksInServerBrowser(true, t('gpu-box'), true), true);
  assert.equal(linksInServerBrowser(true, t('my-mac'), true), false);
  assert.equal(linksInServerBrowser(false, t(), true), false);
  assert.equal(linksInServerBrowser(true, t(), false), false);
  assert.equal(linksInServerBrowser(true, null, true), false);
});

test('web addresses go, Taskdesk pages, files and other schemes stay', () => {
  assert.equal(serverBrowserUrl('https://github.com/x/pull/1', o), 'https://github.com/x/pull/1');
  assert.equal(serverBrowserUrl('http://localhost:5173/', o), 'http://localhost:5173/');
  assert.equal(serverBrowserUrl('/api/media/x.png', o), null);
  assert.equal(serverBrowserUrl(`${o}/api/media/x.png`, o), null);
  assert.equal(serverBrowserUrl('file:///Users/x/a.mp4', o), null);
  assert.equal(serverBrowserUrl('mailto:a@b.c', o), null);
  assert.equal(serverBrowserUrl('', o), null);
});

test('a modified or middle click opens on this device', () => {
  const c = { button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false };
  assert.equal(plainClick(c), true);
  assert.equal(plainClick({ ...c, metaKey: true }), false);
  assert.equal(plainClick({ ...c, ctrlKey: true }), false);
  assert.equal(plainClick({ ...c, button: 1 }), false);
});

test('previewable: claude.ai pages (and an old chat\'s *.ts.net page), localhost only when it is the Mac', () => {
  assert.equal(previewable('https://box.tailXXXX.ts.net:5701/', false), true);
  assert.equal(previewable('https://box.tailXXXX.ts.net', false), true);
  assert.equal(previewable('https://claude.ai/public/artifacts/abc', false), true);
  assert.equal(previewable('http://localhost:5173/', true), true);
  assert.equal(previewable('http://127.0.0.1:5173/x', true), true);
  assert.equal(previewable('http://localhost:5173/', false), false);
  assert.equal(previewable('https://github.com/x/pull/1', true), false);
  assert.equal(previewable('https://example.com/', true), false);
  assert.equal(previewable('http://box.tailXXXX.ts.net/', true), false);
});

test('localhostIsMac: server mode only on the place my-mac, Mac mode on this Mac', () => {
  assert.equal(localhostIsMac(true, { place: 'my-mac' }), true);
  assert.equal(localhostIsMac(true, { place: 'mac' }), false);
  assert.equal(localhostIsMac(true, {}), false);
  assert.equal(localhostIsMac(false, {}), true);
  assert.equal(localhostIsMac(false, { place: 'mac' }), true);
  assert.equal(localhostIsMac(false, { place: 'gpu-box' }), false);
  assert.equal(localhostIsMac(false, null), false);
});

test('previewNavKey: back, forward and the start page; plain or Alt keys do nothing', async () => {
  const { previewNavKey } = await import('./links.ts');
  const k = (key: string, o: Partial<KeyboardEvent> = {}) => previewNavKey({ key, metaKey: true, ctrlKey: false, shiftKey: false, altKey: false, ...o });
  assert.equal(k('['), null, "⌘[ is Back between tasks, not the preview's");
  assert.equal(k('ArrowLeft'), 'back');
  assert.equal(k(']'), null);
  assert.equal(k('ArrowRight'), 'forward');
  assert.equal(k('ArrowUp'), 'start');
  assert.equal(k('ArrowLeft', { metaKey: false }), null);
  assert.equal(k('ArrowLeft', { altKey: true }), null);
  assert.equal(k('ArrowUp', { shiftKey: true }), null);
});

test('a link to a Taskdesk page opens here in the app (link chips and Markdown links in cards and messages)', () => {
  assert.equal(appPage('#/settings/voice'), true);
  assert.equal(appPage('#/todos'), true);
  assert.equal(appPage('https://example.com/#/settings'), false);
  assert.equal(appPage('/preview/a.png'), false);
  assert.equal(appPage('#top'), false);
  assert.equal(appPage(null), false);
  assert.equal(appPage(undefined), false);
});

test('safeHref: allows http(s), mailto, taskdesk, app routes and previews; rejects javascript:, data:, vbscript: and control chars', () => {
  assert.equal(safeHref('https://example.com/path?q=1#h'), 'https://example.com/path?q=1#h');
  assert.equal(safeHref('http://localhost:5173/'), 'http://localhost:5173/');
  assert.equal(safeHref('mailto:user@example.com'), 'mailto:user@example.com');
  assert.equal(safeHref('taskdesk://netshare/abcdef123456'), 'taskdesk://netshare/abcdef123456');
  assert.equal(safeHref('#/settings/connectors'), '#/settings/connectors');
  assert.equal(safeHref('/preview/tok123/index.html'), '/preview/tok123/index.html');
  assert.equal(safeHref('/s/abcdef123456/'), '/s/abcdef123456/');
  assert.equal(safeHref('  https://example.com  '), 'https://example.com');
  for (const bad of [
    'javascript:alert(1)',
    'JAVASCRIPT:alert(1)',
    '  javascript:alert(document.domain)',
    'java\tscript:alert(1)',
    'java\nscript:alert(1)',
    '\u0000javascript:alert(1)',
    'vbscript:msgbox(1)',
    'data:text/html,<script>alert(1)</script>',
    'blob:https://example.com/123',
    'file:///etc/passwd',
    '//evil.example/x',
    'https://',
    '',
    '   ',
  ]) {
    assert.equal(safeHref(bad), null, `should reject ${JSON.stringify(bad)}`);
  }
  assert.equal(safeHref(null), null);
  assert.equal(safeHref(undefined), null);
});

test('link choice: In the app is a stored choice like the others', async () => {
  const { isHow, linkChoice, rememberLinkChoice, forgetLinkChoice } = await import('./links.ts');
  assert.equal(isHow('app'), true);
  assert.equal(isHow('server'), true);
  assert.equal(isHow('here'), true);
  assert.equal(isHow('tab'), false);
  assert.equal(isHow(null), false);
  const store = () => {
    const m = new Map<string, string>();
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
  };
  const g = globalThis as { sessionStorage?: unknown; localStorage?: unknown };
  const before = [g.sessionStorage, g.localStorage];
  g.sessionStorage = store();
  g.localStorage = store();
  try {
    assert.equal(linkChoice(), null);
    rememberLinkChoice('app', 'forever');
    assert.equal(linkChoice(), 'app');
    rememberLinkChoice('server', 'session');
    assert.equal(linkChoice(), 'server');
    forgetLinkChoice();
    assert.equal(linkChoice(), null);
  } finally {
    [g.sessionStorage, g.localStorage] = before;
  }
});

