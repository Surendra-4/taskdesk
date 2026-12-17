// The subscription plan of this person's own sign-ins, for Taskdesk's Usage page (server/fees.ts): only what the
// provider itself says, never a guess. `taskdesk plans --json` prints { google: { id, name } | null }.
//
// Google (Antigravity): the agy CLI keeps its Google sign-in in ~/.gemini/antigravity-cli/antigravity-oauth-token.
// Google's Code Assist endpoint (loadCodeAssist, the call agy itself makes at start) answers with `paidTier`, e.g.
// { id: "g1-pro-tier", name: "Google AI Pro" } or { id: "free-tier", name: "Antigravity Starter Quota" }; it needs a
// user agent like agy's. The access token lasts an hour and agy renews it whenever it runs, so a stale one is renewed
// by `agy -p /usage` first (a built-in command, no model call). Nothing is logged; the token never leaves this process.
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'

const TOKEN_FILE = (home) => path.join(home, '.gemini', 'antigravity-cli', 'antigravity-oauth-token')
const LOAD_URL = 'https://cloudcode-pa.googleapis.com/v1internal:loadCodeAssist'

/** The access token in agy's token file and whether it is still good for a minute; null without a sign-in. */
export function readAgyToken(home, now = Date.now()) {
  let d
  try {
    d = JSON.parse(fs.readFileSync(TOKEN_FILE(home), 'utf8'))
  } catch {
    return null
  }
  const t = d?.token
  const token = typeof t === 'string' ? t : t?.access_token
  if (typeof token !== 'string' || !token) return null
  const expiry = Date.parse(t?.expiry ?? '')
  return { token, fresh: !Number.isFinite(expiry) || expiry - now > 60_000 }
}

/** loadCodeAssist's answer → the paid tier, or null when it names none. Pure, tested. */
export function tierOf(j) {
  const p = j?.paidTier ?? null
  if (p && typeof p.id === 'string' && p.id) return { id: p.id, name: typeof p.name === 'string' && p.name ? p.name : p.id }
  return null
}

/** This person's Google plan from their Antigravity sign-in; null without one or when Google does not say. */
export async function googlePlan({ home = process.env.HOME, fetcher = fetch, renew = renewAgy } = {}) {
  let t = readAgyToken(home)
  if (!t) return null
  if (!t.fresh) {
    await renew()
    t = readAgyToken(home)
    if (!t?.fresh) return null
  }
  try {
    const r = await fetcher(LOAD_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${t.token}`, 'content-type': 'application/json', 'user-agent': 'antigravity/1.0 linux/amd64' },
      body: JSON.stringify({ metadata: { ideType: 'ANTIGRAVITY', platform: 'PLATFORM_UNSPECIFIED', pluginType: 'GEMINI' } }),
      signal: AbortSignal.timeout(10_000),
    })
    return r.ok ? tierOf(await r.json()) : null
  } catch {
    return null
  }
}

/** Lets agy renew its token: its built-in /usage command signs in again with the saved refresh token. */
function renewAgy() {
  const bin = ['/usr/local/bin/agy', path.join(process.env.HOME ?? '', '.local/bin/agy')].find((p) => fs.existsSync(p))
  if (!bin) return
  return new Promise((resolve) => {
    const child = spawn(bin, ['-p', '/usage'], { stdio: 'ignore', timeout: 30_000, cwd: process.env.HOME, killSignal: 'SIGKILL' })
    child.once('error', () => resolve())
    child.once('close', () => resolve())
  })
}

export async function plansCommand() {
  console.log(JSON.stringify({ google: await googlePlan() }))
}
