// Keep awake: while at least one task is in Working (not Needs input, Workflows or Reminders), the computer
// does not sleep. With no working task sleep is allowed again. Off in the settings (⇧W) = Taskdesk never holds
// the computer awake.
//
// - macOS: `pmset disablesleep 1` (lid closed and on battery too). Shares taskdesk's awake markers
//   (`~/.claude/awake`, hooks/lid-awake.sh): Taskdesk keeps one marker `taskdesk-<port>.busy` with its own PID and
//   start time, and lets the kit script decide, so the two never fight. Without taskdesk Taskdesk switches pmset
//   itself. Both need the sudoers rule for `pmset -a disablesleep 1|0` (`taskdesk setup --awake` / sudoersCommand()).
// - Linux & Windows: a small holder process (server/awakehold.ts): `systemd-inhibit` on Linux (lid closed too;
//   works out of the box in an active desktop session, one-time polkit rule otherwise) and Windows PowerShell
//   `SetThreadExecutionState` on Windows (no admin setup; lid close follows the power plan).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, execFileSync } from 'node:child_process';
import { listTasks, onChange, type Task } from './store.ts';
import { getSettings } from './settings.ts';
import { awakeCount } from './awakelease.ts';
import { Holder, awakeStateFor, holderPlatform, probeLinux, windowsReady } from './awakehold.ts';
import { isServer } from './mode.ts';
import { viewOf } from '../web/view.ts';

const KIT_DIR = path.resolve(import.meta.dirname, '..', 'kit');

const DIR = path.join(os.homedir(), '.claude', 'awake');
// One marker per Taskdesk instance (a test instance on another port has its own).
const MARKER = path.join(DIR, `taskdesk-${process.env.TASKDESK_PORT ?? '5270'}.busy`);
const SUDOERS = '/etc/sudoers.d/pmset-awake';
const TICK_MS = 60_000; // the kit drops busy markers without activity after 45 min: touch it each minute

const supported = () => process.platform === 'darwin' || holderPlatform(process.platform);
const holder = holderPlatform(process.platform) ? new Holder(process.platform) : null;

/** Count running tasks, including ones with open cards unless put in Later. */
const working = (t: Task, now: number) => t.status !== 'archived' && viewOf(t, now) !== 'reminders' && (t.busy || t.status === 'working');

const localWorking = () => {
  const now = Date.now();
  return listTasks().filter((t) => working(t, now)).length;
};

/** Reasons to stay awake now, by the person's switches (0: sleep is allowed). */
export const workingCount = () => awakeCount(getSettings(), { working: localWorking(), sessions: channelBusy, tools: toolBusy });

/** Sessions and commands the server runs on this Mac through the Mac channel (macagent.ts), and its tool processes
 *  (computer use) that hold a lease right now. */
let channelBusy = 0;
let toolBusy = 0;
export function setChannelBusy(n: number, tools = 0): void {
  if (n === channelBusy && tools === toolBusy) return;
  const before = workingCount() > 0;
  channelBusy = n;
  toolBusy = tools;
  if (before !== workingCount() > 0 && supported()) {
    lastWant = null;
    recheckAwake();
  }
}

const run = (cmd: string, args: string[]) =>
  new Promise<boolean>((resolve) => execFile(cmd, args, { timeout: 15_000 }, (err) => resolve(!err)));

/** Taskdesk's lid-awake.sh (kit/hooks). */
function kitScript(): string | null {
  const p = path.join(KIT_DIR, 'hooks', 'lid-awake.sh');
  try {
    const hooks = fs.readFileSync(path.join(os.homedir(), '.claude', 'settings.json'), 'utf8');
    const m = hooks.match(/'([^']*lid-awake\.sh)'/);
    if (m && fs.existsSync(m[1])) return m[1];
  } catch {
    // no settings.json
  }
  return fs.existsSync(p) ? p : null;
}

/** "PID start-time" in the format lid-awake.sh checks (`ps -o lstart=` in English, LC_ALL=C, whitespace normalized). */
function owner(): string {
  try {
    const start = execFileSync('ps', ['-o', 'lstart=', '-p', String(process.pid)], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } }).trim().split(/\s+/).join(' ');
    return `${process.pid} ${start}`;
  } catch {
    return '';
  }
}

const sleepDisabled = () => {
  try {
    return /SleepDisabled\s+1/.test(execFileSync('pmset', ['-g'], { encoding: 'utf8' }));
  } catch {
    return false;
  }
};

