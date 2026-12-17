// The Mac app's connection to the Taskdesk service: retry timing, why it failed, and the page shown meanwhile.
// Pure functions (no Electron), tested in connect.test.cjs. Texts in the person's language (i18n.cjs).
const { t: L, esc, getLang } = require('./i18n.cjs');

/** The address the offline page navigates to when the person clicks Retry; main.cjs catches it. */
const RETRY_URL = 'taskdesk-retry://now';
/** The address the start page navigates to with a server address the person typed (?url=…); main.cjs catches it. */
const SERVER_URL = 'taskdesk-server://set';
/** The address the offline page navigates to when the person clicks "Change server"; main.cjs shows the address field. */
const CHANGE_URL = 'taskdesk-change://open';
/** The address the start page navigates to for "Set up a new server" (the tour's setup wizard, web/ServerWizard.tsx; docs/deploy.md "Without SSH"). */
const SETUP_URL = 'taskdesk-setup://open';
/** The start page's "Try the demo" (D) and the demo page's "Leave the demo" (web/demolink.ts keeps the same two):
 *  main.cjs opens the demo (web/demo.html: the app with sample tasks, answered in the page) and goes back from it. */
const DEMO_URL = 'taskdesk-demo://open';
const DEMO_LEAVE_URL = 'taskdesk-demo://leave';
/** The start page's "Taskdesk Cloud (hosted)" (edge channel only; main.cjs sets `cloud`): the cloud sign-in page. */
const { OPEN_URL: CLOUD_URL } = require('./cloudpage.cjs');

/**
 * What a navigation of the main window to one of the start page's own addresses does: 'retry', 'setup', 'server',
 * 'change', 'demo', 'leave-demo', 'ignore', or null for any other address. Only the app's own page (`own`: the start page, the
 * tour's Where page, the server wizard) may set or change the server, open the local window or start a setup: a
 * server's page that navigates there gets 'ignore', so it cannot switch the app to another server or network.
 * Retry is harmless from any page.
 */
function pageAction(url, own) {
  const u = String(url || '');
  if (u.startsWith(RETRY_URL)) return 'retry';
  const actions = [[SETUP_URL, 'setup'], [SERVER_URL, 'server'], [CHANGE_URL, 'change'], [DEMO_URL, 'demo'], [DEMO_LEAVE_URL, 'leave-demo']];
  if (!['taskdesk-setup:', 'taskdesk-server:', 'taskdesk-change:', 'taskdesk-local:', 'taskdesk-demo:'].some((s) => u.startsWith(s))) return null;
  if (!own) return 'ignore';
  return actions.find(([prefix]) => u.startsWith(prefix))?.[1] || 'ignore';
}

/** Wait before try number `attempt` (0 = first retry): 1 s, 2 s, 4 s … up to 15 s, with ±20 % jitter. */
/** Tries (about 30 s with backoff) the app's own starting service gets before the start page shows help and choices. */
const CALM_ATTEMPTS = 5;

function backoff(attempt, random = Math.random) {
  const base = Math.min(15_000, 1000 * 2 ** Math.max(0, attempt));
  return Math.round(base * (0.8 + 0.4 * random()));
}

/** How often the window looks whether the app's own starting service answers yet (main.cjs scheduleRetry). */
const START_WATCH_MS = 1000;
/** Whether to look that often: only for the service on this computer (a loopback call), never for a server. Pure. */
function watchesStart(reason) {
  return reason?.kind === 'starting';
}

function isLocal(url) {
  try {
    const host = new URL(url).hostname;
    return host === '127.0.0.1' || host === 'localhost' || host === '[::1]';
  } catch {
    return false;
  }
}

/**
 * Why the service could not be reached, as one of:
 * starting (the local service is not up yet), offline (no network and the service is on another machine),
 * unreachable (network on, the server does not answer), error (the server answered with an error).
 */
function reasonOf({ url, online, status = null, mesh = false }) {
  if (status) return { kind: 'error', status };
  // A server on the Taskdesk network shows at its proxy on 127.0.0.1, but it is a server elsewhere.
  if (isLocal(url) && !mesh) return { kind: 'starting' };
  return { kind: online ? 'unreachable' : 'offline' };
}


