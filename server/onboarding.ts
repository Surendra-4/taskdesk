// The welcome tour's state on the server (web/Onboarding.tsx draws it): one file per person, so the person in the app
// and an outside agent (Claude Code in a terminal, a task's `api` tool) work on the same tour. Each step is open, done
// or skipped, with who did it (person or agent) and when. The effects of a step go through the same functions as the
// app's own buttons (routes/setup.ts `onboardingRoute`: settings, the setup checklist, the model check, the GitHub login).
// The rules here are pure and tested (onboarding.test.ts); docs/AGENTS-SETUP.md "Drive the welcome tour as an agent".
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './store.ts';

export type StepId = 'hello' | 'use' | 'model' | 'github' | 'computer' | 'access' | 'intro';
/** Every step the tour knows, in the setup wizard's order (web/setupflow.ts, docs/setup-flow.md): the person's name and
 *  how they use Taskdesk (one screen in the app: hello + use; the setup session picks its items by that), then the AI
 *  setup. (The app's keyboard practice comes before them and is no step here: an agent cannot do it for the person. An old tour file that still names a `practice` step reads without it, `loadTour`.) */
export const ALL_STEPS: StepId[] = ['hello', 'use', 'model', 'github', 'computer', 'access', 'intro'];
/** Steps the tour had once and no longer has. 'install' ("Install what Taskdesk needs") is gone: Claude Code installs on
 *  the AI account step when the person picks Claude, the GitHub CLI on the GitHub step. An agent that still posts one
 *  gets the tour back unchanged with a note (`retiredNote`), never an error; a tour file or an app's list that names
 *  one reads without it. */
export const RETIRED_STEPS = ['install'] as const;
export const isRetiredStep = (s: unknown): s is (typeof RETIRED_STEPS)[number] => typeof s === 'string' && (RETIRED_STEPS as readonly string[]).includes(s);
export const retiredNote = (s: string) =>
  `The step "${s}" is no longer part of the tour: nothing to do. Claude Code installs on the "model" step when Claude is picked (POST /api/install {only: ["claude"]}), the GitHub CLI on the "github" step (POST /api/install {only: ["gh"]}).`;
/** The first start on a computer (agents run on it): the same order as on a server (SERVER_STEPS): name and use, the
 *  model, GitHub, computer use (Mac), the launch screen. Only the computer's import (the app's screen on a
 *  server) differs. */
export const TOUR_STEPS: StepId[] = ['hello', 'use', 'model', 'github', 'computer', 'access', 'intro'];
/** The first start on a server (after the desktop app joined it): name and use, the model (required), GitHub (skippable), computer
 *  use on the person's Mac, then the short tour of three cards (tasks; cards and Needs you; the phone). */
export const SERVER_STEPS: StepId[] = ['hello', 'use', 'model', 'github', 'computer', 'access', 'intro'];
/** Computer use: only where the Mac app can show its permissions (the desktop app on macOS). */
export const MAC_APP_STEPS: StepId[] = ['computer', 'access'];
export type StepState = 'open' | 'done' | 'skipped';
export type Who = 'person' | 'agent';
export type Mark = { state: 'done' | 'skipped'; by: Who; at: number; value?: unknown; note?: string };
export type Tour = {
  /** The steps the app showing the tour registered (its list rule); none yet: `defaultSteps`. */
  steps?: StepId[];
  marks: Partial<Record<StepId, Mark>>;
  finishedAt?: number;
  finishedBy?: Who;
  then?: 'agent' | 'none';
  /** The setup task a finish with `then: agent` started. */
  task?: string;
};

export const isStepId = (s: unknown): s is StepId => typeof s === 'string' && (ALL_STEPS as string[]).includes(s);

/** The steps when no app registered its list: computer use only on a Mac (that is where Cua Driver runs). */
export const defaultSteps = (mac: boolean, server = false): StepId[] => (server ? SERVER_STEPS : TOUR_STEPS).filter((s) => mac || !MAC_APP_STEPS.includes(s));

/** A list an app sent: known steps only, in the tour's order. On a computer's own service the Mac-app pair only together
 *  and only on a Mac. On a server the question is about the person's computer, whatever it runs: the desktop app on
 *  Windows or Linux asks 'computer' alone (no permissions screen there), on a Mac with 'access'. */
export function cleanSteps(v: unknown, mac: boolean, server = false): StepId[] | null {
  if (!Array.isArray(v)) return null;
  let want = ALL_STEPS.filter((s) => v.includes(s));
  if (server) {
    if (!want.includes('computer')) want = want.filter((s) => s !== 'access');
  } else if (!mac || !MAC_APP_STEPS.every((s) => want.includes(s))) want = want.filter((s) => !MAC_APP_STEPS.includes(s));
  return want.length ? want : null;
}

