// What this Taskdesk has set up, for the UI: a button, key, ⌘K command, `?` row, Settings row or tour tip shows only
// when its prerequisite is here (GET /api/setup and /api/me, `caps`). Pure: routes/system.ts gathers the inputs.
// A client that gets no `caps` (an older server) shows everything as before.
import type { Mode } from './mode.ts';

export type UiCaps = {
  /** Several people share this service (people.json). */
  multiplayer: boolean;
  /** Server-wide settings (/etc/taskdesk/env, places, the server's name): the admin in multiplayer, else everyone. */
  admin: boolean;
  /** Mac mode: this Mac knows a Taskdesk server (the Mac app's server, the Taskdesk Chrome's server, the Mac channel). */
  serverLinked: boolean;
  /** The iPhone can pair: the iPhone listener is up here, or (Mac) the pairing goes to the linked server. */
  mobile: boolean;
  /** Push notifications to the iPhone app (an APNs key here, or the linked server's). */
  push: boolean;
  /** Voice messages: whisper.cpp or a cloud key for transcripts. */
  dictation: boolean;
  /** The person has voice input on (settings `voice`): the mic, ⌃⌥R, hold fn, the iPhone's mic. */
  voice: boolean;
  /** Website logins from 1Password for the server browser are set up for this person. */
  logins: boolean;
  /** Protected connectors (TASKDESK_VAULT_*_CLIENT_ID) are configured on this server. */
  vault: boolean;
  /** Local computer mode: keep awake can prevent sleep right now (pmset sudoers on macOS, systemd-inhibit on Linux, PowerShell on Windows). */
  awakeReady: boolean;
  /** Local computer mode: keep awake also prevents sleep when the lid closes (macOS and Linux; Windows follows the power plan). */
  awakeLid: boolean;
  /** Incognito tasks (the incognito box). */
  incognito: boolean;
  /** Bots (docs/bots.md) for this person: a feature flag while they are new (`TASKDESK_BOTS`, botsOn in bots.ts). */
  bots: boolean;
  /** The Taskdesk network (mesh.ts, docs/mesh.md) is set up on this server: Settings › Environments › Taskdesk network. */
  mesh: boolean;
};

export type CapsInput = {
  mode: Mode;
  multiplayer: boolean;
  /** The asking person in multiplayer (null: single-user or nobody). */
  person: { admin: boolean } | null;
  /** The linked server's address (Mac mode), else null. */
  linkedServer: string | null;
  mobileListening: boolean;
  pushConfigured: boolean;
  dictationInstalled: boolean;
  /** The person's voice input setting. */
  voice: boolean;
  loginVaults: boolean;
  vaultProviders: number;
  /** Asked only in local computer mode (runs `sudo -n -l` on macOS, `systemd-inhibit` on Linux, PowerShell path on Windows). */
  sudoersReady: () => boolean;
  /** Whether lid-close sleep is held on this OS (defaults to true when omitted). */
  awakeLid?: boolean;
  incognito: boolean;
  bots: boolean;
  mesh?: boolean;
};

export function uiCaps(i: CapsInput): UiCaps {
  const mac = i.mode === 'mac';
  const serverLinked = mac && !!i.linkedServer;
  return {
    multiplayer: i.multiplayer,
    admin: !i.multiplayer || i.person?.admin === true,
    serverLinked,
    mobile: i.mobileListening || serverLinked,
    push: i.pushConfigured || serverLinked,
    dictation: i.dictationInstalled,
    voice: i.voice,
    logins: !mac && i.loginVaults,
    vault: !mac && i.vaultProviders > 0,
    awakeReady: mac && i.sudoersReady(),
    awakeLid: i.awakeLid !== false,
    incognito: !mac && i.incognito,
    bots: i.bots,
    mesh: !mac && i.mesh === true,
  };
}
