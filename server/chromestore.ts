// Which Taskdesk for Chrome version people can get from the Chrome Web Store right now, and which bridge features need
// a newer one. The rule (.claude/rules/chrome-extension-compat.md): Taskdesk only hands the store extension what the
// version live in the store understands. A feature that needs a newer extension stays off for the store extension until
// the store has made that version live; an extension that is already connected and newer (a developer install, or a
// store update that came early) gets it at once.
//
// Two store items (the store has no beta track): "Taskdesk" (stable) and the unlisted "Taskdesk Beta", which gets every
// version first (docs/RELEASING.md, "The Chrome extension"). A beta or edge server points people to the beta item once
// that item has a version live; a stable server, and every server before then, to the stable one. The beta item always
// has at least the stable item's version, so its live version counts as the higher of the two.
//
// The live version comes from the Chrome Web Store's public update check (the same request Chrome makes to update an
// extension; no account, only the extension id), checked at most every 6 hours per item. TASKDESK_CHROME_STORE_VERSION
// sets it instead and turns the check off (offline servers, forks, tests).

/** The extension version each gated bridge feature needs. Everything older is live in the store and needs no gate. */
export const EXT_NEEDS = {
  /** The desktop app's loopback relay on the Taskdesk network (ws://127.0.0.1:<port>/chromebridge/v2, HMAC challenge). */
  relayV2: '0.5.0',
} as const;
export type ExtFeature = keyof typeof EXT_NEEDS;

/**
 * The store version known to be live on the stable item (four numbers, from Taskdesk's version: X.Y.Z-beta.N -> X.Y.Z.N,
 * X.Y.Z -> X.Y.Z.999; the newest chrome-stable-v<version> tag). Used until the check answered.
 */
export const STORE_BASELINE = '0.5.0.4';

/**
 * The two store items. TASKDESK_CHROME_EXTENSION_ID (chromebridge.ts) replaces the stable one on a fork. A server points
 * people to the beta item only once the store answers a version for it (`betaLive`); '' would mean no beta item (the
 * release train then skips it and every server points to the stable item).
 */
export const CHROME_STORE_ID: string = 'ljjadddbmdjmcoiiekinpfhlcpadgmeh';
export const CHROME_BETA_ID: string = 'dfeojnioajkkdadpppibnlepejjamhia';
/**
 * The first store item (versions 1.x, before the extension carried Taskdesk's version). It is gone from the store; a
 * Chrome that still runs it works on, but the app asks the person to install the new one (`legacyExtension`).
 */
export const LEGACY_STORE_ID: string = 'jpkmdhkhpgpjgnnbnnfinhlchanjhpho';
export type StoreChannel = 'stable' | 'beta';

const CHECK_MS = 6 * 60 * 60_000;
const FAIL_RETRY_MS = 10 * 60_000;
const TIMEOUT_MS = 4000;

type Check = { live: string | null; checkedAt: number; pending: Promise<void> | null };
const checks = new Map<string, Check>();
const checkOf = (id: string): Check => {
  let c = checks.get(id);
  if (!c) checks.set(id, (c = { live: null, checkedAt: 0, pending: null }));
  return c;
};

/** -1, 0 or 1 for dotted versions ("1.2.0" vs "1.10"); anything not a number counts as 0. */
export function cmpVersion(a: string, b: string): number {
  const pa = String(a).split('.').map((x) => Number.parseInt(x, 10) || 0);
  const pb = String(b).split('.').map((x) => Number.parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d < 0 ? -1 : 1;
  }
  return 0;
}

/** The version in the store's update-check answer (gupdate XML), or null. */
export function parseUpdateCheck(xml: string): string | null {
  const m = /<updatecheck\b[^>]*\bversion="(\d+(?:\.\d+){0,3})"/.exec(xml);
  return m ? m[1] : null;
}

function override(): string | null {
  const v = (process.env.TASKDESK_CHROME_STORE_VERSION ?? '').trim();
  return /^\d+(\.\d+){0,3}$/.test(v) ? v : null;
}

