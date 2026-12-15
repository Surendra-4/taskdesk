import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CARD_HOLD_MS, cardHolds, DEFAULT_SENSITIVE, droppedSites, IDLE_WIPE_MS, loadSensitive, normPattern, planWipe, saveSensitive, sensitiveSiteOf, sensitiveSiteOfUrl, SIGNIN_HOLD_MS, SiteTrail, storageHostsOnDisk, wipeLog, wipeOffline } from './sensitive.ts';
import type { Cookie } from './sitefilter.ts';

const S = DEFAULT_SENSITIVE;
const ck = (domain: string, name = 'sid'): Cookie => ({ name, value: 'secret-value', domain, path: '/' });

test('matching: a pattern covers itself and its subdomains, nothing else', () => {
  assert.equal(sensitiveSiteOf('dash.cloudflare.com', S), 'cloudflare.com');
  assert.equal(sensitiveSiteOf('.cloudflare.com', S), 'cloudflare.com');
  assert.equal(sensitiveSiteOf('manager.us.ovhcloud.com', S), 'ovhcloud.com');
  assert.equal(sensitiveSiteOf('www.ovh.com', S), 'ovh.com');
  assert.equal(sensitiveSiteOf('dashboard.stripe.com', S), 'stripe.com');
  const own = [...S, 'app.example.com'];
  assert.equal(sensitiveSiteOf('app.example.com', own), 'app.example.com');
  assert.equal(sensitiveSiteOf('staging.example.com', own), null, 'only the prod admin, not the whole domain');
  assert.equal(sensitiveSiteOf('example.com', own), null);
  assert.equal(sensitiveSiteOf('.admin.google.com', S), 'admin.google.com');
  assert.equal(sensitiveSiteOf('.google.com', S), null, 'the Google account itself is not on the list');
  assert.equal(sensitiveSiteOf('mail.google.com', S), null);
  assert.equal(sensitiveSiteOf('notcloudflare.com', S), null);
  assert.equal(sensitiveSiteOf('cloudflare.com.evil.net', S), null);
  assert.equal(sensitiveSiteOf('challenges.cloudflare.com', S), null, "Cloudflare's bot check is kept");
});

test('matching: the most specific pattern wins; URLs by host', () => {
  assert.equal(sensitiveSiteOf('admin.google.com', ['google.com', 'admin.google.com']), 'admin.google.com');
  assert.equal(sensitiveSiteOfUrl('https://dash.cloudflare.com/abc/dns', S), 'cloudflare.com');
  assert.equal(sensitiveSiteOfUrl('https://example.com/?to=https://stripe.com', S), null);
  assert.equal(sensitiveSiteOfUrl('chrome-extension://x/popup.html', S), null);
  assert.equal(sensitiveSiteOfUrl('not a url', S), null);
});

test('patterns: typed sites are normalized, junk is refused', () => {
  assert.equal(normPattern('https://Dash.Cloudflare.com/login'), 'dash.cloudflare.com');
  assert.equal(normPattern('*.stripe.com'), 'stripe.com');
  assert.equal(normPattern('admin.google.com'), 'admin.google.com');
  assert.equal(normPattern('localhost'), null);
  assert.equal(normPattern(''), null);
  assert.equal(normPattern('a b.com'), null);
});

test('patterns: a site on a non-Latin domain (.рф, .中国) is kept as Chrome names it (punycode), typed with or without https://', () => {
  assert.equal(normPattern('https://сбербанк.рф/'), 'xn--80abap1arsf.xn--p1ai');
  assert.equal(normPattern('сбербанк.рф'), 'xn--80abap1arsf.xn--p1ai');
  assert.equal(normPattern('*.Сбербанк.РФ/login'), 'xn--80abap1arsf.xn--p1ai');
  assert.equal(normPattern('www.gov.cn.xn--fiqs8s'), 'www.gov.cn.xn--fiqs8s');
  assert.equal(normPattern('https://xn--h2brj9c.xn--h2brj9c/'), 'xn--h2brj9c.xn--h2brj9c');
  for (const bad of ['localhost', 'not a site', 'рф', 'xn--p1ai', 'a.xn--', 'a.xn--p1ai-', '127.0.0.1', '１２７.０.０.１']) assert.equal(normPattern(bad), null, bad);
  assert.equal(sensitiveSiteOfUrl('https://online.сбербанк.рф/x', [normPattern('сбербанк.рф')!]), 'xn--80abap1arsf.xn--p1ai');
});