export const TITLES: Record<StepId, string> = {
  hello: 'Your name',
  use: 'How you use Taskdesk',
  model: 'Connect your AI account (Claude, ChatGPT, Google Gemini, OpenRouter or a local model)',
  github: 'GitHub (optional)',
  computer: 'Computer use on this computer (optional)',
  access: 'Computer use permissions (macOS)',
  intro: 'The launch screen (starts the setup chat)',
};

/** For agents: which calls do a step (besides `POST /api/onboarding`). */
export const HOW: Record<StepId, string> = {
  hello: 'POST /api/onboarding {step: "hello", action: "done", value: "<first name>"} saves the name (as POST /api/settings {name}). Skip keeps the name Taskdesk has.',
  use: 'POST /api/onboarding {step: "use", action: "done", value: {everyday: true, dev: true}}: dev sets Settings › App › Developer tools (POST /api/settings {features: {developer}}). Skip leaves it automatic.',
  model:
    'Connect a model first: Claude (on a computer it needs Claude Code: GET /api/install says whether it is there, POST /api/install {only: ["claude"]} installs it, no admin rights; then `claude auth login` in a terminal, or on a server POST /api/accounts/add), or another provider (GET /api/providers, POST /api/providers {kind, key?, baseUrl?}). GET /api/setup says models.ready. Then {step: "model", action: "done"}; it is refused while no model is ready. Skip marks the setup item "model" as Later.',
  github: 'The sign-in hands its token to the GitHub CLI: on a computer without it, POST /api/install {only: ["gh"]} first (a pinned, checksum-checked release, no admin rights; on a Mac {only: ["clt"]} optionally adds Apple\'s Command Line Tools, git for agents, through Apple\'s own dialog). The person signs in (POST /api/github/login is the person\'s own; an agent puts `taskdesk github login` on a card). {step: "github", action: "done"} is refused until `gh` is signed in. Skip marks the setup item "github" as Later.',
  computer: 'Recommended: "on". value "on" or "off": Settings › Your computer › Computer use (POST /api/settings {features: {computerUse}}) and the setup item "cua" (on: back on the list, off: declined). Off or skip also skips "access". Where "access" follows (a Mac), "on" only answers the question: computer use is turned on (and Cua Driver installed) by "access" done.',
  access: 'The two macOS permissions for Cua Driver: GET /api/mac-permissions, POST /api/mac-permissions/cua opens the guide. Done turns computer use on (the desktop app installs Cua Driver if it is missing). Skip means not now: nothing is installed or asked, computer use stays off and the setup item "cua" is Later; only the person\'s explicit yes turns it on later.',
  intro: 'The launch screen: the setup chat starts from it; an agent marks it done or skips it.',
};

export function stepState(t: Tour, id: StepId): StepState {
  return t.marks[id]?.state ?? 'open';
}

/** The first open step of the list; null when every step is done or skipped. */
export function currentStep(t: Tour, steps: StepId[]): StepId | null {
  return steps.find((s) => stepState(t, s) === 'open') ?? null;
}

export type Action = 'done' | 'skip' | 'reopen';
export const STEP_ACTIONS: Action[] = ['done', 'skip', 'reopen'];

/** A mark on a step. Computer use off (or skipped) skips the permissions too; reopening it opens them again. */
export function mark(t: Tour, id: StepId, action: Action, by: Who, value?: unknown, now = Date.now()): Tour {
  const marks = { ...t.marks };
  if (action === 'reopen') {
    delete marks[id];
    if (id === 'computer' && marks.access?.note === 'computer use off') delete marks.access;
  } else {
    marks[id] = { state: action === 'done' ? 'done' : 'skipped', by, at: now, ...(value !== undefined ? { value } : {}) };
    if (id === 'computer') {
      const on = action === 'done' && computerOn(value) === true;
      if (!on && !marks.access) marks.access = { state: 'skipped', by, at: now, note: 'computer use off' };
      if (on && marks.access?.note === 'computer use off') delete marks.access;
    }
  }
  return { ...t, marks };
}

/**
 * What the computer-use steps do to Settings › Your computer › Computer use and the setup item "cua" (#1373). Where the
 * permissions screen follows (`permissions`: a Mac's own service whose tour has the 'access' step), the yes on
 * 'computer' is only the question answered: Cua Driver is installed (the desktop app installs it once
 * `computerUse` is true, electron/cuadriver.cjs) only after the person acts on the permissions screen. Its Skip means
 * "not now": computer use off (no install, no daemon, no macOS prompt) unless it was already on, and the item Later,
 * so Settings › Your computer › Computer use or the setup chat turns it on later. Without a permissions screen (a server: the desktop app
 * on it has no screen for them) the yes turns it on at once, as before. `current`: computerUse as saved now.
 */
