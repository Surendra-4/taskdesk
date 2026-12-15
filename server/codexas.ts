#!/usr/bin/env -S node --no-warnings
// The Codex CLI as the task's owner on a shared server. @openai/codex-sdk starts its CLI itself (no spawn hook), so
// runner.ts gives it this file as `codexPathOverride`: it runs the real CLI through the run-as wrapper (runas.ts, mode
// codex: /usr/local/bin/codex in the owner's unit, their home, their ~/.codex sign-in) with the same argv, stdin, stdout
// and exit code. Who and where come from TASKDESK_CODEX_USER / _UNIT / _CWD; an API key from CODEX_API_KEY (the SDK
// sets it) and the task's connector token TASKDESK_MCP_TOKEN go in as secrets on stdin, never argv. A stop of this process stops the unit.
// TASKDESK_CODEX_RELAY=1: the CLI runs under the relay (taskdesk-relay.mjs), so a restart of the service does not end
// the turn: SIGUSR2 lets go of it (the service detaches, runner.ts reads the rest from the relay after its start),
// SIGTERM still ends it with its unit.
import { engineRelay, runAs, stopRunAs } from './runas.ts';

const env = process.env;
const user = env.TASKDESK_CODEX_USER ?? '';
const unit = env.TASKDESK_CODEX_UNIT || undefined;
const cwd = env.TASKDESK_CODEX_CWD ?? '';
// Another Codex account of the owner (providers.ts accountOf): the wrapper's --account, its own CODEX_HOME.
const account = env.TASKDESK_CODEX_ACCOUNT || undefined;
// Shared Codex sign-in from another member: the wrapper copies only auth.json into this member's own folder.
const sharedFrom = env.TASKDESK_CODEX_SHARED_FROM || undefined;
// An incognito task (incognito.ts): Codex in the task's box (the wrapper's mode incognito with --engine codex).
const box = env.TASKDESK_CODEX_BOX || undefined;
// Secrets of the unit, on stdin: the owner's own key (the SDK sets CODEX_API_KEY) and the task's connector token.
const secrets: Record<string, string> = {
  ...(env.CODEX_API_KEY ? { CODEX_API_KEY: env.CODEX_API_KEY } : {}),
  ...(env.TASKDESK_MCP_TOKEN ? { TASKDESK_MCP_TOKEN: env.TASKDESK_MCP_TOKEN } : {}),
};
// The person's zone (runner.ts codexEnv, #2864), never into a box; runas.ts drops a bad value or an older wrapper's.
const zone: Record<string, string> = env.TZ && !box ? { TZ: env.TZ } : {};

if (env.TASKDESK_CODEX_RELAY === '1' && unit && !box) {
  let rc: ReturnType<typeof engineRelay>;
  try {
    rc = engineRelay({ linuxUser: user }, 'codex', process.argv.slice(2), { cwd, unit, env: zone, secrets, ...(account ? { account } : {}), ...(sharedFrom ? { sharedFrom } : {}), onStderr: (d) => process.stderr.write(d) });
  } catch (e) {
    process.stderr.write(`codexas: ${(e as Error).message}\n`);
    process.exit(2);
  }
  process.stdin.pipe(rc.stdin);
  rc.stdout.pipe(process.stdout);
  let ending = false;
  const stop = () => {
    if (ending) return;
    ending = true;
    void stopRunAs(unit).catch((e) => process.stderr.write(`codexas: ${(e as Error).message}\n`)).finally(() => process.exit(143));
  };
  for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) process.on(sig, stop);
  process.on('SIGUSR2', () => {
    ending = true;
    rc.hold();
    rc.detach();
    process.exit(0);
  });
  rc.on('error', (e: Error) => {
    process.stderr.write(`codexas: ${e.message}\n`);
    process.exit(2);
  });
  // Claude-style exit: the CLI's own code (the relay's "\0x" frame), once its last lines went out.
  rc.on('exit', (code: number | null) => {
    if (ending) return;
    const out = () => process.stdout.write('', () => process.exit(code ?? 1));
    if (rc.stdout.readableEnded) out();
    else rc.stdout.once('end', out);
  });
} else start();

function start() {
  let child: ReturnType<typeof runAs>;
  try {
    child = box
      ? runAs({ linuxUser: user }, 'incognito', process.argv.slice(2), { cwd, unit, secrets, box, engine: 'codex' })
      : runAs({ linuxUser: user }, 'codex', process.argv.slice(2), { cwd, unit, env: zone, secrets, ...(account ? { account } : {}), ...(sharedFrom ? { sharedFrom } : {}) });
  } catch (e) {
    process.stderr.write(`codexas: ${(e as Error).message}\n`);
    process.exit(2);
  }
  process.stdin.pipe(child.stdin!);
  child.stdout!.pipe(process.stdout);
  child.stderr!.pipe(process.stderr);
  for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) process.on(sig, () => child.kill(sig === 'SIGINT' ? 'SIGTERM' : sig));
  child.on('error', (e) => {
    process.stderr.write(`codexas: ${e.message}\n`);
    process.exit(2);
  });
  child.on('close', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
}