test('plan: a site without a tab is wiped at the end of a turn, one with a tab is left alone', () => {
  const since = new Map<string, number>();
  const plan = planWipe({
    cookies: [ck('dash.cloudflare.com'), ck('.cloudflare.com', 'auth'), ck('.stripe.com'), ck('.github.com'), ck('challenges.cloudflare.com', 'cf')],
    tabs: ['https://dashboard.stripe.com/payments', 'https://github.com/'],
    sites: S,
    reason: 'turn',
    now: 1_000,
    noTabSince: since,
  });
  assert.deepEqual(plan.open, ['stripe.com']);
  assert.equal(plan.wipe.length, 1);
  const w = plan.wipe[0];
  assert.equal(w.site, 'cloudflare.com');
  assert.deepEqual(w.cookies.map((c) => c.domain).sort(), ['.cloudflare.com', 'dash.cloudflare.com'], 'not the bot check cookie, not other sites');
  assert.ok(w.origins.includes('https://dash.cloudflare.com') && w.origins.includes('https://cloudflare.com') && w.origins.includes('https://www.cloudflare.com'));
  assert.ok(!w.origins.some((o) => o.includes('challenges')));
});

test('plan: the timer waits 30 minutes without a tab, a tab in between starts the clock again', () => {
  const since = new Map<string, number>();
  const cookies = [ck('portal.telnyx.com')];
  const at = (now: number, tabs: string[] = []) => planWipe({ cookies, tabs, sites: S, reason: 'timer', now, noTabSince: since });
  assert.deepEqual(at(0).waiting, ['telnyx.com'], 'first seen: the clock starts');
  assert.equal(at(IDLE_WIPE_MS - 1).wipe.length, 0);
  assert.deepEqual(at(IDLE_WIPE_MS - 1 + 60_000, ['https://portal.telnyx.com/#/numbers']).open, ['telnyx.com'], 'a tab is open');
  const t = IDLE_WIPE_MS + 120_000;
  assert.deepEqual(at(t).waiting, ['telnyx.com'], 'tab closed: 30 minutes from now');
  assert.equal(at(t + IDLE_WIPE_MS - 1).wipe.length, 0);
  assert.deepEqual(at(t + IDLE_WIPE_MS).wipe.map((w) => w.site), ['telnyx.com']);
  assert.equal(since.has('telnyx.com'), false, 'the clock is cleared after a wipe');
});

test('plan: start wipes at once, also storage found on disk without cookies; nothing stored, nothing planned', () => {
  const since = new Map<string, number>();
  const plan = planWipe({ cookies: [], tabs: [], hosts: ['app.resend.com', 'example.org'], sites: S, reason: 'start', now: 0, noTabSince: since });
  assert.deepEqual(plan.wipe.map((w) => [w.site, w.cookies.length]), [['resend.com', 0]]);
  assert.ok(plan.wipe[0].origins.includes('https://app.resend.com'));
  assert.deepEqual(planWipe({ cookies: [ck('.github.com')], tabs: [], sites: S, reason: 'start', now: 0, noTabSince: since }), { wipe: [], open: [], waiting: [] });
});

test('settings: the list defaults, an old per-profile on/off is ignored, the file never holds cookie data', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-sens-'));
  const env = { TASKDESK_DATA: dir };
  try {
    assert.deepEqual(loadSensitive(env).sites, DEFAULT_SENSITIVE);
    fs.mkdirSync(path.join(dir, 'browser'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'browser', 'sensitive-sites.json'), JSON.stringify({ sites: ['stripe.com'], on: { alice: true, bob: false } }));
    assert.deepEqual(loadSensitive(env), { sites: ['stripe.com'] }, 'old files keep their list, the on/off is gone');
    saveSensitive({ sites: ['https://Stripe.com/x', 'stripe.com', 'telnyx.com'] }, env);
    assert.deepEqual(loadSensitive(env).sites, ['stripe.com', 'telnyx.com']);
    assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(path.join(dir, 'browser', 'sensitive-sites.json'), 'utf8'))), ['sites']);
    assert.throws(() => saveSensitive({ sites: ['not a site'] }, env), /Not a site/);
    saveSensitive({ sites: ['stripe.com', 'https://сбербанк.рф/'] }, env);
    assert.deepEqual(loadSensitive(env).sites, ['stripe.com', 'xn--80abap1arsf.xn--p1ai']);
    fs.writeFileSync(path.join(dir, 'browser', 'sensitive-sites.json'), JSON.stringify({ sites: ['госуслуги.рф', 'xn--80abap1arsf.xn--p1ai', 'localhost'] }));
    assert.deepEqual(loadSensitive(env).sites, ['xn--c1aapkosapc.xn--p1ai', 'xn--80abap1arsf.xn--p1ai'], 'a hand-written entry on .рф stays');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('log line: site, profile, reason and counts, never a cookie value', () => {
  const line = wipeLog('alice', 'turn', 'stripe.com', 3, 2);
  assert.match(line, /\[browser alice\] sensitive site stripe\.com: wiped 3 cookie\(s\) and the storage of 2 origin\(s\) \(turn\)/);
  assert.ok(!line.includes('secret'));
});

