// Incognito tasks: an agent session that knows nothing of the person and nothing of this server, as on a new
// computer with a freshly installed agent (Claude Code; or Antigravity, Codex or an ACP agent where the wrapper has
// `--engine`, wrapperHasIncognitoEngines: the pinned install bound read-only into the box; Antigravity with a copy of
// the person's Google sign-in token in the box's home, Codex and the ACP agents only with the provider's API key). Shared server (multiplayer) only: the root wrapper `taskdesk-as` runs the session
// in a box of its own (mode `incognito`: an empty home /home/user, a user of its own, no /home, /opt, /var or /run of
// the server, no localhost and no Taskdesk network; the internet stays).
//
// What Taskdesk leaves out for such a task (runner.ts):
//   - its own prompt text (`agentAppend`), the person's name, CLAUDE.md, settings, memory, skills and hooks
//     (`settingSources: []`); only Claude Code's default system prompt stays;
//   - every connector, the server browser, the Mac tools and the `taskdesk` tools: so there are no cards, each turn
//     ends as a plain reply and the task waits for the person;
//   - the orchestrator, notes, merge checks and the nightly retro. Text Taskdesk would send by itself (after a
//     restart, an account switch, a crash) becomes INCOGNITO_CONTINUE.
// The chat itself is stored like every task's. Deleting the task deletes the box.
import { isMultiplayer } from './people.ts';
import { unitForTask, wrapperHasIncognito, wrapperHasIncognitoEngines } from './runas.ts';

/** The home and work folder inside every box. */
export const INCOGNITO_HOME = '/home/user';
/** Files dropped into a message land here inside the box. */
export const INCOGNITO_UPLOADS = `${INCOGNITO_HOME}/uploads`;
/** All Taskdesk itself ever says to an incognito agent. */
export const INCOGNITO_CONTINUE = 'Continue where you stopped.';

/** The box of a task: one per task, named like its unit without the prefix. */
export const boxFor = (taskId: string) => unitForTask(taskId).slice('td-'.length);

let cached = { at: 0, on: false };
/** This server can run incognito tasks: multiplayer, and its wrapper knows the incognito modes. */
export function incognitoAvailable(): boolean {
  if (Date.now() - cached.at > 30_000) cached = { at: Date.now(), on: isMultiplayer() && wrapperHasIncognito() };
  return cached.on;
}

export const INCOGNITO_ONLY_HERE = 'An incognito chat runs only in its box on this server.';

/** Why this server cannot run an incognito task on an agent other than Claude Code (its wrapper is older), or null. */
export function incognitoEngineProblem(engine: string, name: string): string | null {
  if (engine === 'claude' || wrapperHasIncognitoEngines()) return null;
  return `This server cannot run ${name} in an incognito box yet: an admin updates its Taskdesk (install-server.sh).`;
}
