// Preload of the Taskdesk window only (webviews never get it). It gives the page two calls for the
// artifact preview sign-in. Cookie values stay in the main process; the page only sees profile names and counts.
const { contextBridge, ipcRenderer } = require('electron');
// Same as activate-preload.cjs (a sandboxed preload cannot require a file of its own).
window.addEventListener('mousedown', () => ipcRenderer.send('window:clicked'), true);

// Update Now's steps (web/updateprogress.ts): the last one now (after a reload), and every next one.
const updateProgress = {
  updateProgress: () => ipcRenderer.invoke('update:progress'),
  onUpdateProgress: (cb) => {
    const on = (_e, p) => cb(p);
    ipcRenderer.on('update:progress', on);
    return () => ipcRenderer.removeListener('update:progress', on);
  },
};

// Every call is the same on the Mac, Windows and Linux. A call exists only on some platforms when there is really no way
// to have it elsewhere; ONLY_ON names each one with the reason, and preload.test.cjs fails on any other difference.
const ONLY_ON = {
  // The first-start screen "Allow Taskdesk on this Mac": macOS' own privacy permissions (Accessibility, Microphone).
  // Windows and Linux have no such per-app permissions.
  permissions: ['darwin'],
  askPermission: ['darwin'],
  // Copy the claude.ai sign-in of a Chrome profile into the preview (chrome-session.cjs): it reads only macOS Chrome's
  // profile folder and its Keychain key. Chrome on Windows binds its cookies to Chrome itself (app-bound encryption),
  // so the copy cannot work there; Linux Chrome keeps its key elsewhere (the desktop's keyring), not read yet.
  chromeProfiles: ['darwin'],
  useChromeSignIn: ['darwin'],
  // Apple's built-in speech to text on this computer (applespeech.cjs): only macOS has it.
  appleSpeech: ['darwin'],
  setAppleSpeech: ['darwin'],
  appleSpeechTest: ['darwin'],
  appleSpeechLiveStart: ['darwin'],
  appleSpeechLiveChunk: ['darwin'],
  appleSpeechLiveStop: ['darwin'],
  onAppleSpeechLive: ['darwin'],
};

