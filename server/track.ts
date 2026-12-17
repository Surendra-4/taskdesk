// One track for everything: SERVER = DESKTOP = MOBILE (docs/RELEASING.md, "One track").
//
// The server's channel (stable, beta, edge) is the track. The desktop app follows it (web/App.tsx switches both
// together); a phone can not be switched from here, it is on a channel by the store it installed from (App Store or
// Play production = stable, public TestFlight or Play open testing = beta, internal TestFlight "Team" or Play
// internal testing = edge). So the phone sends its platform and build, and this file tells whether that build can be
// on the server's track, and what to do when it can not.
//
// Which channel a phone build belongs to is read from the releases: the notes of every promotion end with
// "iPhone build: <n>. Android: <versionName> (<versionCode>)." (scripts/release-lib.mjs buildsLine, a form older servers read too). The newest stable release
// and the newest beta (or release) give the build numbers; a build above both is on edge.
import { STAR_REPO } from './githubstar.ts';
import type { Channel } from './serverupdate.ts';
import { newestBeta, newestRelease, repoOf } from './serverversion.ts';
import { APP_STORE as APP_STORE_PAGE, PLAY_OPT_IN, PLAY_STORE, TESTFLIGHT_PUBLIC } from '../web/phoneapp.ts';

export type Platform = 'ios' | 'android';
/** Where a phone app came from, when it knows: the store or a test track. */
export type Source = 'store' | 'testflight' | 'unknown';
export type PhoneBuilds = { ios?: number; android?: number };
/** The newest phone builds a channel holds; edge has no entry (everything above beta is edge). */
export type ChannelBuilds = { stable?: PhoneBuilds; beta?: PhoneBuilds };

export type TrackAction =
  | { kind: 'switch'; channel: Channel; label: string }
  | { kind: 'link'; label: string; url: string };
export type TrackReport = {
  /** The server's channel: the track. */
  server: Channel;
  /** ok: the phone is on the track; mismatch: it is not; unknown: it can not be told (no build data, offline). */
  state: 'ok' | 'mismatch' | 'unknown';
  /** The channels the phone's build can be on (empty when unknown). */
  phone: Channel[];
  /** One line for the person, only on a mismatch. */
  warning?: string;
  actions: TrackAction[];
};

export { PLAY_OPT_IN, PLAY_STORE, TESTFLIGHT_PUBLIC };
/** The iPhone app's App Store page (`TASKDESK_APP_STORE_URL` overrides it, for a fork with an app of its own). */
export const APP_STORE = process.env.TASKDESK_APP_STORE_URL || APP_STORE_PAGE;
/** Edge on a phone is an internal test: the team invites by mail when `TASKDESK_INVITE_MAIL` names an address, else the people ask in the Discussions (SUPPORT.md). */
export const INVITE_MAIL = process.env.TASKDESK_INVITE_MAIL || '';
export const INVITE_DISCUSSIONS = 'https://github.com/taskdeskdev/taskdesk/discussions';

const NAMES: Record<Channel, string> = { stable: 'Stable', beta: 'Beta', edge: 'Edge' };

/**
 * The phone builds a release's notes name ("iPhone build: 2120. Android: 0.3.3 (195)."; older releases
 * "Android: 1.0.182 (182)."; "(build 195)" is read too), as far as they are there.
 */
export function buildsOfNotes(notes: string | null | undefined): PhoneBuilds {
  const out: PhoneBuilds = {};
  const text = notes ?? '';
  const ios = /iPhone build:\s*(\d+)/i.exec(text);
  if (ios) out.ios = Number(ios[1]);
  const android = /Android:\s*[\d.?]+\s*\((?:build\s+)?(\d+)\)/i.exec(text);
  if (android) out.android = Number(android[1]);
  return out;
}

/** The builds of the newest release (stable) and of the newest beta-or-release (beta), out of GitHub's release list. */
export function channelBuilds(releases: { tag_name?: string; body?: string | null }[]): ChannelBuilds {
  const tags = releases.map((r) => r.tag_name ?? '');
  const notes = (tag: string | null) => releases.find((r) => r.tag_name === tag)?.body;
  const stableNotes = notes(newestRelease(tags));
  const stable = buildsOfNotes(stableNotes);
  if (!/^Platforms: server,desktop(?:,|$)/m.test(stableNotes ?? '')) {
    return { stable, beta: buildsOfNotes(notes(newestBeta(tags))) };
  }
  // The public phone beta may still be live when a desktop stable sorts above its tag.
  const betaTag = newestBeta(tags.filter((tag) => /-beta\.\d+$/.test(tag)));
  const beta = buildsOfNotes(notes(betaTag));
  for (const phone of ['ios', 'android'] as const) {
    const build = stable[phone];
    if (build !== undefined && (beta[phone] ?? 0) < build) beta[phone] = build;
  }
  return { stable, beta };
}

