// Hard sites: sites that ban an account signed in from a server, or that simply do not work from one (hard bot checks).
// It is one problem with one answer: a residential IP (a residential or ISP proxy as the server browser's "careful" exit,
// homeip.ts) plus careful pacing (careful.ts). The list is ours (hardsites.json), so every server gets the same advice;
// it grows through reports from people who hit a block (sitereport.ts) and a maintainer's approval (docs/hard-sites.md).
//
// Before a server has any residential IP: login_fill (loginflow.ts) does not fill these sites in the server browser until the
// person saw a warning card in the task and chose "Sign in anyway" (their own click, never an agent's: answerProposal
// in routes/tasks.ts), and an agent's first visit to one puts up a hint card once per task (no wait). Both offer
// "Set up a residential IP". Once a residential IP exists (set up in the app or by the server's own settings, e.g. Taskdesk Cloud),
// Taskdesk never warns again: the sites the admin keeps on the residential IP go through it, and a site they took off it is
// their choice (e.g. a server whose own IP is fine there). The person's own Chrome (browser_mac) is never asked.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { browserExits } from './browsernet.ts';
import { addEvent, getEvents } from './store.ts';

export type HardSite = {
  /** Registrable domain (siteOf), subdomains included. */
  site: string;
  /** Who runs it, for the card's text. */
  who: string;
  /** locks: bans or locks accounts signed in from a server; blocks: checks or refuses a server's address. */
  why: 'locks' | 'blocks';
  /** What kind of site, for the settings list: social, shopping, money, work, travel, local, tools. */
  area: string;
};

type HardList = { version: number; sites: HardSite[]; helpers: string[] };

// The list itself is data (hardsites.json), so a site is a one-line change in a PR: in-app reports and the GitHub
// issue template lead to such PRs, and a maintainer approves each (docs/hard-sites.md).
const LIST: HardList = JSON.parse(fs.readFileSync(fileURLToPath(new URL('./hardsites.json', import.meta.url)), 'utf8'));

/** Bump (in hardsites.json) when the list grows: servers with a residential IP then get the new sites on it once (homeip.ts, `seeded`). */
export const HARD_LIST_VERSION = LIST.version;

export const HARD_SITES: HardSite[] = LIST.sites;

/** Not warned about, but they go with the list onto the residential IP: Cloudflare's check must come from the site's IP. */
export const HARD_HELPERS: string[] = LIST.helpers;

/** Every site the residential IP setup puts on the residential IP by default. */
export const recommendedSites = (): string[] => [...HARD_SITES.map((s) => s.site), ...HARD_HELPERS];

export const hardSiteOf = (site: string): HardSite | null => HARD_SITES.find((s) => s.site === site.toLowerCase()) ?? null;

/** Who runs a site on the list (null: not on it). */
export const riskyOf = (site: string): string | null => hardSiteOf(site)?.who ?? null;

/** A residential IP exists: the careful exit, set up in the app or by the server's own settings. Then nothing warns. */
export const homeIpSet = (env: NodeJS.ProcessEnv = process.env): boolean => !!browserExits(env).careful;

/** The sign-in must wait for the warning card: a site on the list and no residential IP on this server. */
export const warnBeforeSignIn = (site: string, env: NodeJS.ProcessEnv = process.env): boolean => !!hardSiteOf(site) && !homeIpSet(env);

type Card = { kind: string; proposal?: { kind: string; site?: string; ok?: boolean }; answered?: boolean; closed?: string };
const isRisky = (e: Card, site: string) => e.kind === 'ask' && e.proposal?.kind === 'risky-login' && e.proposal.site === site;
const isOpen = (e: Card) => !e.answered && !e.closed;

/** The person chose "Sign in anyway" for this site in this task. */
export function riskyAllowed(taskId: string, site: string): boolean {
  return getEvents(taskId).some((e) => isRisky(e as Card, site) && (e as Card).proposal?.ok === true);
}

/** The card's question and why, by what the site does. */
function cardText(s: HardSite, host: string) {
  const fix = 'A residential IP (an address from a residential internet provider instead of a datacenter, set up once by an admin) avoids most of this. Safest: sign in on your own computer.';
  return s.why === 'locks'
    ? {
        question: `Sign in to ${host} from the server browser anyway? ${s.who} may lock the account.`,
        context: `${s.who} often treats a sign-in from a server (a datacenter address, a browser it has never seen) as a hijack and locks the account; unlocking it then needs a device ${s.who} already knows. ${fix}`,
      }
    : {
        question: `Sign in to ${host} from the server browser anyway? ${s.who} often blocks servers.`,
        context: `${s.who} often blocks a server's address or keeps checking it, and may flag the account that signs in from it. ${fix}`,
      };
}

/** Puts the warning card up (once while it is open) and returns what the agent reads. */
export function proposeRiskyLogin(taskId: string, site: string, host: string, name: string): string {
  const s = hardSiteOf(site) ?? { site, who: site, why: 'locks' as const, area: '' };
  const open = getEvents(taskId).some((e) => isRisky(e as Card, site) && isOpen(e as Card));
  if (!open) {
    addEvent(taskId, {
      kind: 'ask',
      ...cardText(s, host),
      options: [
        { label: 'Sign in anyway', reply: 'risky-yes' },
        { label: 'Set up a residential IP', reply: 'risky-setup' },
        { label: 'Not from the server', reply: 'risky-no' },
      ],
      links: [],
      commands: [],
      proposal: { kind: 'risky-login', site, host },
    });
  }
  const what = s.why === 'locks' ? `${s.who} often locks an account that signs in from a server browser` : `${s.who} often blocks sign-ins from a server`;
  return `Not filled: ${what}. Taskdesk put a warning card up for ${name}${open ? ' (it is still open)' : ''}; only ${name} can choose to sign in anyway or set up a residential IP. Do not sign in to ${host} another way. End your turn with one short line; Taskdesk tells you the choice.`;
}

const isHint = (e: Card) => e.kind === 'ask' && (e.proposal?.kind === 'hard-site' || e.proposal?.kind === 'risky-login');

/**
 * An agent opened a site on the list in the server browser and the server has no residential IP: one hint card per task (no
 * wait, the agent goes on). Returns true when it put one up.
 */
export function hardSiteHint(taskId: string, site: string, host: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const s = hardSiteOf(site);
  if (!s || homeIpSet(env)) return false;
  if (getEvents(taskId).some((e) => isHint(e as Card))) return false;
  addEvent(taskId, {
    kind: 'ask',
    question: `${host} often ${s.why === 'locks' ? 'locks accounts that sign in from a server' : 'blocks servers'}. Set up a residential IP?`,
    context: `The agent opened ${host} in the server browser. ${s.who} and similar sites ${s.why === 'locks' ? 'lock accounts' : 'block or keep checking'} when they see a datacenter address. A residential IP (an address from a residential internet provider instead of a datacenter, set up once by an admin) avoids most of this, and agents then act at a person's pace there. The agent goes on meanwhile.`,
    options: [
      { label: 'Set up a residential IP', reply: 'hard-setup' },
      { label: 'Not now', reply: 'hard-no' },
    ],
    links: [],
    commands: [],
    proposal: { kind: 'hard-site', site, host },
  });
  return true;
}
