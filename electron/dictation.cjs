// Dictation by holding a key: hold fn and speak, release and the text is typed where the cursor is.
// Fast after the release: each piece up to a pause is transcribed while the person still speaks (dictsegments.cjs),
// so the release only waits for the short tail, or for nothing when the live text already heard it.
// A short tap on fn does nothing (hold to talk); the toggle key (⌃⌥D) starts hands-free mode and ends it. Esc cancels.
// fn comes from a small Swift helper (taskdesk-fn); speech is turned into text by the Taskdesk service
// (whisper.cpp on this Mac). Hold to talk and hands-free run only while Taskdesk is the front app, and the text
// goes only into the reply box. The overlay window stays hidden: it is the microphone, not a bar on the screen.
const appleSpeech = require('./applespeech.cjs');
const { execFile } = require('node:child_process');
const { PASTE_SCRIPT, powershellArgs } = require('./platform.cjs');
const { t: L } = require('./i18n.cjs');
const { quietLevel, peakIn, findCut, wantPartial, joinText } = require('./dictsegments.cjs');
const { micProblem } = require('./micpick.cjs');
const { wantsFnHelper } = require('./permissions.cjs');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const RATE = 16000;
const TAP_MS = 300; // a shorter fn press is a tap: nothing (hold to talk, by holding a key; hands-free is the toggle key)
const PARTIAL_MS = 650; // how often the live text updates while the person speaks
const TICK_MS = 100; // how often a finished piece or a pause is looked for (dictsegments.cjs)
const SHOW_AFTER_MS = 200; // the bar shows after this; a shortcut (⌥ + L, fn + ←) cancels before it appears
const END_WAIT_MS = 250; // after release: wait at most this long for the last audio chunk
const CONFIG = path.join(os.homedir(), '.taskdesk', 'dictation.json');

/** The dictation bar's sentence when the microphone does not start (the overlay's getUserMedia error name): what to do,
 *  never the browser's own text ("Requested device not found"). The page's voice messages say the same (web/voice.ts). */
function micText(name, platform = process.platform) {
  const p = micProblem(name);
  if (p === 'none') return L('No microphone found. Connect one and try again.');
  if (p === 'busy') return L('The microphone is in use or not working. Close other apps that use it and try again.');
  if (p === 'other') return L('The microphone did not start. Check that it is connected and try again.');
  if (platform === 'win32') return L('The microphone is blocked. Turn it on in Windows Settings › Privacy & security › Microphone.');
  if (platform === 'darwin') return L('The microphone is blocked. Allow Taskdesk in System Settings › Privacy & Security › Microphone.');
  return L("The microphone is blocked. Check your system's privacy and sound settings.");
}

// Keys that can start dictation. fn works on keyboards that report it (on by default, off in View › Dictation);
// the extra key is for keyboards whose fn never reaches macOS (Logitech MX Keys and most other non-Apple keyboards).
// `key: 'fn'` means no extra key.
const KEYS = [
  { spec: 'fn', label: 'None' },
  { spec: 'key:61', label: 'Right Option (⌥)' },
  { spec: 'key:54', label: 'Right Command (⌘)' },
  { spec: 'key:62', label: 'Right Control (⌃)' },
];
function keyLabel(spec) {
  const k = KEYS.find((x) => x.spec === spec);
  if (k) return k.label;
  const f = { 105: 'F13', 107: 'F14', 113: 'F15', 106: 'F16', 64: 'F17', 79: 'F18', 80: 'F19', 90: 'F20' }[spec.split(':')[1]];
  if (spec.startsWith('key:') && f) return f;
  if (spec === 'hidpp:259') return 'Dictation key 🎤 (Logitech)';
  return spec.startsWith('hid:') ? `Special key (${spec.slice(4)})` : spec;
}
/** The hands-free key (start, and stop again) as an Electron accelerator. */
const TOGGLE = 'Control+Alt+D';
const MODS = ['Control', 'Alt', 'Shift', 'Command', 'Super'];
/** A hands-free key the person may set: one or more modifiers, then one key (A–Z, 0–9, F1–F24, Space). */
function validToggle(v) {
  if (typeof v !== 'string') return false;
  const parts = v.split('+');
  const k = parts.pop();
  return parts.length > 0 && parts.every((m) => MODS.includes(m)) && new Set(parts).size === parts.length && /^([A-Z0-9]|F([1-9]|1[0-9]|2[0-4])|Space)$/.test(k);
}
/** A hold key the helper reports (`fn`, `key:<code>`, `hid:…`, `hidpp:<n>`). */
const validKey = (v) => typeof v === 'string' && /^(fn|key:\d{1,4}|hidpp:\d{1,5}|hid:[\w:.-]{1,40})$/.test(v);
function loadConfig() {
  const base = { key: 'fn', fn: true, builtIn: true, toggle: TOGGLE };
  try {
    const c = { ...base, ...JSON.parse(fs.readFileSync(CONFIG, 'utf8')) };
    return validToggle(c.toggle) ? c : { ...c, toggle: TOGGLE };
  } catch {
    return base;
  }
}

function wav(samples) {
  const buf = Buffer.alloc(44 + samples.length * 2);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + samples.length * 2, 4);
  buf.write('WAVEfmt ', 8);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(RATE, 24);
  buf.writeUInt32LE(RATE * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(samples.length * 2, 40);
  Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength).copy(buf, 44);
  return buf;
}