export function computerEffect(step: 'computer' | 'access', action: 'done' | 'skip', o: { value?: unknown; permissions: boolean; current?: boolean }): { computerUse?: boolean; item?: 'unskip' | 'decline' | 'skip' } | null {
  if (step === 'computer') {
    const on = action === 'done' ? computerOn(o.value) : false;
    if (on === null) return null;
    if (!on) return { computerUse: false, item: 'decline' };
    return o.permissions ? { item: 'unskip' } : { computerUse: true, item: 'unskip' };
  }
  if (!o.permissions) return {};
  if (action === 'done') return { computerUse: true, item: 'unskip' };
  return o.current === true ? { item: 'skip' } : { computerUse: false, item: 'skip' };
}

/** The 'computer' answer: true, false, or null when it is none of on/off/yes/no/true/false. */
export function computerOn(v: unknown): boolean | null {
  if (v === true || v === 'on' || v === 'yes' || v === 'true') return true;
  if (v === false || v === 'off' || v === 'no' || v === 'false') return false;
  return null;
}

/** The 'use' answer: {everyday, dev}; a plain "dev"/"everyday"/"both" works too. Null: nothing ticked or unreadable. */
export function usesOf(v: unknown): { everyday: boolean; dev: boolean } | null {
  let u: { everyday: boolean; dev: boolean } | null = null;
  if (v === 'dev') u = { everyday: false, dev: true };
  else if (v === 'everyday') u = { everyday: true, dev: false };
  else if (v === 'both') u = { everyday: true, dev: true };
  else if (v && typeof v === 'object') u = { everyday: (v as { everyday?: unknown }).everyday === true, dev: (v as { dev?: unknown }).dev === true };
  return u && (u.everyday || u.dev) ? u : null;
}

/** The tour's answer to "How will you use Taskdesk?" as Settings › App › Developer tools: true or false when the 'use'
 *  step was answered (done with a readable value), undefined when it was skipped or is still open. settings.ts reads it
 *  when the person's settings have no Developer switch yet, so the setup task never asks the same question again. */
export function tourDeveloper(t: Tour): boolean | undefined {
  const m = t.marks.use;
  if (m?.state !== 'done') return undefined;
  return usesOf(m.value)?.dev;
}

/** What GET /api/onboarding answers. */
export function view(t: Tour, steps: StepId[], finished: boolean) {
  return {
    steps: steps.map((id) => {
      const m = t.marks[id];
      return { id, title: TITLES[id], state: stepState(t, id), ...(m ? { by: m.by, at: m.at, ...(m.value !== undefined ? { value: m.value } : {}), ...(m.note ? { note: m.note } : {}) } : {}), how: HOW[id] };
    }),
    current: finished ? null : currentStep(t, steps),
    finished,
    ...(t.finishedAt ? { finishedAt: t.finishedAt, finishedBy: t.finishedBy } : {}),
    ...(t.then ? { then: t.then } : {}),
    ...(t.task ? { task: t.task } : {}),
  };
}
export type OnboardingView = ReturnType<typeof view>;

// <data>/onboarding.json (single user) or <data>/people/<person>/onboarding.json, like setup-items.json.
const fileOf = (person: string | null) => (person ? path.join(DATA_DIR, 'people', person, 'onboarding.json') : path.join(DATA_DIR, 'onboarding.json'));

export function loadTour(person: string | null): Tour {
  try {
    const raw = JSON.parse(fs.readFileSync(fileOf(person), 'utf8')) as Partial<Tour>;
    const marks: Tour['marks'] = {};
    for (const [k, m] of Object.entries(raw.marks ?? {})) if (isStepId(k) && m && (m.state === 'done' || m.state === 'skipped')) marks[k] = m;
    return {
      marks,
      ...(Array.isArray(raw.steps) ? { steps: raw.steps.filter(isStepId) } : {}),
      ...(typeof raw.finishedAt === 'number' ? { finishedAt: raw.finishedAt, finishedBy: raw.finishedBy === 'agent' ? 'agent' : 'person' } : {}),
      ...(raw.then === 'agent' || raw.then === 'none' ? { then: raw.then } : {}),
      ...(typeof raw.task === 'string' ? { task: raw.task } : {}),
    };
  } catch {
    return { marks: {} };
  }
}

export function saveTour(person: string | null, t: Tour) {
  const f = fileOf(person);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  // A file of its own, then renamed over: a crash mid-write must not leave a cut-off file (loadTour reads it as a fresh tour).
  const tmp = `${f}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(t, null, 2));
  fs.renameSync(tmp, f);
}
