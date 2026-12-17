// Keep awake on Windows and Linux (server/awake.ts keeps macOS on pmset): a small holder process blocks sleep for as
// long as it runs, and Taskdesk starts it when a chat starts working and ends it when none works any more.
//
// - Linux: `systemd-inhibit --what=sleep:idle:handle-lid-switch --mode=block cat`. logind holds the lock while `cat`
//   runs, so the computer neither sleeps when idle nor when the lid closes. logind asks polkit; an active desktop
//   session may take these locks by default, a service without one (a systemd unit, an SSH login) needs the one-time
//   polkit rule from `polkitCommand`.
// - Windows: PowerShell calls SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED) and waits. Windows keeps the
//   system awake until that thread ends; no admin rights needed. Closing the lid still does what the power plan says
//   (Windows has no lock for it), so the texts leave "lid closed too" out there (`lidHeld`).
//
// The holder reads its stdin until it closes: when Taskdesk stops, even killed, the pipe closes and the holder exits,
// so a crash never leaves the computer unable to sleep. The pure parts are tested in awakehold.test.ts.
import { execFileSync, spawn as nodeSpawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/** The logind locks Linux holds: idle sleep, suspend and the lid switch. */
export const LINUX_WHAT = 'sleep:idle:handle-lid-switch';
const WHO = 'Taskdesk';
const WHY = 'Chats are working';
/** ES_CONTINUOUS (0x80000000) | ES_SYSTEM_REQUIRED (0x00000001). */
export const WIN_FLAGS = 0x80000001;
/** The polkit actions behind LINUX_WHAT in block mode. */
export const POLKIT_ACTIONS = ['org.freedesktop.login1.inhibit-block-sleep', 'org.freedesktop.login1.inhibit-block-idle', 'org.freedesktop.login1.inhibit-handle-lid-switch'];
export const POLKIT_FILE = '/etc/polkit-1/rules.d/50-taskdesk-awake.rules';

/** Keep awake works on this platform (macOS through pmset in awake.ts, these two through a holder). */
export const holderPlatform = (platform: NodeJS.Platform) => platform === 'linux' || platform === 'win32';
/** A closed lid does not end it here (macOS: pmset disablesleep; Linux: the handle-lid-switch lock). */
export const lidHeld = (platform: NodeJS.Platform) => platform === 'darwin' || platform === 'linux';

/** The PowerShell script of the Windows holder. */
export const WIN_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  `Add-Type -Namespace Taskdesk -Name Power -MemberDefinition '[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint esFlags);'`,
  `if ([Taskdesk.Power]::SetThreadExecutionState([uint32]${WIN_FLAGS}) -eq 0) { exit 1 }`,
  '[Console]::In.ReadToEnd() | Out-Null',
].join('\n');