// `deliver` and `askMic` are for tests only.
function setup({ serviceUrl, serviceHeaders = () => ({}), getMainWindow, helperPath, log = () => {}, deliver, askMic = true, onChange = () => {}, apple = appleSpeech.create() }) {
  const { BrowserWindow, app, clipboard, globalShortcut, ipcMain, screen, shell, systemPreferences } = require('electron');
  let config = loadConfig();
  // The person's dictation languages (GET /api/dictate): Apple Speech needs one.
  let languages = [];
  // Apple Speech on this Mac (Settings › Voice, `config.speech`): the audio stays here, only the text goes to Taskdesk.
  // The default where this Mac has it (macOS 26): no model to download and nothing on the service's CPU. `service`:
  // the person turned it off, Taskdesk transcribes.
  let appleHere = false;
  Promise.resolve(apple.status?.())
    .then((st) => (appleHere = !!st?.available))
    .catch(() => {});
  const onMac = () => config.speech === 'apple' || (config.speech == null && appleHere);
  function saveConfig(patch) {
    config = { ...config, ...patch };
    try {
      fs.writeFileSync(CONFIG, JSON.stringify(config, null, 2));
    } catch (err) {
      log('config not saved', err.message);
    }
    sendKeys();
    onChange();
  }
  // The person's voice input switch (Settings › Voice, `voice`): off, the keys are let go (another tool such as
  // another dictation tool can have fn) and nothing starts. Read from GET /api/dictate (`off`); an unreachable service keeps the last.
  let voiceOff = false;
  // Also read right before Apple Speech writes something down (`fresh`), so a language just added in Settings › Voice
  // counts at once and not only after the next 15 s read.
  async function readVoice(ms = 5000) {
    try {
      const res = await fetch(`${serviceUrl}/api/dictate`, { headers: { 'x-taskdesk': '1', ...serviceHeaders() }, signal: AbortSignal.timeout(ms) });
      if (!res.ok) return;
      const body = await res.json();
      if (Array.isArray(body.languages)) languages = body.languages.map(String);
      const off = body.off === true;
      if (off === voiceOff) return;
      voiceOff = off;
      log(`voice input ${off ? 'off' : 'on'}`);
      if (off && rec) cancel();
      sendKeys();
      syncHelper();
      onChange();
    } catch {
      // keep the last state
    }
  }
  function sendKeys() {
    const keys = voiceOff ? [] : [config.fn ? 'fn' : '', config.key === 'fn' ? '' : config.key].filter(Boolean);
    helper?.stdin.write(`keys ${keys.join(',')}\n`);
  }
  let helper = null;
  let overlay = null;
  // The dictation key: held now, and when it last went down and up (start can wait for the microphone prompt).
  const key = { held: false, downAt: 0, upAt: 0 };
  let starting = false;
  let helperState = 'starting'; // starting | ready | noperm | missing
  // One dictation at a time.
  let recNo = 0;
  let rec = null; // { id, mode, downAt, chunks, peaks, samples, peak, target, busy, sentChunks, pieces, cutChunk, done, timer, text, ended }

  function send(ch, ...args) {
    if (overlay && !overlay.isDestroyed()) overlay.webContents.send(ch, ...args);
  }

  function place() {
    const d = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    const w = 620;
    const h = 96;
    overlay.setBounds({ x: Math.round(d.workArea.x + (d.workArea.width - w) / 2), y: d.workArea.y + d.workArea.height - h - 24, width: w, height: h });
  }

  function makeOverlay() {
    overlay = new BrowserWindow({
      width: 620,
      height: 96,
      show: false,
      frame: false,
      transparent: true,
      resizable: false,
      movable: false,
      focusable: false,
      hasShadow: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      // macOS: a non-activating panel floats over full-screen apps and on every Space by itself.
      ...(process.platform === 'darwin' ? { type: 'panel' } : {}),
      webPreferences: { contextIsolation: true, sandbox: true, backgroundThrottling: false, preload: path.join(__dirname, 'overlay-preload.cjs') },
    });
    overlay.setAlwaysOnTop(true, 'screen-saver');
    // skipTransformProcessType: without it, visibleOnFullScreen makes Electron hide the Dock icon for good (the whole
    // app turns into a UIElement): Taskdesk's window stayed on screen, but it had no Dock dot, never owned the menu
    // bar and a click into it left the other app in front.
    overlay.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
    overlay.setIgnoreMouseEvents(true);
    overlay.loadFile(path.join(__dirname, 'overlay.html'));
    overlay.webContents.on('console-message', (e) => log('overlay:', e.message ?? e));
    overlay.on('closed', () => {
      overlay = null;
    });
  }

  // The popup for text no box took (nothing focused): near the mouse, the text, Copy (Enter) and Close (Esc).
  // The text is not put on the clipboard by itself: the person's clipboard stays theirs until they press Copy.
  let popup = null;
  function showPopup(text) {
    send('dict:state', { state: 'done' });
    setTimeout(() => !rec && overlay?.hide(), 400);
    const W = 420;
    const H = Math.min(260, 110 + Math.ceil(text.length / 52) * 19);
    const pt = screen.getCursorScreenPoint();
    const wa = screen.getDisplayNearestPoint(pt).workArea;
    const x = Math.min(Math.max(pt.x - W / 2, wa.x + 8), wa.x + wa.width - W - 8);
    const y = Math.min(Math.max(pt.y + 18, wa.y + 8), wa.y + wa.height - H - 8);
    if (!popup || popup.isDestroyed()) {
      popup = new BrowserWindow({
        width: W,
        height: H,
        x: Math.round(x),
        y: Math.round(y),
        show: false,
        frame: false,
        transparent: true,
        resizable: false,
        hasShadow: false,
        skipTaskbar: true,
        alwaysOnTop: true,
        webPreferences: { contextIsolation: true, sandbox: true, preload: path.join(__dirname, 'dictpopup-preload.cjs') },
      });
      popup.setAlwaysOnTop(true, 'screen-saver');
      popup.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
      popup.on('closed', () => (popup = null));
      popup.on('blur', () => setTimeout(() => popup && !popup.isDestroyed() && !popup.isFocused() && popup.close(), 20000));
      popup.loadFile(path.join(__dirname, 'dictpopup.html'));
    } else popup.setBounds({ x: Math.round(x), y: Math.round(y), width: W, height: H });
    const p = popup;
    const put = () => {
      p.webContents.send('dictpopup:text', text);
      p.show();
      p.focus();
    };
    if (p.webContents.isLoading()) p.webContents.once('did-finish-load', put);
    else put();
    log('dictation popup', text.length);
  }
  ipcMain.on('dictpopup:copy', (e, text) => {
    if (popup && e.sender === popup.webContents) clipboard.writeText(text);
  });
  ipcMain.on('dictpopup:close', (e) => {
    if (popup && e.sender === popup.webContents) popup.close();
  });

  // `r.lang`: the language the first live text was in (the service guesses it). Sent from then on, so whisper skips its
  // language detection, about 0.8 s of every request.
  async function post(samples, r) {
    if (onMac()) {
      const system = typeof app?.getPreferredSystemLanguages === 'function' ? app.getPreferredSystemLanguages() : [];
      // Always let Apple Speech score all configured languages on the fly (never lock one for the whole recording).
      const res = await apple.transcribe(wav(samples), [...languages, ...system, 'en'], languages);
      const code = res.locale ? res.locale.split(/[-_]/)[0].toLowerCase() : '';
      if (r && res.text && code) r.lastLang = code;
      return res.text;
    }
    const res = await fetch(`${serviceUrl}/api/dictate?lang=${r?.lang || 'auto'}`, {
      method: 'POST',
      headers: { 'x-taskdesk': '1', ...serviceHeaders(), 'content-type': 'audio/wav' },
      body: wav(samples),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
    if (r && !r.lang && (body.language === 'de' || body.language === 'en')) r.lang = body.language;
    return body.text || '';
  }

  // Audio sample where chunk `c` starts.
  function sampleAt(r, c) {
    let n = 0;
    for (let i = 0; i < c && i < r.chunks.length; i++) n += r.chunks[i].length;
    return n;
  }

  // The audio of chunks [from, to).
  function audio(r, from, to = r.chunks.length) {
    const parts = r.chunks.slice(from, to);
    const out = new Int16Array(parts.reduce((n, c) => n + c.length, 0));
    let at = 0;
    for (const c of parts) {
      out.set(c, at);
      at += c.length;
    }
    return out;
  }

  // The live text: the finished pieces and the newest text of the tail.
  function showLive(r, tail = '') {
    const text = joinText([...r.pieces, tail]);
    // Right after a piece ends the tail has no text yet: keep the longer live text until it has.
    if (r.ended || !text || (!tail && text.length < r.text.length)) return;
    r.text = text;
    send('dict:text', { text, cut: false });
    if (r.target === 'taskdesk') pageLive('text', text, r.id);
  }

  // Every TICK_MS while recording: one request at a time (whisper runs them one after the other anyway). A piece
  // that ended at a pause goes first (its text is final), else the tail is transcribed for the live text.
  async function tick(r) {
    if (r.busy || r.ended) return;
    const level = quietLevel(r.peak);
    const cut = findCut(r.peaks, r.cutChunk, r.chunks.length, level);
    if (cut < 0) return wantPartial(r.peaks, r.sentChunks, level, Date.now() - r.sentAt, PARTIAL_MS) && partial(r);
    r.busy = true;
    try {
      await commit(r, cut, level);
      showLive(r);
    } catch (err) {
      if (!r.ended) send('dict:state', { state: 'error', message: String(err.message || err) });
    } finally {
      r.busy = false;
    }
  }

  // Ends the piece [cutChunk, cut): its text is final. The last live text stands in when it heard exactly this piece
  // plus only quiet after the cut (the pause): no request at all.
  async function commit(r, cut, level) {
    const d = r.done;
    let text;
    if (peakIn(r.peaks, r.cutChunk, cut) < level) text = '';
    else if (d && d.from === r.cutChunk && d.upTo >= cut && peakIn(r.peaks, cut, d.upTo) < level) text = d.text;
    else text = await post(audio(r, r.cutChunk, cut), r);
    r.pieces.push(text);
    r.cutChunk = cut;
    r.done = null;
  }

  async function partial(r) {
    const n = r.chunks.length;
    if (r.busy || r.ended || n === r.sentChunks || sampleAt(r, n) - sampleAt(r, r.cutChunk) < RATE * 0.4) return;
    if (peakIn(r.peaks, r.cutChunk, n) < quietLevel(r.peak)) return;
    r.busy = true;
    r.sentChunks = n;
    r.sentAt = Date.now();
    const from = r.cutChunk;
    try {
      const text = await post(audio(r, from, n), r);
      // The release and the next piece can use it instead of asking again.
      r.done = { from, upTo: n, text };
      showLive(r, text);
    } catch (err) {
      if (!r.ended) send('dict:state', { state: 'error', message: String(err.message || err) });
    } finally {
      r.busy = false;
    }
  }

  async function start(mode, forceTarget) {
    if (rec || starting || voiceOff) return;
    const main = getMainWindow();
    const focused = !!(main && !main.isDestroyed() && main.isFocused());
    // Hold to talk and hands-free only while Taskdesk is in front. A call that already names taskdesk (the page)
    // may start while the window is still coming forward. Checked first, so fn in another app never opens the mic.
    if (!forceTarget && !focused) return void log('dictation ignored: Taskdesk is not the front app');
    const target = forceTarget || 'taskdesk';
    if (target !== 'taskdesk') return void log('dictation ignored: only the Taskdesk chat');
    if (onMac()) void readVoice(1500); // the languages, fresh before the first piece is written down
    if (!overlay) makeOverlay();
    if (askMic && process.platform === 'darwin' && systemPreferences.getMediaAccessStatus('microphone') !== 'granted') {
      starting = true;
      const ok = await systemPreferences.askForMediaAccess('microphone').finally(() => (starting = false));
      if (!ok) return void log('dictation: no microphone access');
    }
    rec = { id: `${Date.now()}-${++recNo}`, mode, downAt: mode === 'hold' && key.held ? key.downAt : Date.now(), chunks: [], peaks: [], samples: 0, peak: 0, target, busy: false, sentChunks: 0, sentAt: 0, pieces: [], cutChunk: 0, text: '', ended: false };
    rec.timer = setInterval(() => rec && tick(rec), TICK_MS);
    place();
    send('dict:start', { mode, mic: micChoice(), mics: Array.isArray(config.mics) ? config.mics : [] });
    const r = rec;
    // The reply box shows the recording pill. Anywhere else (another field, no task): stop at once, no bar.
    const accept = (res) => {
      if (rec !== r) return;
      if (res === 'composer' || res === 'opening') return;
      log('dictation not in the chat', res);
      cancel();
    };
    pageLive('start', '', r.id).then((res) => {
      log('page start', res);
      if (res === 'opening') {
        setTimeout(() => {
          if (rec !== r) return;
          readPage().then((s) => {
            log('page attach', s);
            let st = '';
            try {
              st = JSON.parse(s)?.res || '';
            } catch {
              st = '';
            }
            accept(st);
          });
        }, 700);
        return;
      }
      accept(res);
    });
    pageState('rec');
    log('dictation start', mode, target, `focused=${main ? main.isFocused() : 'none'}`, `visible=${main ? main.isVisible() : 'none'}`);
    // The key went up while this started (the microphone prompt): a tap listens on, a hold ends now.
    if (mode === 'hold' && !key.held && key.upAt >= key.downAt) {
      if (key.upAt - key.downAt < TAP_MS) cancel();
      else void stop();
    }
  }

  // Tell the Taskdesk page the state, so its mic button shows it: rec | busy | idle.
  // The reply box draws the same waveform as the mic button. A level at most every 80 ms.
  let levelAt = 0;
  function pageLevel(peak) {
    const now = Date.now();
    if (now - levelAt < 80) return;
    levelAt = now;
    const main = getMainWindow();
    if (!main || main.isDestroyed()) return;
    const n = Math.max(0, Math.min(1, Number(peak) || 0));
    main.webContents
      .executeJavaScript(`window.dispatchEvent(new CustomEvent('taskdesk:hold-level',{detail:${n}}))`)
      .catch(() => {});
  }

  function pageState(state) {
    const main = getMainWindow();
    if (!main || main.isDestroyed()) return;
    main.webContents
      .executeJavaScript(`window.dispatchEvent(new CustomEvent('taskdesk:dictation-state',{detail:${JSON.stringify(state)}}))`)
      .catch(() => {});
  }

  // Live text in the Taskdesk text box: start | text | polish | final | cancel.
  // Returns what the page did (window.__dictation), or null when the page could not be reached.
  function pageLive(phase, text = '', id = '') {
    const main = getMainWindow();
    if (!main || main.isDestroyed()) return Promise.resolve(null);
    return main.webContents
      .executeJavaScript(
        `window.__dictation=null;window.dispatchEvent(new CustomEvent('taskdesk:dictation-live',{detail:${JSON.stringify({ phase, text, id })}}));window.__dictation`,
      )
      .catch(() => null);
  }

  function readPage() {
    const main = getMainWindow();
    if (!main || main.isDestroyed()) return Promise.resolve(null);
    return main.webContents
      .executeJavaScript(`JSON.stringify({res:window.__dictation,focus:document.hasFocus(),active:document.activeElement&&document.activeElement.tagName})`)
      .catch((e) => String(e));
  }

  function finish(r) {
    clearInterval(r.timer);
    r.ended = true;
    if (rec === r) rec = null;
  }

  function cancel() {
    if (!rec) return;
    const r = rec;
    finish(r);
    pageState('idle');
    if (r.target === 'taskdesk') pageLive('cancel', '', r.id);
    send('dict:stop');
    // Cancelled before the bar showed (a shortcut like ⌥ + L): nothing to say.
    if (Date.now() - r.downAt < SHOW_AFTER_MS) return void overlay?.hide();
    send('dict:state', { state: 'cancelled' });
    setTimeout(() => !rec && overlay?.hide(), 500);
  }

  // The microphone did not start: end the recording like Esc, but the bar says why for a moment instead of "Cancelled".
  function failMic(message) {
    if (!rec) return;
    const r = rec;
    finish(r);
    pageState('idle');
    if (r.target === 'taskdesk') pageLive('cancel', '', r.id);
    send('dict:stop');
    send('dict:state', { state: 'error', message });
    overlay?.showInactive();
    setTimeout(() => !rec && overlay?.hide(), 4500);
  }

  async function stop() {
    // Once: a press while it already finishes (the last audio, the request) must not deliver it again.
    if (!rec || rec.stopping) return;
    rec.stopping = true;
    pageState('busy');
    try {
      await deliverText(rec);
    } finally {
      pageState('idle');
    }
  }

  async function deliverText(r) {
    clearInterval(r.timer);
    send('dict:stop');
    send('dict:state', { state: 'finishing' });
    // The overlay sends its last audio, then 'dict:ended'.
    const t0 = Date.now();
    await new Promise((resolve) => {
      r.onEnded = resolve;
      setTimeout(resolve, END_WAIT_MS);
    });
    while (r.busy) await new Promise((res) => setTimeout(res, 15));
    finish(r);
    // A new recording may start while this one is still on its way (request, clean-up): the bar is then that one's.
    const say = (...a) => !rec && send(...a);
    const inTaskdesk = r.target === 'taskdesk' && !deliver;
    let text = '';
    let reused = false;
    // Nothing above a whisper: no request, so a stray fn tap types nothing.
    if (r.samples > RATE * 0.25 && r.peak > 0.015) {
      // The pieces up to the last pause are done; only the tail after it is left.
      const level = quietLevel(r.peak);
      const d = r.done;
      let tail = '';
      // Only quiet after the last piece: nothing left to transcribe.
      if (r.cutChunk > 0 && peakIn(r.peaks, r.cutChunk, r.chunks.length) < level) reused = true;
      // The last live text heard the whole tail but a quiet end (the pause before release): use it, no second pass.
      else if (d && d.from === r.cutChunk && d.text && peakIn(r.peaks, d.upTo, r.chunks.length) < level) {
        tail = d.text;
        reused = true;
      } else {
        try {
          tail = await post(audio(r, r.cutChunk), r);
        } catch (err) {
          log('dictation error', String(err.message || err));
          if (inTaskdesk) pageLive('cancel', '', r.id);
          say('dict:state', { state: 'error', message: String(err.message || err) });
          if (!rec) overlay?.showInactive();
          setTimeout(() => !rec && overlay?.hide(), 2500);
          return;
        }
      }
      text = joinText([...r.pieces, tail]);
    }
    const tText = Date.now();
    log('dictation heard', `audio ${(r.samples / RATE).toFixed(1)} s`, `peak ${r.peak.toFixed(3)}`, text ? `${text.length} chars` : 'nothing');
    if (!text) {
      if (inTaskdesk) pageLive('cancel', '', r.id);
      say('dict:state', { state: 'empty' });
      setTimeout(() => !rec && overlay?.hide(), 700);
      return;
    }
    // The clean-up (Settings › Voice › Clean up transcripts, the person's one switch): Taskdesk answers with the text
    // as it is when it is off. Apple Speech's text also gets the person's dictionary and filler words there (`finish`).
    {
      say('dict:text', { text });
      say('dict:state', { state: 'polishing' });
      if (inTaskdesk) pageLive('polish', text, r.id);
      text = await polish(text, r.lang || r.lastLang);
    }
    say('dict:text', { text, final: true });
    (deliver || insert)(text, r.target, r.id);
    log(`dictation timing: text ${tText - t0} ms${reused ? ' (partial reused)' : ''}, ${r.pieces.length} pieces before, tail ${((r.samples - sampleAt(r, r.cutChunk)) / RATE).toFixed(1)} s, total ${Date.now() - t0} ms, audio ${(r.samples / RATE).toFixed(1)} s`);
    say('dict:state', { state: 'done' });
    setTimeout(() => {
      if (!rec) overlay?.hide();
    }, 900);
    log('dictation done', r.target, text.length);
  }

  // AI clean-up on this Mac (filler words, self-corrections, punctuation). The raw text wins when it fails.
  async function polish(text, lang) {
    try {
      const res = await fetch(`${serviceUrl}/api/dictate/cleanup`, {
        method: 'POST',
        headers: { 'x-taskdesk': '1', ...serviceHeaders(), 'content-type': 'application/json' },
        body: JSON.stringify(onMac() ? { text, finish: true, language: lang } : { text }),
        signal: AbortSignal.timeout(6000),
      });
      const body = await res.json().catch(() => ({}));
      // A failed clean-up still sends the text back (with the dictionary and filler words of `finish`).
      return (typeof body.text === 'string' && body.text) || text;
    } catch {
      return text;
    }
  }

  // "Set key…": the next special key the person presses becomes the dictation key.
  // Settings › Voice › Hold to talk › Change: waits for the key the helper learns (null: none or timed out).
  let learning = null;
  function learnKey() {
    if (!helper) return Promise.resolve(null);
    learning?.(null);
    return new Promise((resolve) => {
      learning = resolve;
      learn();
    });
  }
  function learn() {
    if (!helper) return;
    if (!overlay) makeOverlay();
    place();
    overlay.showInactive();
    send('dict:state', { state: 'learn' });
    helper.stdin.write('learn\n');
  }
  function learned(spec) {
    const fromSettings = learning;
    learning = null;
    if (spec) {
      // From Settings the key replaces the hold key; from the menu it is added (fn stays on).
      if (fromSettings) saveConfig(spec === 'fn' ? { fn: true, key: 'fn' } : { fn: false, key: spec });
      else saveConfig(spec === 'fn' ? { fn: true } : { key: spec });
      send('dict:state', { state: 'learned', message: spec === 'fn' ? 'fn / 🌐' : keyLabel(spec) });
    } else send('dict:state', { state: 'learn-failed' });
    setTimeout(() => {
      if (!rec) overlay?.hide();
    }, spec ? 1800 : 4000);
    fromSettings?.(spec || null);
  }

  function insert(text, target, id = '') {
    const main = getMainWindow();
    if (target === 'taskdesk' && main && !main.isDestroyed()) {
      pageLive('final', text, id).then((res) => {
        log('page final', res);
        // No box took the text (no task open, box gone): keep it on the clipboard so nothing is lost.
        if (res !== 'inserted' && res !== 'edited') showPopup(text);
      });
      return;
    }
    // Another app without the Mac's helper: Windows presses Ctrl+V through PowerShell; Linux has nothing that can press
    // paste, so the text stays on the clipboard.
    const winPaste = !helper && process.platform === 'win32';
    if (!helper && !winPaste) return void showPopup(text);
    // No text box in the front app (the helper says so): the popup, not a paste into nothing.
    if (helper) {
      frontFocus().then((f) => (f === 'none' ? showPopup(text) : pasteNow(text, winPaste)));
      return;
    }
    pasteNow(text, winPaste);
  }

  function pasteNow(text, winPaste) {
    // Another app: put the text on the clipboard, press ⌘V, then give the old clipboard back.
    const saved = { text: clipboard.readText(), html: clipboard.readHTML(), image: clipboard.readImage(), rtf: clipboard.readRTF() };
    clipboard.writeText(text);
    if (winPaste) {
      // The old clipboard comes back only after the paste ran (PowerShell needs a moment to start).
      execFile('powershell.exe', powershellArgs(PASTE_SCRIPT), { windowsHide: true, timeout: 10_000 }, (err) => {
        if (!err) return void setTimeout(() => restore(), 400);
        // Not pasted: the text stays on the clipboard, so nothing is lost.
        log('paste failed:', err.message.split('\n')[0]);
        showPopup(text);
      });
      return;
    }
    helper?.stdin.write('paste\n');
    setTimeout(() => restore(), 600);
    function restore() {
      const data = {};
      if (saved.text) data.text = saved.text;
      if (saved.html) data.html = saved.html;
      if (saved.rtf) data.rtf = saved.rtf;
      if (!saved.image.isEmpty()) data.image = saved.image;
      if (Object.keys(data).length) clipboard.write(data);
      else clipboard.clear();
    }
  }

  // Audio from the overlay: 16 kHz mono Int16 chunks with their peak level.
  ipcMain.on('dict:audio', (e, { pcm, peak }) => {
    if (!overlay || e.sender !== overlay.webContents || !rec) return;
    const chunk = new Int16Array(pcm);
    rec.chunks.push(chunk);
    rec.peaks.push(peak);
    rec.samples += chunk.length;
    rec.peak = Math.max(rec.peak, peak);
    if (rec.target === 'taskdesk') pageLevel(peak);
  });
  ipcMain.on('dict:ended', (e) => {
    if (overlay && e.sender === overlay.webContents) {
      for (const r of [rec]) r?.onEnded?.();
    }
  });
  // The inputs the overlay sees, for View › Dictation › Microphone.
  let mics = [];
  ipcMain.on('dict:devices', (e, labels) => {
    if (!overlay || e.sender !== overlay.webContents || !Array.isArray(labels)) return;
    const next = labels.filter((l) => typeof l === 'string' && l).slice(0, 20);
    if (next.join('\n') === mics.join('\n')) return;
    mics = next;
    onChange();
  });
  ipcMain.on('dict:mic-error', (e, name) => {
    if (overlay && e.sender === overlay.webContents) {
      log('mic error', name);
      failMic(micText(name));
    }
  });

  // Ask the helper whether a text box is focused in the front app: 'text' | 'none' | 'unknown' (also when it does not answer).
  let focusWait = null;
  function frontFocus() {
    if (!helper) return Promise.resolve('unknown');
    return new Promise((resolve) => {
      const t = setTimeout(() => {
        focusWait = null;
        resolve('unknown');
      }, 500);
      focusWait = (v) => {
        clearTimeout(t);
        resolve(v);
      };
      helper.stdin.write('focus\n');
    });
  }

  function onKey(word) {
    if (word === 'down') Object.assign(key, { held: true, downAt: Date.now() });
    else if (word === 'up') Object.assign(key, { held: false, upAt: Date.now() });
    if (word === 'down' || word === 'up' || word === 'other' || word.startsWith('perm ') || word.startsWith('hidpp ')) log('key', word);
    if (word === 'down') {
      if (rec && rec.mode === 'free') return void stop();
      if (!rec) void start('hold');
    } else if (word === 'up') {
      if (!rec || rec.mode !== 'hold') return;
      // A tap (or fn pressed by accident): drop it, nothing typed.
      if (Date.now() - rec.downAt < TAP_MS) cancel();
      else void stop();
    } else if (word === 'other') {
      // fn was a modifier (fn + arrow, fn + F-key): not dictation.
      if (rec && rec.mode === 'hold') cancel();
    } else if (word === 'esc') {
      if (rec) cancel();
    } else if (word.startsWith('learned ')) {
      learned(word.slice(8));
    } else if (word === 'learn-timeout') {
      learned(null);
    } else if (word === 'ready' || word === 'noperm') {
      helperState = word;
      log('fn helper', word);
      onChange();
    } else if (word.startsWith('focus ')) {
      const w = focusWait;
      focusWait = null;
      w?.(word.slice(6));
    } else if (word === 'noaccess') {
      log('fn helper: no Accessibility permission, cannot paste');
    }
  }

  // The fn helper runs only while the person's voice input is on (permissions.cjs `wantsFnHelper`): it never asks macOS
  // for anything by itself, and with voice input off it does not even look (#1426).
  let quitting = false;
  function syncHelper() {
    const want = wantsFnHelper({ platform: process.platform, voiceOff, quitting });
    if (want && !helper && helperState !== 'missing') startHelper();
    else if (!want && helper) {
      helper.kill();
      helper = null;
      helperState = 'starting';
    }
  }
  function startHelper() {
    if (!fs.existsSync(helperPath)) {
      helperState = 'missing';
      log('fn helper missing', helperPath);
      return;
    }
    const me = spawn(helperPath, [], { stdio: ['pipe', 'pipe', 'ignore'] });
    helper = me;
    let restarted = false;
    const restart = () => {
      if (restarted || helper !== me) return; // stopped on purpose (voice input off)
      restarted = true;
      helper = null;
      setTimeout(syncHelper, 3000);
    };
    me.stdin.on('error', () => {});
    me.on('error', (e) => {
      log('fn helper error', e.message);
      restart();
    });
    sendKeys();
    let buf = '';
    me.stdout.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        onKey(buf.slice(0, i).trim());
        buf = buf.slice(i + 1);
      }
    });
    me.on('exit', restart);
  }

  /** Which input dictation records from: 'auto', 'system' or an input's name. `builtIn: false` is the switch of
   *  the first version (Prefer Built-in Microphone off), the same as 'system'. */
  const micChoice = () => (typeof config.mic === 'string' && config.mic ? config.mic : config.builtIn === false ? 'system' : 'auto');
  /** View › Dictation › Microphone: automatic, the system's default, or one input by name. */
  const micMenu = () => {
    const now = micChoice();
    const named = now !== 'auto' && now !== 'system' && !mics.includes(now) ? [{ label: `${now} ${L('(not connected)')}`, type: 'radio', checked: true, click: () => saveConfig({ mic: now }) }] : [];
    return [
      { type: 'separator' },
      { label: L('Microphone'), enabled: false },
      { label: L('Automatic (built-in, not AirPods)'), type: 'radio', checked: now === 'auto', click: () => saveConfig({ mic: 'auto', builtIn: true }) },
      { label: L('System Default'), type: 'radio', checked: now === 'system', click: () => saveConfig({ mic: 'system' }) },
      ...mics.map((m) => ({ label: m, type: 'radio', checked: now === m, click: () => saveConfig({ mic: m }) })),
      ...named,
    ];
  };

  /** View › Dictation on the Mac: fn, the extra key and AI clean-up. */
  const macKeys = () => [
    { type: 'separator' },
    { label: L('Hold fn / 🌐 to Dictate'), type: 'checkbox', checked: !!config.fn, click: (item) => saveConfig({ fn: item.checked }) },
    { type: 'separator' },
    { label: L('Extra Dictation Key'), enabled: false },
    ...KEYS.map((k) => ({
      label: L(k.label),
      type: 'radio',
      checked: config.key === k.spec,
      click: () => saveConfig({ key: k.spec }),
    })),
    ...(KEYS.some((k) => k.spec === config.key) ? [] : [{ label: L(keyLabel(config.key)), type: 'radio', checked: true }]),
    { label: L('Set Key… (press it)'), click: learn },
    ...micMenu(),
  ];

  if (process.platform !== 'darwin') helperState = 'missing';
  // Windows and Linux have no fn helper: Ctrl+Alt+D starts and stops dictation everywhere, also in another app (the
  // text goes into the app in front), not only while Taskdesk has the focus.
  let registered = null;
  /** The hands-free key on Windows and Linux, in every app; true when it works (false: another app has it). */
  function registerToggle() {
    if (process.platform === 'darwin') return true;
    if (registered === config.toggle) return true;
    try {
      if (registered) globalShortcut.unregister(registered);
      registered = null;
      if (!globalShortcut.register(config.toggle, () => (rec ? stop() : start('free')))) {
        log(`${config.toggle} is taken by another app`);
        return false;
      }
      registered = config.toggle;
      return true;
    } catch (err) {
      log('global shortcut:', err.message);
      return false;
    }
  }
  registerToggle();
  makeOverlay();
  // The helper starts once the voice input switch is known (an unreachable service: on, as before).
  void readVoice().finally(syncHelper);
  setInterval(() => void readVoice(), 15_000).unref?.();
  let liveApple = null;
  let liveSeq = 0;
  const stopLiveApple = async (id) => {
    // A stop while a start is still in flight: the start then stops the session it gets.
    if (id == null || id === liveSeq) liveSeq++;
    if (!liveApple || (id != null && liveApple.id !== id)) return;
    const s = liveApple.session;
    liveApple = null;
    await s.stop().catch(() => {});
  };

  return {
    status: () => ({ helper: helperState }),
    /** The Input Monitoring prompt, only on the person's request (the helper never asks by itself). */
    askListen: () => {
      if (!helper && process.platform === 'darwin') startHelper();
      helper?.stdin.write('ask\n');
    },
    toggle: (target) => (rec ? stop() : start('free', target)),
    /** The reply box's ✓ and × (the same pill as the mic button). */
    stop: () => void stop(),
    cancel: () => cancel(),
    /** Settings › Voice: Apple Speech on this Mac ({available, why, locales, on}) and turning it on or off. */
    appleSpeech: async () => ({ ...(await apple.status()), on: onMac() }),
    setAppleSpeech: (on) => saveConfig({ speech: on ? 'apple' : 'service' }),
    /** Live on-device Apple Speech preview while recording in a composer box. */
    appleLiveStart: async (onText) => {
      if (!apple.startLive) return null;
      await stopLiveApple();
      await readVoice(1500);
      const id = ++liveSeq;
      const system = typeof app?.getPreferredSystemLanguages === 'function' ? app.getPreferredSystemLanguages() : [];
      const session = await apple.startLive([...languages, ...system, 'en'], languages, (text) => {
        if (liveApple?.id === id) onText(id, text);
      });
      if (!session) return null;
      // Another start or stop may have happened while `startLive` prepared the locale.
      if (id !== liveSeq) {
        await session.stop().catch(() => {});
        return null;
      }
      liveApple = { id, session };
      return { id };
    },
    appleLiveChunk: (id, pcm) => {
      if (liveApple && liveApple.id === id) liveApple.session.push(pcm);
    },
    appleLiveStop: (id) => stopLiveApple(id),
    /** Settings › Voice › Test: a WAV through Apple Speech and the clean-up, the way a dictation goes. */
    appleTest: async (audio) => {
      await stopLiveApple();
      await readVoice(1500);
      const system = typeof app?.getPreferredSystemLanguages === 'function' ? app.getPreferredSystemLanguages() : [];
      let t = Date.now();
      const { text: raw, locale } = await apple.transcribe(audio, [...languages, ...system, 'en'], languages);
      const ms = Date.now() - t;
      t = Date.now();
      const text = raw ? await polish(raw, locale.split(/[-_]/)[0].toLowerCase()) : '';
      return { raw, text, ms, cleanupMs: raw ? Date.now() - t : 0, engine: 'Apple Speech', language: locale };
    },
    /** Settings › Voice › Shortcuts: this computer's dictation keys. `hold`: fn and/or another key held to talk (only
     *  where the fn helper runs, the Mac); `toggle`: the hands-free key. */
    shortcuts: () => ({
      hold: helperState === 'missing' ? null : { fn: !!config.fn, key: config.key === 'fn' ? null : config.key, label: config.key === 'fn' ? null : keyLabel(config.key) },
      toggle: config.toggle,
      taken: process.platform !== 'darwin' && registered !== config.toggle,
    }),
    /** Settings › Voice › Shortcuts: `{fn?, key?, toggle?}`; a wrong value is refused (false). */
    setShortcuts: (patch) => {
      const next = {};
      if (patch && typeof patch.fn === 'boolean') next.fn = patch.fn;
      if (patch && patch.key !== undefined) {
        if (!validKey(patch.key)) return false;
        next.key = patch.key;
      }
      if (patch && patch.toggle !== undefined) {
        if (!validToggle(patch.toggle)) return false;
        next.toggle = patch.toggle;
      }
      if (!Object.keys(next).length) return false;
      saveConfig(next);
      return registerToggle();
    },
    /** Settings › Voice › Hold to talk › Change: the next special key the person holds (the helper's learn). */
    learnKey: () => learnKey(),
    /** Settings › Voice › Microphone: this computer's order (labels, "default" for the system's). */
    setMics: (order) => saveConfig({ mics: Array.isArray(order) ? order.filter((x) => typeof x === 'string').slice(0, 50) : [] }),
    /** Menu items for View › Dictation. */
    menu: () => [
      ...(voiceOff ? [{ label: L('Voice input is off (Settings › Voice)'), enabled: false }, { type: 'separator' }] : []),
      ...(helperState === 'noperm'
        ? [
            {
              label: L('Hold fn to dictate: allow Input Monitoring…'),
              click: () => {
                helper?.stdin.write('ask\n');
                shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_ListenEvent');
              },
            },
            { type: 'separator' },
          ]
        : []),
      { label: L('Start / Stop Dictation'), accelerator: config.toggle, click: () => (rec ? stop() : start('free')) },
      // fn and the extra key come from the Mac's helper (taskdesk-fn). Hold and hands-free run only in the Taskdesk
      // reply box, on every platform.
      ...(process.platform !== 'darwin' ? [...micMenu()] : macKeys()),
    ],
    quit: () => {
      quitting = true;
      helper?.kill();
      if (registered) globalShortcut.unregister(registered);
    },
    capture: () => overlay?.webContents.capturePage(), // tests and screenshots
    popup: (text) => showPopup(text), // tests and screenshots
  };
}

module.exports = { setup, validToggle, validKey };