const TEXT = {
  connecting: { title: 'Connecting to Taskdesk…', body: '' },
  starting: { title: 'Starting Taskdesk…', body: 'The Taskdesk service on this computer is not up yet. This is normal right after you log in or on the first start.' },
  // No service of its own on this computer (Windows, or an app without one): it runs on a server or a Mac; the app needs
  // the invite link the server's setup ended with (docs/deploy.md): the app joins only with a taskdesk://join code.
  // A server address saved before (no `mesh` entry) that does not answer offers the same field (`change`).
  noservice: {
    title: 'Connect to your Taskdesk server',
    body: 'Paste the invite link your server’s setup gave you (taskdesk://join?…). A new one: Settings › Environments › Taskdesk network on a device that is in already, or sudo taskdesk-join on the server. No server yet? Set one up below.',
  },
  // A server on the Taskdesk network (docs/mesh.md): the app's own helper connects.
  meshdown: {
    title: 'Can’t reach the Taskdesk server',
    body: 'Your network is on, but the server does not answer over the Taskdesk network. Your chats keep running on the server.',
  },
  joining: { title: 'Connecting to the Taskdesk network…', body: 'This computer is connecting to your server’s network. This takes a few seconds.' },
  offline: { title: 'You are offline', body: 'Taskdesk connects again by itself when your network is back. Your chats keep running on the server.' },
  unreachable: {
    title: 'Can’t reach the Taskdesk server',
    body: 'Your network is on, but the server does not answer. Your chats keep running on the server.',
  },
  error: { title: 'The Taskdesk server has a problem', body: 'It answered with an error. It is probably restarting after an update.' },
};

function textOf(state) {
  const t = TEXT[state.kind] || TEXT.unreachable;
  const body = t.body ? L(t.body) : '';
  return { title: L(t.title), body: state.kind === 'error' && state.status ? `${body} (HTTP ${state.status})` : body };
}

/** The page state the offline page renders: everything it shows, as plain JSON. */
function pageState({ url, reason, nextAt = null, attempt = 0, mac = true, changing = false, mesh = null, ask = null, selfService = false }) {
  // Without a service of its own (Windows, a Linux app without one) nothing starts a local service: ask for the
  // server's address instead of waiting for one. `selfService`: the app carries the service and starts it
  // (electron/localservice.cjs), so the page waits for it and offers a server only as the second choice.
  // File › Server › Add Server… (every computer, the Mac too) asks the same way and has a Cancel back to the current server.
  if (((!mac && !selfService) || changing) && reason.kind === 'starting') reason = { kind: 'noservice' };
  // The network check (netcheck.cjs) knows better than the interface flag: a Wi-Fi without internet is offline.
  const net = reason.net || null;
  if (net && ['offline', 'nointernet', 'dns', 'portal'].includes(net.verdict)) reason = { kind: 'offline' };
  else if (net && net.verdict === 'server' && (reason.kind === 'offline' || wantsNetCheck(reason, !!mesh))) reason = { kind: 'unreachable' };
  if (mesh && reason.kind === 'unreachable') reason = { kind: 'meshdown' };
  let { title, body } = textOf(reason);
  // The app's own service on its first half minute (the first start, or right after login): a calm start screen, no
  // error words, no Retry and no server offer yet; only when it takes longer the help and the second choice show.
  const calm = Boolean(selfService && reason.kind === 'starting' && !changing && attempt < CALM_ATTEMPTS);
  // It says what runs: on a new computer the first start of the service takes longer (#1284).
  if (calm) body = L('The Taskdesk service on this computer is starting. The first start can take up to a minute.');
  // The check names the exact cause (no internet, DNS, refused, a firewall, …): it wins over the general text.
  if (net && net.verdict !== 'ok' && reason.kind !== 'error') {
    title = net.title;
    body = `${net.hint} ${L('Taskdesk connects again by itself. Your chats keep running on the server.')}`;
  }
  let host = url;
  try {
    host = new URL(url).host;
  } catch {}
  // On the Taskdesk network the page names the server, not the proxy's address on this computer.
  if (mesh) host = String(mesh.target || '').replace(/:80$/, '');
  return {
    kind: reason.kind,
    title,
    body,
    host,
    local: isLocal(url) && !mesh,
    mac,
    // The field for the invite link: always outside the Mac (to change it later
    // too), unless the app runs its own service (Linux with no server set); on the Mac when the person chose File ›
    // Server › Add Server… (or the welcome tour's "Taskdesk is already on it", both call changeServer), or opened an invite link.
    // Otherwise the app shows its own local service.
    ask: ask ?? ((!mac && !selfService) || changing),
    // Add Server… can be left again: Cancel goes back to the server this app showed.
    cancel: Boolean(changing),
    server: url,
    // The server cannot be reached: offer another one right here (the same as File › Server › Add Server…), so nobody has
    // to catch the menu between two tries. Not while the field is already there, and not for this Mac's own service.
    change: Boolean(!(ask ?? ((!mac && !selfService) || changing)) && (mesh || !isLocal(url)) && ['error', 'unreachable', 'offline', 'meshdown'].includes(reason.kind)),
    mesh: !!mesh,
    // The app's own service is starting: "Connect to a server instead" (File › Server › Add Server…) as the second choice.
    server2: Boolean(selfService && reason.kind === 'starting' && !changing && !calm),
    calm,
    nextAt,
    attempt,
    checks: net ? net.checks : null,
  };
}

