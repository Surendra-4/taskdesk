// The best open coding models on OpenRouter, kept current by Taskdesk itself (modelroute.ts uses them).
//
// Two tiers: `best` (hard work; the default when a task runs on OpenRouter) and `cheap` (simple work). A weekly refresh
// reads OpenRouter's models API (tool support, open weights, price), its public programming ranking and the list of
// zero-data-retention endpoints, moves each family to its newest open release, takes only models with a ZDR endpoint,
// tests each one with one short live request through the same Anthropic-compatible endpoint the agents use (the
// an OpenRouter org may allow only ZDR endpoints for open models, so a model without one fails there), and
// then updates OpenRouter's favourite models and the router's order. State in <data>/open-models.json.
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './store.ts';
import { getProvider, listProviders, readKey, readKeyFor, updateProvider, type Provider } from './providers.ts';
import { isMultiplayer, listPeople } from './people.ts';

export type OpenTiers = { best: string[]; cheap: string[] };
export type OpenState = OpenTiers & { at: number; dropped?: { id: string; why: string }[]; /** Models that answered the live test; absent when no key was there to test. */ tested?: string[] };

/** The order: the start until the first refresh, and the families the refresh follows. */
export const SEED: OpenTiers = {
  best: ['moonshotai/kimi-k3.1-pro', 'z-ai/glm-5.4', 'deepseek/deepseek-v4-pro'],
  cheap: ['qwen/qwen3-coder-next', 'deepseek/deepseek-v4.1-flash'],
};

const FILE = path.join(DATA_DIR, 'open-models.json');
const WEEK = 7 * 24 * 3600_000;

export function openState(): OpenState {
  try {
    const s = JSON.parse(fs.readFileSync(FILE, 'utf8')) as OpenState;
    if (Array.isArray(s.best) && s.best.length && Array.isArray(s.cheap)) return s;
  } catch {
    // never refreshed
  }
  return { ...SEED, at: 0 };
}

/** The open model for a tier: `best` for hard work (and by default), `cheap` for simple work. */
export function openModel(tier: 'best' | 'cheap' = 'best'): string {
  const s = openState();
  return (tier === 'cheap' ? s.cheap[0] : undefined) ?? s.best[0] ?? SEED.best[0];
}

// ---- The refresh (pure parts, tested in openmodels.test.ts) ----

export type OrModel = { id: string; created?: number; hugging_face_id?: string | null; pricing?: { prompt?: string; completion?: string }; supported_parameters?: string[]; expiration_date?: string | null };
export type ZdrEndpoint = { model_id: string; supported_parameters?: string[]; status?: number };

/** A parameter count ("20b", "1.5b", "a3b", "e4b", "8x7b"): the model's size, not its version. */
const SIZE = /^(\d+x)?[ae]?\d+(\.\d+)?b$/i;
/** The parts of an id between - _ / and :, each with its size kept apart from the version numbers. */
const parts = (id: string) => id.split(/([-_/:])/);
/** "z-ai/glm-5.4" → "z-ai/glm-#": the family of a model (its version numbers as #, its size as it is). */
export const familyOf = (id: string) =>
  parts(baseOf(id))
    .map((p) => (SIZE.test(p) ? p.toLowerCase() : p.replace(/\d+(\.\d+)*/g, '#')))
    .join('');
/** A dated snapshot ("…-1017", "…-20261017"): a pin, used only when the plain id has no ZDR endpoint. */
const snapshotOf = (id: string) => /-\d{4}(\d{4})?$/.test(id);
const baseOf = (id: string) => id.replace(/-\d{4}(\d{4})?$/, '');
const versionOf = (id: string) =>
  parts(baseOf(id))
    .filter((p) => !SIZE.test(p))
    .flatMap((p) => p.match(/\d+(\.\d+)*/g) ?? [])
    .map((v) => v.split('.').map(Number));