/**
 * The channels a phone build can be on. Stable holds builds up to the stable release's; beta the ones above it up to
 * the beta's (and the stable build itself when the beta has nothing newer); edge everything from the beta's build up.
 * An iPhone that came from the App Store is stable, one from TestFlight is not. Empty: not to tell.
 */
export function phoneChannels(platform: Platform, build: number, builds: ChannelBuilds, source: Source = 'unknown'): Channel[] {
  const s = builds.stable?.[platform];
  const b = builds.beta?.[platform] ?? s;
  if (!Number.isFinite(build) || build <= 0 || s === undefined || b === undefined) return [];
  const out: Channel[] = [];
  if (build <= s) out.push('stable');
  if ((build > s && build <= b) || (build === s && b === s)) out.push('beta');
  if (build >= b) out.push('edge');
  const filtered = source === 'store' ? out.filter((c) => c === 'stable') : source === 'testflight' ? out.filter((c) => c !== 'stable') : out;
  return filtered;
}

/** The links and the mail for a phone that has to move to a channel: store, opt-in page or the invitation mail. */
export function joinActions(platform: Platform, channel: Channel): TrackAction[] {
  if (channel === 'stable') return [{ kind: 'link', label: platform === 'ios' ? 'Get Taskdesk from the App Store' : 'Get Taskdesk from Google Play', url: platform === 'ios' ? APP_STORE : PLAY_STORE }];
  if (channel === 'beta') return [{ kind: 'link', label: platform === 'ios' ? 'Join the beta on TestFlight' : 'Join the beta on Google Play', url: platform === 'ios' ? TESTFLIGHT_PUBLIC : PLAY_OPT_IN }];
  if (!INVITE_MAIL) return [{ kind: 'link', label: 'Ask us for the internal test (edge)', url: INVITE_DISCUSSIONS }];
  const subject = encodeURIComponent(`Taskdesk edge: invite me to the internal test (${platform === 'ios' ? 'iPhone' : 'Android'})`);
  return [{ kind: 'link', label: 'Ask us for the internal test (edge)', url: `mailto:${INVITE_MAIL}?subject=${subject}` }];
}

/** The verdict for one phone against the server's channel. */
export function trackReport(server: Channel, platform: Platform, build: number, builds: ChannelBuilds, source: Source = 'unknown'): TrackReport {
  const phone = phoneChannels(platform, build, builds, source);
  if (!phone.length) return { server, state: 'unknown', phone, actions: [] };
  if (phone.includes(server)) return { server, state: 'ok', phone, actions: [] };
  // Not on the track. Most likely channel of the phone: the first it can be on.
  const there = phone[0];
  const actions: TrackAction[] = [
    { kind: 'switch', channel: there, label: `Switch the server and the desktop app to ${NAMES[there]}` },
    ...joinActions(platform, server),
  ];
  return {
    server,
    state: 'mismatch',
    phone,
    warning: `This app is on ${NAMES[there]}, the server and the desktop app on ${NAMES[server]}. Keep all three on one track.`,
    actions,
  };
}

const EVERY = 30 * 60_000;
let cache: { at: number; builds: ChannelBuilds } | null = null;
let inFlight: Promise<void> | null = null;

/** Reads the builds of the channels from GitHub's releases. */
export async function fetchChannelBuilds(repo: string, fetcher: typeof fetch = fetch): Promise<ChannelBuilds> {
  const res = await fetcher(`https://api.github.com/repos/${repo}/releases?per_page=30`, {
    headers: { accept: 'application/vnd.github+json', 'user-agent': 'Taskdesk' },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`GitHub ${res.status}`);
  return channelBuilds((await res.json()) as { tag_name?: string; body?: string | null }[]);
}

/**
 * The builds of the channels from the last check. Never waits for GitHub: a due check runs in the background and the next
 * call has it (the first answer is "unknown").
 */
export function knownBuilds(remote: string | null, now = Date.now(), fetcher: typeof fetch = fetch): ChannelBuilds {
  if (process.env.TASKDESK_VERSION_CHECK === 'off') return {};
  if ((!cache || now - cache.at > EVERY) && !inFlight) {
    const repo = repoOf(remote) ?? STAR_REPO;
    inFlight = fetchChannelBuilds(repo, fetcher)
      .then((builds) => {
        cache = { at: now, builds };
      })
      .catch(() => {
        cache = { at: now, builds: cache?.builds ?? {} };
      })
      .finally(() => {
        inFlight = null;
      });
  }
  return cache?.builds ?? {};
}

/** Waits for a running check (tests). */
export async function trackSettled(): Promise<void> {
  await inFlight;
}
