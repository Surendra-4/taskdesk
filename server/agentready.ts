// Is a provider's agent ready on the person's own computer? A task never goes there when the command its engine starts
// is not installed (or, where the computer can tell from a file, not signed in): the placement keeps it on the server
// (placement.ts serverNeed), "Run this task on…" and a new task's "Runs on" refuse that computer with one line, and the
// model pickers mark the provider as not ready there (`places` on /api/providers, web/modelpicker.ts forPlace).
//
// The server names the commands (`computerBins`, sent with the channel's `ready`), the computer answers which it has
// (`agents` in its hello and stats, electron/agentsready.cjs, the same module on the Mac's service and in the desktop
// app). A computer that says nothing (an older app) counts as unknown: the turn tries, and a missing CLI ends in the
// setup error naming that computer (runner.ts acpTurnEnd), never in a usage limit.
//
// Engines stay equal: what an engine starts there is ENGINE_CLI in engines.ts. Pure, no imports with side effects
// (macagent.ts on the Mac imports it). Tests: agentready.test.ts.
import { createRequire } from 'node:module';
import { ENGINES, ENGINE_CLI, type Engine } from './engines.ts';
import { AGENTS, agentSpec } from './acpagents.ts';
import type { ClaudeThere } from './claudethere.ts';

export type AgentThere = { cli: boolean; signedIn?: boolean };
export type AgentsThere = Record<string, AgentThere>;
type Check = { setBins(list: unknown): Promise<AgentsThere>; now(): AgentsThere | null; refresh(): Promise<AgentsThere> };

const ready = createRequire(import.meta.url)('../electron/agentsready.cjs') as {
  agentsThereOf(v: unknown): AgentsThere | null;
  createAgentsCheck(o?: Record<string, unknown>): Check;
};

/** What a computer sent (hello, stats), checked; null from an older app. */
export const agentsThereOf = (v: unknown): AgentsThere | null => ready.agentsThereOf(v);
/** This computer's checker (the Mac's service, macagent.ts). */
export const agentsCheck = (): Check => ready.createAgentsCheck();

/** The command an engine starts on a computer for this provider (`agent`: an ACP provider's agent id), null: none. */
export function agentBin(engine: Engine, agent?: string): string | null {
  const cli = ENGINE_CLI[engine];
  if (!cli) return null;
  return cli.bin ?? agentSpec(agent)?.bin ?? 'agy';
}

/** Every command the server may start on a computer: what it asks the computer to check. */
export const computerBins = (): string[] => [...new Set([...Object.values(ENGINE_CLI).flatMap((c) => (c?.bin ? [c.bin] : [])), 'agy', ...AGENTS.map((a) => a.bin)])];

/**
 * Why this provider's agent cannot run on that computer now, in one line for the person; null when it can or nobody
 * knows (the computer sent nothing about it). `there`: the computer's `agents` and, for an app that only reports Claude
 * Code (older), its `claude`. `name`: the provider's name.
 */
export function notReadyOn(engine: Engine, agent: string | undefined, name: string, computer: string, there: { agents?: AgentsThere; claude?: ClaudeThere } | null | undefined): string | null {
  const cli = ENGINE_CLI[engine];
  const bin = agentBin(engine, agent);
  if (!cli || !bin || !there) return null;
  const entry: AgentThere | undefined = there.agents?.[bin] ?? (bin === 'claude' && there.claude ? { cli: there.claude.cli } : undefined);
  if (!entry) return null;
  // Claude Code on any provider (OpenRouter, a custom endpoint) is the same command: name the command, not the provider.
  const what = engine === 'acp' ? name : ENGINES[engine].label;
  if (!entry.cli) return cli.ownSignIn ? `${what} is not installed on ${computer}: install it and sign in there.` : `${what} is not installed on ${computer}: install it there.`;
  if (cli.ownSignIn && entry.signedIn === false) return `${what} is not signed in on ${computer}: sign in there.`;
  return null;
}