/** The offline page as a data: URL. It updates itself through window.tdState(state) without a reload. */
function offlinePage(state) {
  const json = JSON.stringify(state).replace(/</g, '\\u003c');
  const h = (key) => esc(L(key));
  // The script's own words, in the person's language.
  const words = JSON.stringify({
    works: L('works'), fails: L('fails'), skip: L('not checked'), starting: L('Starting…'), connecting: L('Connecting…'),
    again: L('Trying again in {n} s'), attempt: L('attempt {n}'),
  }).replace(/</g, '\\u003c');
  const html = `<!doctype html><html lang="${getLang()}"><head><meta charset="utf-8"><title>Taskdesk</title><style>
  :root { --bg:#ffffff; --ink:#09090b; --muted:#52525b; --line:#e4e4e7; --accent:var(--ink); --ok:#16a34a; --bad:#b42318; --btn:#18181b; --btnink:#fafafa; }
  @media (prefers-color-scheme: dark) { :root { --bg:#09090b; --ink:#fafafa; --muted:#a1a1aa; --line:#27272a; --ok:#4ade80; --bad:#f07a6e; --btn:#fafafa; --btnink:#18181b; } }
  * { box-sizing:border-box }
  [hidden] { display:none !important }
  html,body { height:100%; margin:0 }
  body { font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI","Helvetica Neue",sans-serif; background:var(--bg); color:var(--ink);
    display:grid; place-items:center; user-select:none }
  /* The window moves by its top strip only, never by the whole page (#1438): Electron keeps a page's drag region after
     the window navigates on until the next page reports its own, and on the Mac (hidden title bar) a click into a drag
     region moves the window instead of reaching the page. The whole start page as one drag region left the app's first
     clicks dead while its page already showed. */
  .drag { position:fixed; inset:0 0 auto 0; height:44px; -webkit-app-region:drag }
  /* Drawn in the first frame: the window shows on that frame (ready-to-show), so a card that faded in from opacity 0
     left an empty window whenever the next frames came late (#1284). It only settles into place. */
  .card { width:min(420px,86vw); text-align:center; animation:in .35s ease-out }
  @keyframes in { from { transform:translateY(6px) } to { transform:none } }
  .orb { position:relative; width:84px; height:84px; margin:0 auto 22px; color:var(--accent) }
  .orb .dot { position:absolute; inset:30px; border-radius:50%; background:currentColor; transition:background .3s }
  .orb .ring { position:absolute; inset:30px; border-radius:50%; border:2px solid currentColor; opacity:0; animation:ring 2.4s cubic-bezier(.2,.6,.3,1) infinite }
  .orb .ring:nth-child(2) { animation-delay:.8s } .orb .ring:nth-child(3) { animation-delay:1.6s }
  @keyframes ring { 0% { inset:30px; opacity:.55 } 100% { inset:0; opacity:0 } }
  .orb svg { position:absolute; inset:0; margin:auto; width:20px; height:20px; color:var(--bg) }
  body[data-kind=offline] .orb, body[data-kind=unreachable] .orb { color:var(--muted) }
  body[data-kind=error] .orb { color:var(--bad) }
  body[data-kind=offline] .ring { animation-duration:3.6s }
  h1 { font-size:17px; font-weight:600; margin:0 0 6px }
  p { margin:0; color:var(--muted) }
  .next { margin-top:18px; font-size:12.5px; color:var(--muted); min-height:19px; font-variant-numeric:tabular-nums }
  /* Waiting text shimmers, as everywhere in Taskdesk (docs/ui.md, "Loading and motion"): no spinner. */
  .shim { -webkit-text-fill-color:transparent; background:linear-gradient(90deg, currentColor 0%, currentColor 35%, color-mix(in srgb, currentColor 35%, transparent) 50%, currentColor 65%, currentColor 100%); background-size:250% 100%; -webkit-background-clip:text; background-clip:text; animation:shim 1.6s linear infinite }
  @keyframes shim { from { background-position:100% 0 } to { background-position:-100% 0 } }
  button { -webkit-app-region:no-drag; margin-top:14px; font:inherit; font-weight:550; padding:7px 18px; border-radius:8px; border:0; background:var(--btn); color:var(--btnink); cursor:pointer }
  button:hover { opacity:.88 } button:active { transform:scale(.98) }
  button kbd { font:11px ui-monospace,Menlo,monospace; opacity:.6; margin-left:8px }
  .checks { margin-top:14px; display:flex; gap:12px; justify-content:center; font-size:12px; color:var(--muted) }
  .checks span::before { content:''; display:inline-block; width:6px; height:6px; margin-right:5px; border-radius:50%; vertical-align:1px; background:var(--line) }
  .checks .ok::before { background:var(--ok) } .checks .fail::before { background:var(--bad) }
  .host { margin-top:22px; font:11.5px ui-monospace,Menlo,monospace; color:var(--muted); opacity:.8 }
  details { -webkit-app-region:no-drag; margin-top:10px; font-size:12px; color:var(--muted) }
  summary { cursor:pointer } code { font:11.5px ui-monospace,Menlo,monospace; user-select:text; display:block; margin-top:6px; padding:6px 8px; border:1px solid var(--line); border-radius:6px }
  form { -webkit-app-region:no-drag; margin-top:16px; display:flex; gap:8px; justify-content:center }
  form input { flex:1; min-width:0; font:13px ui-monospace,Menlo,Consolas,monospace; padding:7px 10px; border-radius:8px; border:1px solid var(--line); background:transparent; color:var(--ink); user-select:text }
  form button { margin-top:0 }
  .alt { margin-top:18px; font-size:12.5px }
  button.alt-btn { margin-top:8px; background:transparent; color:var(--ink); border:1px solid var(--line) }
  body[data-kind=noservice] #r, body[data-kind=noservice] .next, body[data-kind=joining] #r { display:none }
  body[data-kind=connecting] form,
  body[data-kind=connecting] button, body[data-kind=connecting] .host, body[data-kind=connecting] details { visibility:hidden }
  @media (prefers-reduced-motion: reduce) { .ring, .shim { animation:none !important } .shim { -webkit-text-fill-color:currentColor; background:none } }
</style></head><body>
<div class="drag"></div>
<div class="card" role="status" aria-live="polite">
  <div class="orb" aria-hidden="true"><div class="ring"></div><div class="ring"></div><div class="ring"></div><div class="dot"></div></div>
  <h1 id="t"></h1><p id="b"></p>
  <div class="checks" id="k" hidden></div>
  <div class="next" id="n"></div>
  <button id="r" type="button">${h('Retry now')}<kbd>↵</kbd></button>
  <form id="f" hidden><input id="u" type="text" placeholder="taskdesk://join?…" spellcheck="false" autocomplete="off" aria-label="${h('Invite link of your Taskdesk server')}" title="${h('The invite link from your server’s setup.')}"><button type="submit">${h('Connect')}</button></form>
  <div id="su" hidden><p class="alt">${h('No server yet? One with any cloud provider sets itself up, no SSH needed.')}</p><button id="sub" type="button" class="alt-btn">${h('Set up a new server')}<kbd>N</kbd></button></div>
  <div id="cl" hidden><p class="alt">${h('Or let Taskdesk run the server for you, with a Taskdesk Cloud plan.')}</p><button id="clb" type="button" class="alt-btn" title="${h('Sign in to Taskdesk Cloud, the hosted version, and connect to the server it runs for you (C)')}">${h('Taskdesk Cloud (hosted)')}<kbd>C</kbd></button></div>
  <div id="dm" hidden><p class="alt">${h('Just looking? Try Taskdesk with sample chats first, no server needed.')}</p><button id="dmb" type="button" class="alt-btn" title="${h('Try Taskdesk with sample chats. Nothing leaves this computer (D)')}">${h('Try the demo')}<kbd>D</kbd></button></div>
  <button id="c" type="button" class="alt-btn" hidden>${h('Cancel')}<kbd>Esc</kbd></button>
  <div id="cs" hidden><button id="csb" type="button" class="alt-btn" title="${h('Connect to another server with its invite link or address')}">${h('Change server')}<kbd>S</kbd></button></div>
  <div id="s2" hidden><p class="alt">${h('Taskdesk runs on a server already? Connect to it with its address or an invite link.')}</p><button id="s2b" type="button" class="alt-btn">${h('Connect to a server instead')}<kbd>S</kbd></button></div>
  <div class="host" id="h"></div>
  <details id="d" hidden><summary>${h('Still stuck?')}</summary>${h('Restart the service in Terminal:')}<code>launchctl kickstart -k gui/$(id -u)/dev.taskdesk.service</code></details>
</div>
<script>
  let s = ${json}, retrying = false;
  const W = ${words};
  const $ = (id) => document.getElementById(id);
  function retry() { if (retrying) return; retrying = true; render(); location.href = ${JSON.stringify(RETRY_URL)}; }
  function render() {
    document.body.dataset.kind = s.kind;
    $('t').textContent = s.title; $('b').textContent = s.body; $('b').hidden = !s.body;
    $('h').textContent = s.local ? '' : s.host;
    $('d').hidden = !(s.mac && s.local && s.attempt >= 4);
    $('f').hidden = !s.ask;
    $('su').hidden = !s.ask;
    $('cl').hidden = !(s.ask && s.cloud);
    $('dm').hidden = !(s.ask && s.demo);
    if (s.setupLabel) $('sub').firstChild.textContent = s.setupLabel;
    $('c').hidden = !s.cancel;
    $('cs').hidden = !s.change;
    $('s2').hidden = !s.server2;
    $('k').hidden = !s.checks;
    $('k').innerHTML = '';
    for (const c of s.checks || []) { const e = document.createElement('span'); e.className = c.state; e.textContent = c.label; e.title = c.label + ': ' + (c.state === 'ok' ? W.works : c.state === 'fail' ? W.fails : W.skip); $('k').append(e); }
    const left = s.nextAt ? Math.max(0, Math.ceil((s.nextAt - Date.now()) / 1000)) : 0;
    $('r').hidden = !!s.calm;
    $('n').innerHTML = '';
    if (s.calm || retrying || s.kind === 'connecting' || !s.nextAt || left === 0) {
      const sp = document.createElement('span'); sp.className = 'shim'; sp.textContent = s.calm ? W.starting : W.connecting;
      $('n').append(sp);
    } else $('n').textContent = W.again.replace('{n}', left) + (s.attempt > 1 ? ' · ' + W.attempt.replace('{n}', s.attempt) : '');
  }
  window.tdState = (next) => { s = next; retrying = false; render(); };
  $('r').onclick = retry;
  const change = () => { location.href = ${JSON.stringify(CHANGE_URL)}; };
  $('csb').onclick = change;
  $('s2b').onclick = change;
  const setup = () => { location.href = ${JSON.stringify(SETUP_URL)}; };
  $('sub').onclick = setup;
  const cloud = () => { location.href = ${JSON.stringify(CLOUD_URL)}; };
  $('clb').onclick = cloud;
  const demo = () => { location.href = ${JSON.stringify(DEMO_URL)}; };
  $('dmb').onclick = demo;
  $('c').onclick = retry;
  $('f').onsubmit = (e) => { e.preventDefault(); const v = $('u').value.trim(); if (v) location.href = ${JSON.stringify(SERVER_URL)} + '?url=' + encodeURIComponent(v); };
  addEventListener('keydown', (e) => { if (s.cancel && e.key === 'Escape') return retry(); if (e.target === $('u')) return; if (e.key === 'Enter' || e.key === 'r') retry(); if ((s.change || s.server2) && e.key === 's') change(); if (s.ask && e.key === 'n') setup(); if (s.ask && s.cloud && e.key === 'c') cloud(); if (s.ask && s.demo && e.key === 'd') demo(); });
  addEventListener('online', retry);
  setInterval(render, 250);
  render();
  if (s.ask && !s.local && !s.mesh) $('u').value = s.server;
  if (s.ask && s.kind === 'noservice') $('u').focus();
</script></body></html>`;
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}