/** The beta item has a version live (a beta server can point people to it). */
export function betaLive(): boolean {
  return !!CHROME_BETA_ID && !!checks.get(CHROME_BETA_ID)?.live;
}

/**
 * The version live in the store as far as Taskdesk knows (never older than STORE_BASELINE). For the beta item: the
 * higher of its own and the stable item's, as the beta item never lags behind.
 */
export function storeVersion(storeId = CHROME_STORE_ID): string {
  const o = override();
  if (o) return cmpVersion(o, STORE_BASELINE) > 0 ? o : STORE_BASELINE;
  let v = STORE_BASELINE;
  const ids = CHROME_BETA_ID && storeId === CHROME_BETA_ID ? [CHROME_BETA_ID, ...[...checks.keys()].filter((k) => k !== CHROME_BETA_ID)] : [storeId];
  for (const id of ids) {
    const live = checks.get(id)?.live;
    if (live && cmpVersion(live, v) > 0) v = live;
  }
  return v;
}

/** Asks the store again when the last answer is older than 6 hours (10 minutes after a failure). Never throws. */
export async function refreshStoreVersion(storeId: string, now = Date.now(), fetchImpl: typeof fetch = fetch): Promise<string> {
  if (override() || !/^[a-p]{32}$/.test(storeId)) return storeVersion(storeId);
  const c = checkOf(storeId);
  if (now - c.checkedAt < (c.live ? CHECK_MS : FAIL_RETRY_MS) && c.checkedAt) return storeVersion(storeId);
  if (!c.pending) {
    c.pending = (async () => {
      try {
        const url = `https://clients2.google.com/service/update2/crx?response=updatecheck&acceptformat=crx3&prodversion=140.0&x=${encodeURIComponent(`id=${storeId}&uc`)}`;
        const res = await fetchImpl(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
        const v = res.ok ? parseUpdateCheck(await res.text()) : null;
        if (v) c.live = v;
      } catch {
        // Offline or blocked: keep the last answer (or the baseline).
      } finally {
        c.checkedAt = now;
        c.pending = null;
      }
    })();
  }
  await c.pending;
  return storeVersion(storeId);
}

/**
 * Whether the store answered (or failed) for `storeId` at least once since the server started, so `storeChannel` will
 * not change on its own for a while. True with the override, or for an id that is never checked.
 */
export function storeChecked(storeId: string): boolean {
  if (override() || !/^[a-p]{32}$/.test(storeId)) return true;
  return (checks.get(storeId)?.checkedAt ?? 0) > 0;
}

/**
 * The store item this server points people to: the beta item on a beta or edge server once it has a version live,
 * else the stable one. `serverChannel` is the server's update channel (serverupdate.ts; undefined counts as edge, like
 * the update settings do).
 */
export function storeChannel(serverChannel: string | undefined): StoreChannel {
  return (serverChannel ?? 'edge') !== 'stable' && betaLive() ? 'beta' : 'stable';
}

/**
 * Whether Taskdesk may use `feature` with the person's extension: the store has a version live that has it, or the
 * connected extension (`installed`, from its hello) is new enough itself. `storeId`: the item the server points to.
 */
export function extFeatureOn(feature: ExtFeature, installed = '', storeId = CHROME_STORE_ID): boolean {
  const need = EXT_NEEDS[feature];
  return cmpVersion(storeVersion(storeId), need) >= 0 || (!!installed && cmpVersion(installed, need) >= 0);
}

/** What the person reads when the store extension cannot do `feature` yet. */
export function notInStoreText(feature: ExtFeature, storeId = CHROME_STORE_ID): string {
  const need = EXT_NEEDS[feature];
  const what = feature === 'relayV2' ? 'Connecting Chrome over the Taskdesk network' : 'This';
  return `${what} needs Taskdesk for Chrome ${need}. The Chrome Web Store still has ${storeVersion(storeId)}; ${need} comes as an update once the store has approved it. Until then, use Developer install on your computer (⋯ in the Your Chrome row).`;
}

/** Forgets the store's answer (tests only). */
export function _resetStoreVersion() {
  checks.clear();
}