test('offline profile: sensitive cookie rows and IndexedDB folders go, others stay', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-sens-prof-'));
  try {
    fs.mkdirSync(path.join(dir, 'Default', 'IndexedDB', 'https_dash.cloudflare.com_0.indexeddb.leveldb'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'Default', 'IndexedDB', 'https_github.com_0.indexeddb.leveldb'), { recursive: true });
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(path.join(dir, 'Default', 'Cookies'));
    db.exec('CREATE TABLE cookies (host_key TEXT, name TEXT, value TEXT)');
    for (const h of ['.stripe.com', 'dashboard.stripe.com', '.github.com', 'challenges.cloudflare.com']) db.prepare('INSERT INTO cookies VALUES (?, ?, ?)').run(h, 'n', 'v');
    db.close();
    const done = await wipeOffline(dir, S);
    assert.deepEqual(done?.map((r) => [r.site, r.cookies, r.folders]).sort(), [['cloudflare.com', 0, 1], ['stripe.com', 2, 0]]);
    const after = new DatabaseSync(path.join(dir, 'Default', 'Cookies'));
    assert.deepEqual((after.prepare('SELECT host_key FROM cookies ORDER BY host_key').all() as { host_key: string }[]).map((r) => r.host_key), ['.github.com', 'challenges.cloudflare.com']);
    after.close();
    assert.deepEqual(fs.readdirSync(path.join(dir, 'Default', 'IndexedDB')), ['https_github.com_0.indexeddb.leveldb']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('storage on disk: Local Storage origins on a punycode domain count with their whole host', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-sens-ls-'));
  try {
    fs.mkdirSync(path.join(dir, 'Default', 'Local Storage', 'leveldb'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'Default', 'Local Storage', 'leveldb', '000003.log'), '_https://online.xn--80abap1arsf.xn--p1ai\0\x01k _https://dash.cloudflare.com\0\x01k');
    assert.deepEqual(storageHostsOnDisk(dir).sort(), ['dash.cloudflare.com', 'online.xn--80abap1arsf.xn--p1ai']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('droppedSites: the sites a new list leaves out, normalised', () => {
  assert.deepEqual(droppedSites(['stripe.com', 'cloudflare.com'], ['https://Stripe.com/', 'cloudflare.com', 'example.com']), []);
  assert.deepEqual(droppedSites(['stripe.com', 'cloudflare.com'], ['cloudflare.com']), ['stripe.com']);
  assert.deepEqual(droppedSites(['stripe.com'], []), ['stripe.com']);
});

// The real cause (a shared server, 10.12.2026): "Sign in with Google" on dashboard.stripe.com takes the tab to
// accounts.google.com for a moment. Another task of the same person ended its turn then, the turn-end wipe saw no tab
// on stripe.com and deleted Stripe's half-done sign-in (its state cookies), so the sign-in came back failed.
test('a sign-in that leaves the site for its identity provider keeps the site (another task ends its turn meanwhile)', () => {
  const trail = new SiteTrail();
  const t0 = 1_000_000;
  trail.visit('tab1', 'https://dashboard.stripe.com/login', S, t0);
  trail.visit('tab1', 'https://accounts.google.com/v3/signin/identifier', S, t0 + 2_000);
  const cookies = [ck('.stripe.com', '__stripe_mid'), ck('dashboard.stripe.com', 'login_state')];
  const tabs = ['https://accounts.google.com/v3/signin/identifier'];
  const plan = planWipe({ cookies, tabs, held: trail.held(t0 + 5_000), sites: S, reason: 'turn', now: t0 + 5_000, noTabSince: new Map() });
  assert.deepEqual(plan.wipe, [], 'Stripe stays while its sign-in is at Google');
  assert.deepEqual(plan.open, ['stripe.com']);
  // Without the hold (the old rule) it was wiped.
  assert.deepEqual(planWipe({ cookies, tabs, sites: S, reason: 'turn', now: t0 + 5_000, noTabSince: new Map() }).wipe.map((w) => w.site), ['stripe.com']);
  // The hold ends: back on the site (then the open tab keeps it), the tab closed, or SIGNIN_HOLD_MS after it left.
  assert.deepEqual(trail.held(t0 + 2_000 + SIGNIN_HOLD_MS), []);
  trail.visit('tab1', 'https://dashboard.stripe.com/', S, t0 + 6_000);
  assert.deepEqual(trail.held(t0 + 7_000), ['stripe.com']);
  trail.close('tab1');
  assert.deepEqual(trail.held(t0 + 7_000), []);
});

test('a tab that never was on the site holds nothing; a tab that moved from one sensitive site to another holds the new one', () => {
  const trail = new SiteTrail();
  trail.visit('a', 'https://accounts.google.com/', S, 1);
  trail.visit('b', 'https://example.com/', S, 1);
  assert.deepEqual(trail.held(2), []);
  trail.visit('c', 'https://dash.cloudflare.com/', S, 1);
  trail.visit('c', 'https://dashboard.stripe.com/', S, 2);
  trail.visit('c', 'https://mail.google.com/', S, 3);
  assert.deepEqual(trail.held(4), ['stripe.com']);
});

test('a card that asks the person to sign in to a sensitive site holds it until the card is answered', () => {
  const cookies = [ck('.stripe.com', 'session')];
  const now = 5_000_000;
  const cards = [{ url: 'https://dashboard.stripe.com/login', at: now - 60_000, open: true }];
  // The person has not opened the tab yet, or is on Google's page: no tab on stripe.com.
  const plan = planWipe({ cookies, tabs: [], held: cardHolds(cards, S, now), sites: S, reason: 'turn', now, noTabSince: new Map() });
  assert.deepEqual(plan.wipe, []);
  // An old card (left open for hours) holds nothing.
  assert.deepEqual(cardHolds([{ url: 'https://dashboard.stripe.com/login', at: now - CARD_HOLD_MS - 1, open: true }], S, now), []);
  // A card for a site not on the list holds nothing.
  assert.deepEqual(cardHolds([{ url: 'https://github.com/login', at: now, open: true }], S, now), []);
});

test('the timer: a held site is not wiped, but its 30 minutes without a tab keep running', () => {
  const since = new Map<string, number>([['stripe.com', 0]]);
  const plan = planWipe({ cookies: [ck('.stripe.com')], tabs: [], held: ['stripe.com'], sites: S, reason: 'timer', now: IDLE_WIPE_MS * 2, noTabSince: since });
  assert.deepEqual(plan.wipe, []);
  assert.equal(since.get('stripe.com'), 0, 'the hold does not restart the 30 minutes');
  // Once the hold ends, the timer wipes at once (the 30 minutes are long up).
  assert.deepEqual(planWipe({ cookies: [ck('.stripe.com')], tabs: [], sites: S, reason: 'timer', now: IDLE_WIPE_MS * 2 + 1, noTabSince: since }).wipe.map((w) => w.site), ['stripe.com']);
  // A held site first seen now starts its 30 minutes now.
  const fresh = new Map<string, number>();
  planWipe({ cookies: [ck('.stripe.com')], tabs: [], held: ['stripe.com'], sites: S, reason: 'turn', now: 42, noTabSince: fresh });
  assert.equal(fresh.get('stripe.com'), 42);
});

test("a new sign-in card does not renew the hold: 2 h from the first card for the site, of any task", () => {
  const H = 60 * 60_000;
  const url = 'https://dashboard.stripe.com/login';
  // A fresh card every 90 minutes (any task: a side chat or a new task too): only the newest is open.
  const renew = [
    { url, at: 0, open: false },
    { url: 'https://dashboard.stripe.com/login?again=1', at: 1.5 * H, open: false },
    { url, at: 3 * H, open: true },
  ];
  assert.deepEqual(cardHolds(renew, S, 3 * H + 60_000), [], 'the run started 3 h ago: no hold');
  assert.deepEqual(cardHolds([{ url, at: 0, open: false }, { url, at: 1.5 * H, open: true }], S, 1.5 * H + 60_000), ['stripe.com'], 'inside the first 2 h it holds');
  // Back to back: a card just after the hold ended starts no new hold before the 2 h cool-down.
  assert.deepEqual(cardHolds([{ url, at: 0, open: false }, { url, at: 2 * H + 1, open: true }], S, 2 * H + 60_000), []);
  assert.deepEqual(cardHolds([{ url, at: 0, open: false }, { url, at: 3.9 * H, open: true }], S, 3.9 * H + 60_000), []);
  // After the hold and the cool-down, a new card holds again.
  assert.deepEqual(cardHolds([{ url, at: 0, open: false }, { url, at: 4 * H, open: true }], S, 4 * H + 60_000), ['stripe.com']);
  // Another site's card is its own run.
  assert.deepEqual(cardHolds([{ url: 'https://cloud.digitalocean.com/login', at: 0, open: false }, { url, at: 1.9 * H, open: true }], S, 2 * H), ['stripe.com']);
  // Closed or answered cards alone hold nothing.
  assert.deepEqual(cardHolds([{ url, at: 0, open: false }], S, 60_000), []);
});

test('a sensitive-sites.json that does not read is kept, not saved over with the defaults', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-sens-broken-'));
  try {
    const file = path.join(dir, 'browser', 'sensitive-sites.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '{"sites":["app.example.com"');
    assert.deepEqual(loadSensitive({ TASKDESK_DATA: dir }).sites, DEFAULT_SENSITIVE);
    assert.equal(fs.readdirSync(path.dirname(file)).filter((f) => f.startsWith('sensitive-sites.json.broken-')).length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