function newerVersion(a: string, b: string): number {
  const va = versionOf(a).flat();
  const vb = versionOf(b).flat();
  for (let i = 0; i < Math.max(va.length, vb.length); i++) if ((va[i] ?? 0) !== (vb[i] ?? 0)) return (va[i] ?? 0) - (vb[i] ?? 0);
  return 0;
}

/** Open weights with tools, not expiring. */
const usable = (m: OrModel) => !!m.hugging_face_id && (m.supported_parameters ?? []).includes('tools') && !m.expiration_date;

/**
 * The next tiers: each listed model moves to the newest open release of its family that has a ZDR endpoint with tools
 * (a dated snapshot only when the plain id has none); models with no such endpoint drop out. New open families from the
 * top of the public programming ranking join at the end of a tier (by price). Duplicates are removed.
 */
export function nextTiers(cur: OpenTiers, models: OrModel[], zdr: ZdrEndpoint[], ranking: string[]): OpenTiers & { dropped: { id: string; why: string }[] } {
  const zdrIds = new Set(zdr.filter((e) => (e.supported_parameters ?? ['tools']).includes('tools') && (e.status ?? 0) >= 0).map((e) => e.model_id));
  const byId = new Map(models.map((m) => [m.id, m]));
  const dropped: { id: string; why: string }[] = [];
  const pickFor = (id: string): string | null => {
    const fam = familyOf(id);
    const kin = models.filter((m) => usable(m) && familyOf(m.id) === fam && newerVersion(m.id, id) >= 0);
    const plain = kin.filter((m) => !snapshotOf(m.id) && zdrIds.has(m.id)).sort((a, b) => newerVersion(b.id, a.id) || (b.created ?? 0) - (a.created ?? 0));
    if (plain[0]) return plain[0].id;
    const snaps = kin.filter((m) => snapshotOf(m.id) && zdrIds.has(m.id)).sort((a, b) => newerVersion(b.id, a.id) || (b.created ?? 0) - (a.created ?? 0));
    return snaps[0]?.id ?? null;
  };
  const tier = (ids: string[]) => {
    const out: string[] = [];
    for (const id of ids) {
      const next = pickFor(id);
      if (!next) dropped.push({ id, why: byId.has(id) ? 'no zero-data-retention endpoint with tools' : 'not on OpenRouter any more' });
      else if (!out.includes(next)) out.push(next);
    }
    return out;
  };
  const best = tier(cur.best);
  const cheap = tier(cur.cheap).filter((id) => !best.includes(id));
  // Newcomers: open families in the top 10 of the programming ranking that no tier has yet.
  const have = new Set([...best, ...cheap].map(familyOf));
  for (const id of ranking.slice(0, 10)) {
    const m = byId.get(id);
    if (!m || !usable(m) || have.has(familyOf(id))) continue;
    const next = pickFor(id);
    if (!next) continue;
    have.add(familyOf(id));
    const price = Number(m.pricing?.prompt ?? 0) * 1e6;
    (price >= 0.2 ? best : cheap).push(next);
  }
  return { best, cheap, dropped };
}

// ---- The live parts ----

async function getJson(url: string): Promise<unknown> {
  const r = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return r.json();
}

/** A key that works for OpenRouter: the service's, else the first person's who has one. Never logged. */
function anyKey(p: Provider): string | null {
  if (!p.key) return null;
  if (!isMultiplayer()) return readKey(p.key);
  for (const person of listPeople()) {
    const k = readKeyFor(p.key, person.id);
    if (k) return k;
  }
  return readKey(p.key);
}

/** One short request with a tool, through the Anthropic-compatible endpoint Claude Code uses. Null = it answers. */
export async function liveTest(baseUrl: string, key: string, model: string): Promise<string | null> {
  try {
    const r = await fetch(`${baseUrl}/v1/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${key}`, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({
        model,
        max_tokens: 64,
        messages: [{ role: 'user', content: 'Reply with the word OK.' }],
        tools: [{ name: 'noop', description: 'Does nothing.', input_schema: { type: 'object', properties: {} } }],
      }),
      signal: AbortSignal.timeout(60_000),
    });
    const body = (await r.json().catch(() => ({}))) as { content?: unknown[]; error?: { message?: string } };
    if (!r.ok) return `HTTP ${r.status}${body.error?.message ? `: ${String(body.error.message).slice(0, 160)}` : ''}`;
    return Array.isArray(body.content) ? null : 'no answer';
  } catch (e) {
    return (e as Error).message.slice(0, 160);
  }
}