/** Windows PowerShell by its full path (never whatever `powershell` the PATH finds first). */
export function windowsPowerShell(env: NodeJS.ProcessEnv = process.env): string {
  return path.win32.join(env.SystemRoot || env.windir || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

/** Windows needs no admin setup: only Windows PowerShell itself. */
export function windowsReady(env: NodeJS.ProcessEnv = process.env, exists: (p: string) => boolean = fs.existsSync): boolean {
  return exists(windowsPowerShell(env));
}

/** The holder: the program and its arguments (null: this platform has none). */
export function holderCommand(platform: NodeJS.Platform, env: NodeJS.ProcessEnv = process.env): { cmd: string; args: string[] } | null {
  if (platform === 'linux') return { cmd: 'systemd-inhibit', args: [`--what=${LINUX_WHAT}`, `--who=${WHO}`, `--why=${WHY}`, '--mode=block', 'cat'] };
  if (platform === 'win32') {
    // -EncodedCommand: base64 of UTF-16LE, so no quoting of the script reaches a command line parser.
    const encoded = Buffer.from(WIN_SCRIPT, 'utf16le').toString('base64');
    return { cmd: windowsPowerShell(env), args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded] };
  }
  return null;
}

/** Linux: may this user take the locks? The same call as the holder, with `true` as the program, so it ends at once. */
export function linuxCheckArgs(): string[] {
  return [`--what=${LINUX_WHAT}`, `--who=${WHO}`, '--why=Checking keep awake', '--mode=block', 'true'];
}

export type LinuxProbe = 'ok' | 'denied' | 'missing';

type ExecSync = (cmd: string, args: string[], opts: { stdio: ['ignore', 'ignore', 'pipe']; timeout: number; encoding: 'utf8' }) => unknown;

/** Check whether Linux systemd-inhibit can take the keep-awake locks right now. */
export function probeLinux(exec: ExecSync = execFileSync as ExecSync): LinuxProbe {
  try {
    exec('systemd-inhibit', linuxCheckArgs(), { stdio: ['ignore', 'ignore', 'pipe'], timeout: 5_000, encoding: 'utf8' });
    return 'ok';
  } catch (e) {
    const err = e as NodeJS.ErrnoException & { stderr?: string | Buffer };
    if (err.code === 'ENOENT') return 'missing';
    const stderr = typeof err.stderr === 'string' ? err.stderr : Buffer.isBuffer(err.stderr) ? err.stderr.toString('utf8') : '';
    if (/Failed to connect to bus|System has not been booted with systemd|No such file or directory/i.test(stderr)) return 'missing';
    return 'denied';
  }
}

/** A login name that is safe inside the rule and the shell command (POSIX names). */
const safeUser = (user: string) => /^[a-z_][a-z0-9_.-]*\$?$/i.test(user);

/** The polkit rule that lets `user` take the keep-awake locks without an active desktop session. */
export function polkitRule(user: string): string {
  if (!safeUser(user)) throw new Error(`unexpected user name: ${user}`);
  const ids = POLKIT_ACTIONS.map((a) => `action.id == "${a}"`).join(' || ');
  return `polkit.addRule(function (action, subject) { if (subject.user == "${user}" && (${ids})) return polkit.Result.YES; });`;
}

/** The one-time command that allows it on Linux (it needs the person's sudo password). */
export function polkitCommand(user: string): string {
  return `echo '${polkitRule(user)}' | sudo tee ${POLKIT_FILE} >/dev/null && sudo chmod 644 ${POLKIT_FILE}`;
}

export type AwakeStateDeps = {
  darwinReady: () => boolean;
  darwinCommand: () => string | null;
  linuxProbe: () => LinuxProbe;
  username: () => string;
  winReady: () => boolean;
};

/** Readiness, optional one-time setup command, and whether lid-close sleep is held on `platform`. */
export function awakeStateFor(platform: NodeJS.Platform, deps: AwakeStateDeps): { ready: boolean; command: string | null; lid: boolean } {
  const lid = lidHeld(platform);
  if (platform === 'darwin') {
    const ready = deps.darwinReady();
    return { ready, command: ready ? null : deps.darwinCommand(), lid };
  }
  if (platform === 'linux') {
    const p = deps.linuxProbe();
    if (p === 'ok') return { ready: true, command: null, lid };
    if (p === 'denied') {
      let command: string | null = null;
      try {
        command = polkitCommand(deps.username());
      } catch {
        // unusual username; skip command rather than throwing
      }
      return { ready: false, command, lid };
    }
    return { ready: false, command: null, lid };
  }
  if (platform === 'win32') return { ready: deps.winReady(), command: null, lid };
  return { ready: false, command: null, lid };
}

type Spawn = (cmd: string, args: string[], opts: Parameters<typeof nodeSpawn>[2]) => ChildProcess;

/** One holder process at a time: `set(true)` starts it, `set(false)` ends it. */
export class Holder {
  private child: ChildProcess | null = null;
  /** Why the last holder ended by itself (denied, PowerShell missing), else null. */
  lastError: string | null = null;
  /** The end reason last logged: the minute's re-check starts a refused holder again, so log each reason once. */
  private logged: string | null = null;
  private platform: NodeJS.Platform;
  private spawn: Spawn;
  private env: NodeJS.ProcessEnv;
  private log: (msg: string) => void;
  constructor(
    platform: NodeJS.Platform,
    spawn: Spawn = nodeSpawn as Spawn,
    env: NodeJS.ProcessEnv = process.env,
    log: (msg: string) => void = (m) => console.warn(m),
  ) {
    this.platform = platform;
    this.spawn = spawn;
    this.env = env;
    this.log = log;
  }

  get held(): boolean {
    return this.child !== null;
  }

  set(want: boolean): void {
    if (want) this.start();
    else this.stop();
  }

  private start(): void {
    if (this.child) return;
    const c = holderCommand(this.platform, this.env);
    if (!c) return;
    this.lastError = null;
    let child: ChildProcess;
    try {
      child = this.spawn(c.cmd, c.args, { stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true, env: this.env });
    } catch (e) {
      this.lastError = (e as Error).message;
      return;
    }
    this.child = child;
    let err = '';
    child.stderr?.on('data', (d: Buffer) => {
      if (err.length < 2000) err += d.toString();
    });
    // Our own end of the pipe: an error on it (the holder already gone) is not a crash of the service.
    child.stdin?.on('error', () => {});
    const gone = (why: string) => {
      if (this.child !== child) return;
      this.child = null;
      this.lastError = why;
      if (why !== this.logged) this.log(`keep awake: the holder ended: ${why}`);
      this.logged = why;
    };
    child.on('error', (e) => gone(e.message));
    child.on('exit', (code, signal) => gone(err.trim() || `exit ${code ?? signal}`));
  }

  private stop(): void {
    this.logged = null; // chats stopped: the next refusal is news again
    const child = this.child;
    if (!child) return;
    this.child = null;
    this.lastError = null;
    try {
      child.stdin?.end();
    } catch {
      // already closed
    }
    try {
      child.kill();
    } catch {
      // gone
    }
  }
}