/** Whether the start page's Retry (and Add Server…'s Cancel, Esc) loads the server now: while a retry waits, or
 *  while the person changes the server (that page clears the retry timer, so Cancel needs its own way back). */
function mayRetry({ loading, waiting, changing }) {
  return !loading && (waiting || changing);
}

// A blank window at start (no internet yet, a network that is still coming up): three ways the window could stay an
// empty page instead of saying what is wrong. Each one now ends on the start page above, which retries by itself.
/** The Taskdesk network's helper waits up to a minute for its control server; the window waits this long for it. */
const MESH_WAIT_MS = 10_000;
/** How long one load of the server's page may take before the start page shows again: 10 s at first (a hang must
 *  not leave an empty window), longer on later tries so a slow but working line still gets the whole page in. */
function loadTimeout(attempt) {
  return Math.min(30_000, 10_000 + 5000 * Math.max(0, attempt - 1));
}
/** After the page loaded: no drawing within this long counts as a blank window, no connection as a failed start. */
const DRAW_MS = 10_000;
const LIVE_MS = 10_000;
/** After this long the page is on its own: a later outage is the bottom bar's (web/App.tsx ReconnectBanner). */
const WATCH_MS = 60_000;

/**
 * What the app does a while after the server's page loaded, from what the page shows (main.cjs asks it every second):
 * done (it reached the server once, or the watch is over), wait, reload (it drew nothing: load it again, which shows
 * the start page when the server is gone), or offline (it drew its frame but its live connection never opened: show
 * the start page full screen instead of an empty app; main.cjs first checks that the server really does not answer,
 * so a slow connection or an older server's page without the mark stays as it is). Pure.
 */
function afterLoad({ drawn = 0, live = false, elapsed = 0 } = {}) {
  if (live) return 'done';
  if (elapsed >= WATCH_MS) return 'done';
  if (!drawn) return elapsed >= DRAW_MS ? 'reload' : 'wait';
  return elapsed >= LIVE_MS ? 'offline' : 'wait';
}

/** Whether a failed load runs the network check (netcheck.cjs) so the page can say which side is down. A gateway
 *  error of the Taskdesk network's own proxy (502–504) means the server did not answer through it, not that it broke. */
function wantsNetCheck(reason, mesh = false) {
  if (reason.kind === 'unreachable' || reason.kind === 'offline') return true;
  return Boolean(mesh && reason.kind === 'error' && [502, 503, 504].includes(reason.status));
}

module.exports = { START_WATCH_MS, watchesStart, MESH_WAIT_MS, DRAW_MS, LIVE_MS, WATCH_MS, loadTimeout, afterLoad, wantsNetCheck, mayRetry, RETRY_URL, SERVER_URL, CHANGE_URL, SETUP_URL, DEMO_URL, DEMO_LEAVE_URL, pageAction, backoff, isLocal, reasonOf, pageState, offlinePage };