let running: Promise<OpenState> | null = null;

/** The weekly refresh (also POST /api/providers/openrouter/refresh). Keeps the old list when OpenRouter cannot be read. */
export function refreshOpenModels(): Promise<OpenState> {
  running ??= (async () => {
    try {
      const [models, zdr, ranking] = await Promise.all([
        getJson('https://openrouter.ai/api/v1/models?supported_parameters=tools') as Promise<{ data?: OrModel[] }>,
        getJson('https://openrouter.ai/api/v1/endpoints/zdr') as Promise<{ data?: ZdrEndpoint[] }>,
        (getJson('https://openrouter.ai/api/v1/models?category=programming') as Promise<{ data?: { id: string }[] }>).catch(() => ({ data: [] })),
      ]);
      const cur = openState();
      const next = nextTiers(cur, models.data ?? [], zdr.data ?? [], (ranking.data ?? []).map((m) => m.id));
      const router = listProviders().find((p) => p.kind === 'openrouter');
      const key = router ? anyKey(router) : null;
      let tested: string[] | undefined;
      if (router && key) {
        tested = [];
        const base = router.baseUrl ?? 'https://openrouter.ai/api';
        for (const t of ['best', 'cheap'] as const) {
          const ok: string[] = [];
          for (const id of next[t]) {
            const err = await liveTest(base, key, id);
            if (err) next.dropped.push({ id, why: `live test failed: ${err}` });
            else (ok.push(id), tested.push(id));
          }
          next[t] = ok;
        }
      }
      // Never an empty best tier: keep the last good one.
      const state: OpenState = { ...(next.best.length ? { best: next.best, cheap: next.cheap } : { best: cur.best, cheap: cur.cheap }), at: Date.now(), dropped: next.dropped, ...(tested ? { tested } : {}) };
      if (!tested) console.warn('[openmodels] no OpenRouter key to test the models with: the list is not tested');
      fs.mkdirSync(DATA_DIR, { recursive: true });
      fs.writeFileSync(`${FILE}.tmp`, JSON.stringify(state, null, 2));
      fs.renameSync(`${FILE}.tmp`, FILE);
      if (router) favourites(router, cur, state);
      console.log(`[openmodels] best ${state.best.join(', ')} · cheap ${state.cheap.join(', ')}${state.dropped?.length ? ` · dropped ${state.dropped.map((d) => d.id).join(', ')}` : ''}`);
      return state;
    } finally {
      running = null;
    }
  })();
  return running;
}

/** OpenRouter's favourites: the router's tiers first, then the person's own picks (not ones an older list put there). */
function favourites(router: Provider, old: OpenTiers, next: OpenTiers) {
  const managed = new Set([...old.best, ...old.cheap, ...SEED.best, ...SEED.cheap, 'openai/gpt-oss-120b']);
  const own = getProvider(router.id).models.filter((m) => !managed.has(m));
  const models = [...new Set([...next.best, ...next.cheap, ...own])];
  updateProvider(router.id, { models });
}

/** Refreshes now when the list is older than a week, then checks every 6 hours. */
export function startOpenModelRefresh() {
  if (process.env.TASKDESK_OPEN_MODELS === 'off') return;
  const check = () => {
    if (!listProviders().some((p) => p.kind === 'openrouter')) return;
    if (Date.now() - openState().at < WEEK) return;
    refreshOpenModels().catch((e) => console.warn(`[openmodels] refresh failed: ${(e as Error).message}`));
  };
  setTimeout(check, 60_000).unref();
  setInterval(check, 6 * 3600_000).unref();
}
