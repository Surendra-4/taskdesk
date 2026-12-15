// Google's Taskdesk Cloud clients (kit/lib/cloudclients.mjs, docs/cloud-clients.md): the operator's
// /etc/taskdesk/oauth/google.json, never in the repository, shaped
//   { "phone": "<iOS client id>", "desktop": { "id": "<Desktop client id>", "secret": "<its secret>" } }
//   - `phone`: the iOS client of the phone apps (protected connectors, server/vault.ts; Android signs in with the same
//     client's redirect scheme, Google's Android client type has no browser redirect).
//   - `desktop`: the Desktop client of the open Google connector (workspace-mcp, kit/recipes.json `google`).
// A self-hosted server has no such file: each install uses a Google Cloud project of its own
// (kit/docs/connectors.md > Google). The person's own client always wins; TASKDESK_GOOGLE_CLIENT=off turns it off.
import { fileURLToPath } from 'node:url'
import { cloudClient } from './cloudclients.mjs'

/** Google's Taskdesk Cloud clients, or null (not Taskdesk Cloud, or turned off). */
export function googleClient(env = process.env) {
  return cloudClient('google', env)
}

/** The kit's key names of the open Google connector's client (one pair: both come from the same client). */
export const GOOGLE_KEYS = ['GOOGLE_OAUTH_CLIENT_ID', 'GOOGLE_OAUTH_CLIENT_SECRET']

/**
 * A built-in value for a key the person has not stored: the Cloud's Desktop client, only while neither key of the
 * pair is stored (an own client ID never runs with the Cloud's secret, or the other way round). `stored(name)` reads
 * the person's own store.
 */
export function builtinSecret(name, stored, env = process.env) {
  const i = GOOGLE_KEYS.indexOf(name)
  if (i < 0) return null
  if (GOOGLE_KEYS.some((k) => stored(k) != null)) return null
  const c = googleClient(env)?.desktop
  const v = i === 0 ? c?.id : c?.secret
  return typeof v === 'string' && v ? v : null
}

/**
 * The data scopes Taskdesk Cloud's Google app is verified for (or in review for): the open Google connector asks for
 * exactly these (plus openid and the email address) when it signs in with the Cloud's Desktop client. Google checks
 * that the code asks for the same list as the app's Data Access page, so the list is the operator's: `desktop.scopes`
 * in google.json (short names like "calendar" or full URLs). Without it: phase 1, Calendar only (TAS-456).
 * Phase 2 adds "drive" and "gmail.modify" (restricted scopes, after the security assessment).
 */
export const CLOUD_SCOPES_DEFAULT = ['calendar']

const SCOPE_BASE = 'https://www.googleapis.com/auth/'

/** A scope's full URL ("calendar" → https://www.googleapis.com/auth/calendar). */
export const scopeUrl = (s) => (/^(https?:|openid$|email$|profile$)/.test(s) ? s : SCOPE_BASE + s)

/** workspace-mcp's services (`--tools`) the scopes serve. */
export function servicesOf(scopes) {
  const short = scopes.map((s) => s.replace(SCOPE_BASE, ''))
  const out = []
  for (const [svc, re] of [['gmail', /^gmail\./], ['drive', /^drive(\.|$)/], ['calendar', /^calendar(\.|$)/], ['docs', /^documents(\.|$)/], ['sheets', /^spreadsheets(\.|$)/], ['contacts', /^contacts(\.|$)/], ['tasks', /^tasks(\.|$)/]])
    if (short.some((s) => re.test(s))) out.push(svc)
  return out
}

/**
 * The Cloud's scope list for this connector's start, or null: only for the open Google connector (workspace-mcp)
 * running with the Cloud's own Desktop client. A person's own client keeps workspace-mcp's full set.
 */
export function cloudScopes(c, env, processEnv = process.env) {
  if (c?.recipe !== 'google' || c.type !== 'stdio') return null
  const desk = googleClient(processEnv)?.desktop
  if (!desk?.id || env.GOOGLE_OAUTH_CLIENT_ID !== desk.id) return null
  const list = Array.isArray(desk.scopes) && desk.scopes.length ? desk.scopes.filter((s) => typeof s === 'string' && s.trim()) : CLOUD_SCOPES_DEFAULT
  return list.map((s) => scopeUrl(s.trim()))
}

/** The launcher next to this file (google-scopes.py). */
export const SCOPES_LAUNCHER = fileURLToPath(new URL('./google-scopes.py', import.meta.url))

/**
 * uvx's arguments to start workspace-mcp through the launcher, limited to the services the scopes serve:
 *   ["workspace-mcp@2.7.0", "--tool-tier", "complete"] → ["--from", "workspace-mcp@2.7.0", "python", <launcher>,
 *   "--tool-tier", "complete", "--tools", "calendar"]. Null when the arguments name no workspace-mcp package.
 */
export function launcherArgs(args, scopes, launcher = SCOPES_LAUNCHER) {
  const i = args.findIndex((a) => /^workspace-mcp(@|$)/.test(a))
  if (i < 0) return null
  const rest = []
  for (let j = i + 1; j < args.length; j++) {
    if (args[j] === '--tools') {
      while (j + 1 < args.length && !args[j + 1].startsWith('-')) j++
      continue
    }
    rest.push(args[j])
  }
  return [...args.slice(0, i), '--from', args[i], 'python', launcher, ...rest, '--tools', ...servicesOf(scopes)]
}