export function sudoersReady(): boolean {
  try {
    execFileSync('sudo', ['-n', '-l', '/usr/bin/pmset', '-a', 'disablesleep', '1'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

/** The one-time command that allows the switch on macOS (null when it is allowed already). */
export function sudoersCommand(): string | null {
  if (sudoersReady()) return null;
  const rule = `${os.userInfo().username} ALL=(root) NOPASSWD: /usr/bin/pmset -a disablesleep 1, /usr/bin/pmset -a disablesleep 0`;
  return `echo '${rule}' | sudo tee ${SUDOERS} >/dev/null && sudo chmod 440 ${SUDOERS} && sudo visudo -cf ${SUDOERS}`;
}

function platformState() {
  return awakeStateFor(process.platform, {
    darwinReady: sudoersReady,
    darwinCommand: sudoersCommand,
    linuxProbe: probeLinux,
    username: () => os.userInfo().username,
    winReady: windowsReady,
  });
}

/** Whether this computer lets Taskdesk prevent sleep right now (pmset sudoers on macOS, systemd-inhibit on Linux, PowerShell on Windows). */
export function awakeReady(): boolean {
  return platformState().ready;
}

/** The one-time command to allow keep awake here, or null when ready, not needed, or unavailable. */
export function awakeCommand(): string | null {
  return platformState().command;
}

let me = '';
let held = false; // our marker exists (macOS) or holder is active (Windows/Linux)
let busyApply: Promise<void> | null = null;
let again = false;

async function apply(): Promise<void> {
  if (holder) {
    const want = workingCount() > 0;
    holder.set(want);
    held = holder.held;
    return;
  }
  if (process.platform !== 'darwin') return;
  const want = workingCount() > 0;
  fs.mkdirSync(DIR, { recursive: true });
  if (want) {
    me ||= owner();
    fs.writeFileSync(MARKER, me + '\n');
  } else if (held || fs.existsSync(MARKER)) fs.rmSync(MARKER, { force: true });
  const changed = want !== held;
  held = want;
  const kit = kitScript();
  if (kit) {
    // The kit script looks at all markers (ours and those of other Claude Code sessions) and switches pmset.
    if (changed || want) await run('/usr/bin/lockf', ['-k', '-t', '10', path.join(DIR, '.lock'), kit, 'recompute']);
    return;
  }
  if (sleepDisabled() !== want) {
    const ok = await run('sudo', ['-n', '/usr/bin/pmset', '-a', 'disablesleep', want ? '1' : '0']);
    if (!ok) console.warn('keep awake: the sudoers rule for pmset disablesleep is missing');
  }
}

/** Re-checks now (serialized: a change while a check runs leads to one more check). */
export function recheckAwake(): void {
  if (isServer()) return; // server mode has no keep awake (mode.ts): the computer is not the person's desktop
  if (busyApply) {
    again = true;
    return;
  }
  busyApply = apply()
    .catch((e) => console.warn('keep awake:', (e as Error).message))
    .finally(() => {
      busyApply = null;
      if (again) {
        again = false;
        recheckAwake();
      }
    });
}

export function awakeStatus() {
  const state = platformState();
  return { on: getSettings().keepAwake, working: workingCount(), sessions: channelBusy, tools: toolBusy, holding: holder ? holder.held : held, ready: state.ready, command: state.command, lid: state.lid };
}

let lastWant: boolean | null = null;

/** `tickMs`: how often to re-check without a task change (tests make it short). */
export function startAwake({ tickMs = TICK_MS }: { tickMs?: number } = {}): void {
  if (!supported() || isServer()) return;
  // Task changes come often (every event); only a change of "any task working" needs an update at once.
  onChange((msg) => {
    const type = (msg as { type?: string })?.type;
    if (type !== 'task' && type !== 'task-deleted') return;
    const want = workingCount() > 0;
    if (want !== lastWant) {
      lastWant = want;
      recheckAwake();
    }
  });
  // Every minute, on every platform: macOS touches its marker; Linux and Windows start the holder again when it ended
  // by itself (refused before the polkit rule, killed, crashed) while chats still work (#4507). Holder.set(true) does
  // nothing while it runs.
  setInterval(recheckAwake, tickMs).unref();
  recheckAwake();
  // Never leave the computer unable to sleep after Taskdesk stops (on macOS the kit also drops a stale marker;
  // on Windows/Linux closing stdin ends the holder even if Taskdesk is killed).
  const release = () => {
    if (holder) {
      holder.set(false);
      held = false;
      return;
    }
    try {
      fs.rmSync(MARKER, { force: true });
      const kit = kitScript();
      if (kit) execFileSync('/usr/bin/lockf', ['-k', '-t', '10', path.join(DIR, '.lock'), kit, 'recompute'], { stdio: 'ignore', timeout: 15_000 });
      else if (held) execFileSync('sudo', ['-n', '/usr/bin/pmset', '-a', 'disablesleep', '0'], { stdio: 'ignore', timeout: 15_000 });
    } catch {
      // best effort
    }
  };
  if (holder) process.once('exit', release);
  for (const sig of ['SIGTERM', 'SIGINT'] as const)
    process.once(sig, () => {
      release();
      process.exit(0);
    });
}

/** Called when the setting changes. */
export function awakeSettingChanged(): void {
  lastWant = null;
  recheckAwake();
}