const calls = {
  chromeProfiles: () => ipcRenderer.invoke('claude-session:profiles'),
  useChromeSignIn: (dir) => ipcRenderer.invoke('claude-session:import', String(dir)),
  // Start or stop dictation (the mic button in the reply box); the text goes where the cursor is.
  dictate: () => ipcRenderer.invoke('dictation:toggle'),
  // Settings › Voice: Apple Speech on this Mac ({available, why, locales, on}), and choosing it for this Mac.
  appleSpeech: () => ipcRenderer.invoke('speech:apple'),
  setAppleSpeech: (on) => ipcRenderer.invoke('speech:apple-set', on === true),
  // Settings › Voice › Test: a recording (WAV bytes) through Apple Speech and the clean-up, as dictation does it.
  appleSpeechTest: (wav) => ipcRenderer.invoke('speech:apple-test', wav instanceof ArrayBuffer ? wav : new ArrayBuffer(0)),
  // Live on-device Apple Speech preview while recording in a composer box.
  appleSpeechLiveStart: () => ipcRenderer.invoke('speech:apple-live-start'),
  appleSpeechLiveChunk: (id, pcm) => ipcRenderer.send('speech:apple-live-chunk', id, pcm),
  appleSpeechLiveStop: (id) => ipcRenderer.invoke('speech:apple-live-stop', id),
  onAppleSpeechLive: (cb) => {
    const on = (_e, d) => cb(d);
    ipcRenderer.on('speech:apple-live-text', on);
    return () => ipcRenderer.removeListener('speech:apple-live-text', on);
  },
  // Settings › Voice › Microphone: the order this computer's dictation uses (labels).
  setMics: (order) => ipcRenderer.invoke('speech:mics', Array.isArray(order) ? order.map(String) : []),
  // The Needs you sound asks first (web/sound.ts): false on a Mac whose output device is also an input while the
  // microphone is not granted (soundgate.cjs, #1374); true everywhere else.
  soundAllowed: () => ipcRenderer.invoke('sound:allowed'),
  // The first-start permissions screen: Taskdesk's own macOS permissions, and ask for one (prompt or System Settings pane).
  permissions: () => ipcRenderer.invoke('permissions:status'),
  askPermission: (kind) => ipcRenderer.invoke('permissions:ask', String(kind)),
  // Update Now (⇧U, ⌘K): the newest Taskdesk for this computer. Answers 'restarting', 'downloading', 'latest', 'error',
  // 'off' (Windows, Linux), 'notice' (a Linux .deb/.rpm: it opened the download) or true/false (Mac). The Mac runs its
  // update job; Windows and the Linux AppImage update themselves from GitHub Releases (updater.cjs).
  updateNow: () => ipcRenderer.invoke('update:now'),
  // The welcome tour: start at login from now on (the Mac adds its login item here, right after the tour said macOS
  // will show a notice; Windows and Linux have it already and answer false).
  startAtLogin: () => ipcRenderer.invoke('app:start-at-login'),
  ...updateProgress,
  // The app's own update, downloaded in the background and applied at the next start: { version } or null, and every
  // change (main.cjs 'update:app-state'). The page shows it is ready; Update Now (⇧U) restarts into it.
  appUpdate: () => ipcRenderer.invoke('update:app-state'),
  onAppUpdate: (cb) => {
    const on = (_e, u) => cb(u);
    ipcRenderer.on('update:app-state', on);
    return () => ipcRenderer.removeListener('update:app-state', on);
  },
  // This app's version as a person reads it: { version, build, label } ("0.3.3 (build 195)", appversion.cjs).
  appVersion: () => ipcRenderer.invoke('app:version'),
  // The channel this app updates on (stable, beta, edge) and its switch. The page keeps it equal to the server's (web/App.tsx).
  updateChannel: () => ipcRenderer.invoke('update:channel'),
  setUpdateChannel: (channel) => ipcRenderer.invoke('update:set-channel', String(channel)),
  // The saved servers (servers.cjs; Settings › Environments › Connection, ⌘K, the sidebar's switcher, File › Server): the list
  // {list: [{id, name, host, current}], current}, switch to one (the app starts again on it), remove one (the app asks
  // first), add one (the start page with Cancel), and the current server's own name (GET /api/setup's hub).
  servers: () => ipcRenderer.invoke('servers:list'),
  switchServer: (id) => ipcRenderer.invoke('servers:switch', String(id)),
  removeServer: (id) => ipcRenderer.invoke('servers:remove', String(id)),
  addServer: () => ipcRenderer.invoke('server:change'),
  nameServer: (name) => ipcRenderer.invoke('servers:name', String(name)),
  onServersChanged: (cb) => {
    const on = () => cb();
    ipcRenderer.on('servers:changed', on);
    return () => ipcRenderer.removeListener('servers:changed', on);
  },
  // New task › Private: start the task in this computer's own Taskdesk and open the private window (main.cjs).
  privateTask: (task) => ipcRenderer.invoke('private:task', { prompt: String(task?.prompt ?? ''), cwd: String(task?.cwd ?? ''), model: String(task?.model ?? '') }),
  // The welcome tour's "Where should your agents run?": join a server with the pasted code ({ok, error}), or open the
  // tour's server wizard (older pages; main.cjs openWizard).
  joinServer: (code) => ipcRenderer.invoke('server:join', String(code)),
  setupServer: () => ipcRenderer.invoke('server:setup'),
  // The tour's server wizard (web/ServerWizard.tsx): start or go on with the setup ({active, cloud, bash, line, providers,
  // view, made, create, …}), read it again, follow its changes, join with the code it got, or forget it.
  serverSetupStart: () => ipcRenderer.invoke('setup:start'),
  serverSetupState: () => ipcRenderer.invoke('setup:state'),
  onServerSetup: (cb) => {
    const on = (_e, m) => cb(m);
    ipcRenderer.on('setup:state', on);
    return () => ipcRenderer.removeListener('setup:state', on);
  },
  serverSetupJoin: () => ipcRenderer.invoke('setup:join'),
  serverSetupForget: () => ipcRenderer.invoke('setup:forget'),
  // The wizard opened with cancel=1 (where.html?at=…&cancel=1): Cancel/Back on its first screen goes back to the server.
  leaveSetup: () => ipcRenderer.invoke('setup:leave'),
  // Create my server in the tour (electron/createflow.cjs): start it (a running Create keeps its state; never navigates)
  // and get its view, read the view (or null), follow every change ('create:state'), act on it (returns the view or
  // 'leave'), hand it the provider's API token (memory only in the app; the view has only `tokenMasked`), and open the
  // provider's token, buy or console page in the browser.
  createServerStart: (preset) => ipcRenderer.invoke('create:start', preset && typeof preset === 'object' ? { provider: String(preset.provider || ''), size: String(preset.size || '') } : {}),
  createServerState: () => ipcRenderer.invoke('create:get'),
  onCreateServer: (cb) => {
    const on = (_e, m) => cb(m);
    ipcRenderer.on('create:state', on);
    return () => ipcRenderer.removeListener('create:state', on);
  },
  createServerAct: (action, params) => ipcRenderer.invoke('create:act', String(action), params && typeof params === 'object' ? Object.fromEntries(Object.entries(params).map(([k, v]) => [String(k), String(v)])) : {}),
  createServerToken: (token) => ipcRenderer.invoke('create:token', String(token ?? '')),
  createServerOpenUrl: (which) => ipcRenderer.invoke('create:open-url', { which: String(which) }),
  // The setup agent's Create my server (web/App.tsx on `create-server`): the tour's server wizard at the hosting list,
  // preset to {provider, size}.
  openCreateServer: (preset) => ipcRenderer.invoke('create:open', preset && typeof preset === 'object' ? { provider: String(preset.provider || ''), size: String(preset.size || '') } : {}),
  // A task newly needs the person: the window comes to the front (main.cjs 'window:front'); true when it did.
  bringToFront: () => ipcRenderer.invoke('window:front'),
  // clipboard_set (server/clipboard.ts): an agent's text into this computer's clipboard (Electron's clipboard, the same
  // on the Mac, Windows and Linux). Text only, at most 32 KB; main.cjs checks both again. True when it was written.
  clipboardWrite: (text) => ipcRenderer.invoke('clipboard:write', typeof text === 'string' ? text : ''),
  // A picture of this window for a bug report (main.cjs 'window:capture'): a JPEG data URL, or null.
  capture: () => ipcRenderer.invoke('window:capture'),
  // The server does not answer: check this computer's network (network, DNS, internet, ping, server; netcheck.cjs).
  netCheck: () => ipcRenderer.invoke('net:check'),
  // SSH over the Taskdesk network: { addr, host, command } of the local loopback forward to the server's port 22, or null.
  meshSsh: () => ipcRenderer.invoke('mesh:ssh'),
  // Approval cards: open the passkey page of another site in a small window, and close it after the approval.
  openApproval: (url) => ipcRenderer.invoke('approval:open', String(url)),
  closeApproval: (url) => ipcRenderer.invoke('approval:close', String(url)),
  // A connector's sign-in on a server's Taskdesk network: this app receives the provider's answer on 127.0.0.1 and hands
  // it to the server (oauthcallback.cjs). Start answers { redirect } or null (not on the network); Expect names the
  // sign-in the server started (its authorize address) so only that answer counts.
  oauthCallbackStart: (name) => ipcRenderer.invoke('oauth-callback:start', String(name)),
  oauthCallbackExpect: (url) => ipcRenderer.invoke('oauth-callback:expect', String(url)),
  oauthCallbackCancel: () => ipcRenderer.invoke('oauth-callback:cancel'),
  onOAuthCallbackDone: (cb) => {
    const on = (_e, r) => cb(r);
    ipcRenderer.on('oauth-callback:done', on);
    return () => ipcRenderer.removeListener('oauth-callback:done', on);
  },
  // A download of this window was saved into the Downloads folder (main.cjs hookDownloads, downloads.cjs; never the
  // system's Save dialog): { state: 'completed' | 'cancelled' | 'interrupted', name, folder }.
  onDownloadDone: (cb) => {
    const on = (_e, r) => cb(r);
    ipcRenderer.on('download:done', on);
    return () => ipcRenderer.removeListener('download:done', on);
  },
  // The page's language (web/i18n.ts, at start and on every change): the app's menus and dialogs follow it (i18n.cjs).
  setLanguage: (lang) => ipcRenderer.send('app:lang', String(lang)),
  // The person's own keys (web/keymap.ts, Settings › Keybindings): the menu's accelerators follow them.
  // The preview shows any http(s) site in a session of its own (main.cjs WEB_PARTITION): an older app refuses them.
  webPreview: () => true,
  setKeys: (map) => ipcRenderer.send('app:keys', map && typeof map === 'object' ? { ...map } : {}),
};

contextBridge.exposeInMainWorld(
  'taskdeskApp',
  Object.fromEntries(Object.entries(calls).filter(([name]) => !ONLY_ON[name] || ONLY_ON[name].includes(process.platform))),
);
