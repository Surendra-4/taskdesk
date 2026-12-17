// A small headless Chrome driver over the DevTools protocol, with no dependency: Node's own WebSocket and fetch.
// Used by the design audit (scripts/design-audit.mjs) and its screenshots. Chrome comes from $CHROME, else the usual
// places (GitHub's Ubuntu runners have google-chrome).
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const CANDIDATES = ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/opt/google/chrome/chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']

export function findChrome() {
  const c = [process.env.CHROME, ...CANDIDATES].find(p => p && fs.existsSync(p))
  if (!c) throw new Error('No Chrome found: set CHROME to its path.')
  return c
}

/** Start Chrome headless; resolves with { browser, close }. */
export async function launch({ chrome = findChrome() } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-headless-'))
  const proc = spawn(chrome, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${dir}`, '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--hide-scrollbars', '--force-color-profile=srgb', '--font-render-hinting=none', ...(process.getuid?.() === 0 ? ['--no-sandbox'] : []), 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] })
  const wsUrl = await new Promise((resolve, reject) => {
    let buf = ''
    const t = setTimeout(() => reject(new Error('Chrome did not start: ' + buf.slice(-500))), 20000)
    proc.stderr.on('data', d => {
      buf += d
      const m = /DevTools listening on (ws:\/\/\S+)/.exec(buf)
      if (m) { clearTimeout(t); resolve(m[1]) }
    })
    proc.on('exit', c => reject(new Error(`Chrome exited (${c}): ${buf.slice(-500)}`)))
  })
  const browser = await connect(wsUrl)
  const close = async () => {
    const gone = new Promise(r => (proc.exitCode !== null ? r() : proc.once('exit', r)))
    try { await browser.send('Browser.close') } catch {}
    await Promise.race([gone, new Promise(r => setTimeout(r, 5000))])
    if (proc.exitCode === null) proc.kill('SIGKILL')
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
  return { browser, close }
}

/** One CDP connection: `send(method, params, sessionId)` and `on(event, fn)`. */
async function connect(url) {
  const ws = new WebSocket(url)
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej })
  let id = 0
  const waiting = new Map(), listeners = []
  ws.onmessage = ev => {
    const msg = JSON.parse(ev.data)
    if (msg.id && waiting.has(msg.id)) {
      const { resolve, reject } = waiting.get(msg.id)
      waiting.delete(msg.id)
      msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result)
    } else if (msg.method) for (const l of listeners) l(msg)
  }
  return {
    send: (method, params = {}, sessionId) => new Promise((resolve, reject) => {
      const n = ++id
      waiting.set(n, { resolve, reject })
      ws.send(JSON.stringify({ id: n, method, params, ...(sessionId ? { sessionId } : {}) }))
    }),
    on: fn => listeners.push(fn),
  }
}

/** A page (tab) with the few calls the audit needs. */
export async function newPage(browser, { width = 1280, height = 900, scale = 1, dark = false, reducedMotion = true } = {}) {
  const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank' })
  const { sessionId } = await browser.send('Target.attachToTarget', { targetId, flatten: true })
  const s = (m, p) => browser.send(m, p, sessionId)
  await s('Page.enable')
  await s('Runtime.enable')
  await s('DOM.enable')
  const errors = []
  browser.on(msg => {
    if (msg.sessionId !== sessionId) return
    if (msg.method === 'Runtime.exceptionThrown') errors.push(msg.params.exceptionDetails?.exception?.description ?? msg.params.exceptionDetails?.text)
  })
  const page = {
    errors,
    async view({ w = width, h = height, sc = scale, isDark = dark } = {}) {
      await s('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: sc, mobile: false })
      await s('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: isDark ? 'dark' : 'light' }, { name: 'prefers-reduced-motion', value: reducedMotion ? 'reduce' : 'no-preference' }] })
    },
    async goto(url, { wait = 600 } = {}) {
      const loaded = new Promise(r => browser.on(m => m.sessionId === sessionId && m.method === 'Page.loadEventFired' && r()))
      await s('Page.navigate', { url })
      await Promise.race([loaded, new Promise(r => setTimeout(r, 15000))])
      await new Promise(r => setTimeout(r, wait))
    },
    async eval(fn, ...args) {
      const r = await s('Runtime.evaluate', { expression: `(${fn})(...${JSON.stringify(args)})`, awaitPromise: true, returnByValue: true })
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text)
      return r.result.value
    },
    /** A real key press (CDP input): key as KeyboardEvent.key, mods any of alt, ctrl, meta, shift. */
    async key(key, mods = []) {
      const modifiers = (mods.includes('alt') ? 1 : 0) | (mods.includes('ctrl') ? 2 : 0) | (mods.includes('meta') ? 4 : 0) | (mods.includes('shift') ? 8 : 0)
      const text = key.length === 1 && !mods.some(m => m === 'meta' || m === 'ctrl') ? key : undefined
      const code = key.length === 1 && /[a-z]/i.test(key) ? `Key${key.toUpperCase()}` : key
      await s('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', key, code, modifiers, ...(text ? { text } : {}) })
      await s('Input.dispatchKeyEvent', { type: 'keyUp', key, code, modifiers })
    },
    /** Types text into the focused element. */
    async type(text) { await s('Input.insertText', { text }) },
    /** Sets local files on a file <input> element matching `selector` (triggers real browser upload). */
    async setFiles(selector, files) {
      const { root } = await s('DOM.getDocument', { depth: -1 })
      const { nodeId } = await s('DOM.querySelector', { nodeId: root.nodeId, selector })
      if (!nodeId) throw new Error(`No file input matching ${selector}`)
      await s('DOM.setFileInputFiles', { nodeId, files })
    },
    async addScript(source) { await s('Runtime.evaluate', { expression: source }) },
    async screenshot(file, { full = false } = {}) {
      let clip
      if (full) {
        const { cssContentSize } = await s('Page.getLayoutMetrics')
        clip = { x: 0, y: 0, width: cssContentSize.width, height: cssContentSize.height, scale: 1 }
      }
      const { data } = await s('Page.captureScreenshot', { format: 'png', captureBeyondViewport: full, ...(clip ? { clip } : {}) })
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, Buffer.from(data, 'base64'))
    },
    close: () => browser.send('Target.closeTarget', { targetId }),
  }
  await page.view()
  return page
}
