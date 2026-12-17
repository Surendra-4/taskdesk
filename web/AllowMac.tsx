// First-start screen "Allow Taskdesk on this Mac": every macOS permission Taskdesk and Cua Driver use, in one place, each
// with its state (checked again every 3 s) and one button. Accessibility, Input Monitoring and Cua Driver's switches open
// the exact System Settings pane with the desktop app's drag helper beside it (electron/allowpanel.cjs); Microphone shows
// macOS' own prompt.
// Nothing blocks: the person may continue with some off; the setup checklist asks again for what is still open.
// Cua Driver is installed by this screen's Install, never by the yes before it (#1373).
import { useEffect, useRef, useState } from 'react';
import { api, type CuaPermissions, type InstallItem } from './api.ts';
import { useT } from './i18n.ts';
import { Button, Skeleton, StatusMark } from './ui.tsx';

type Kind = 'accessibility' | 'inputMonitoring' | 'microphone';
type Own = Record<Kind, boolean | null>;
type App = { permissions?: () => Promise<Own | null>; askPermission?: (kind: string) => Promise<boolean> };

// Preview (`?preview=mac` in the address): the screen in any browser tab with sample Mac data, to see and click
// through it without the Mac app. Nothing real is asked or read; without the switch nothing changes.
const preview = typeof location !== 'undefined' && new URLSearchParams(location.search).get('preview') === 'mac';
const sample: Own = { accessibility: true, inputMonitoring: null, microphone: false };
let sampleCua: CuaPermissions = { installed: true, accessibility: true, screenRecording: false };
const previewApp: App = {
  permissions: async () => ({ ...sample }),
  askPermission: async (kind) => {
    if (kind === 'cua') return false; // the preview has no drag helper: Cua Driver's own guide (cuaGrant below)
    if (kind in sample) sample[kind as Kind] = true;
    return true;
  },
};
const app = (): App | undefined => (preview ? previewApp : (window as Window & { taskdeskApp?: App }).taskdeskApp);
const cuaState = (): Promise<CuaPermissions> => (preview ? Promise.resolve({ ...sampleCua }) : api.macPermissions());
// Cua Driver's switches: the desktop app's drag helper next to System Settings (askPermission('cua'), the panel with
// CuaDriver.app to drag into the list); without it (no helper, Cua Driver not on this computer) Cua Driver's own guide.
const cuaAllow = async (): Promise<CuaPermissions> => {
  if (await app()?.askPermission?.('cua').catch(() => false)) return cuaState();
  return cuaGrant();
};
const cuaGrant = (): Promise<CuaPermissions> => {
  if (!preview) return api.cuaGrant();
  sampleCua = { installed: true, accessibility: true, screenRecording: true };
  return Promise.resolve({ ...sampleCua });
};

/** True where this screen has something to show: the Mac app (its own permissions) on a Mac, or the preview. */
export const canAllowMac = () => preview || (navigator.userAgent.includes('Electron') && navigator.userAgent.includes('Mac') && !!app()?.permissions);

type Row = { key: string; label: string; why: string; on: boolean | null; act?: () => void; actLabel?: string; note?: string; busy?: boolean; status?: string; error?: string };
type InstallState = InstallItem['state'];
// A completed install can reach the UI before the cached permission probe sees the new driver.
const DETECTION_RECHECKS = 3;
const installing = (state?: InstallState) => state === 'waiting' || state === 'running';
const installed = (state?: InstallState) => state === 'done' || state === 'present';

/** `only="computer"`: just computer use (Cua Driver's two permissions), for the tour's yes to computer use. */
export function AllowMac({ only }: { only?: 'computer' } = {}) {
  const tr = useT();
  const [own, setOwn] = useState<Own | null>(null);
  const [cua, setCua] = useState<CuaPermissions | null | 'none'>(null);
  const [notify, setNotify] = useState(typeof Notification === 'undefined' ? null : Notification.permission);
  const [install, setInstall] = useState<{ state?: InstallState; checks: number }>({ checks: 0 });
  const [pending, setPending] = useState<'install' | 'allow' | null>(null);
  const [actionError, setActionError] = useState<{ message: string; installed: boolean }>();
  const action = useRef<AbortController | null>(null);
  const revision = useRef(0);

  useEffect(() => () => action.current?.abort(), []);
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      if (typeof Notification !== 'undefined') setNotify(Notification.permission);
      // Reading Accessibility can add Taskdesk to the list (#1426). Check it only where its own switch is shown.
      if (only !== 'computer') void app()?.permissions?.().then((o) => { if (!stopped) setOwn(o); }).catch(() => {});
      if (!action.current) {
        const before = revision.current;
        const [permissions, progress] = await Promise.allSettled([
          cuaState(),
          preview ? undefined : api.installStatus(),
        ]);
        // A read that began before a click cannot overwrite the result of that action.
        if (stopped) return;
        if (revision.current === before) {
          if (permissions.status === 'fulfilled') setCua(permissions.value);
          else setCua((previous) => previous ?? 'none');
          setInstall((previous) => {
            const state = progress.status === 'fulfilled' ? progress.value?.items.find((i) => i.id === 'cua')?.state : previous.state;
            return { state, checks: installed(state) && state === previous.state ? Math.min(previous.checks + 1, DETECTION_RECHECKS) : 0 };
          });
        }
      }
      timer = setTimeout(load, 3000);
    }
    void load();
    return () => { stopped = true; clearTimeout(timer); };
  }, [only]);

  const ask = (kind: string) => void app()?.askPermission?.(kind).then(() => app()?.permissions?.()).then((o) => { if (o) setOwn(o); }).catch(() => {});
  async function actOnCua(isInstalled: boolean) {
    if (action.current || installing(install.state)) return;
    const controller = new AbortController();
    action.current = controller;
    revision.current++;
    setPending(isInstalled ? 'allow' : 'install');
    setActionError(undefined);
    const report = (message: string) => setActionError({ message, installed: isInstalled });
    let saved = preview;
    try {
      if (!preview) {
        await api.saveSettings({ features: { computerUse: true } });
        saved = true;
      }
      if (controller.signal.aborted) return;
      if (isInstalled) {
        const permissions = await cuaAllow();
        if (!controller.signal.aborted) setCua(permissions);
      } else if (!preview) {
        const status = await api.install(['cua']);
        if (controller.signal.aborted) return;
        const state = status.items.find((i) => i.id === 'cua')?.state;
        setInstall({ state, checks: 0 });
        if (!installing(state) && !installed(state) && state !== 'failed') {
          report(status.running ? tr('Another installation is running. Try again when it finishes.') : tr('Could not start the Cua Driver install. Try again.'));
        }
      }
    } catch {
      if (!controller.signal.aborted) {
        report(!saved ? tr('Could not turn on computer use. Try again.') : isInstalled ? tr('Could not open the permission guide. Try again.') : tr('Could not start the Cua Driver install. Try again.'));
      }
    } finally {
      action.current = null;
      if (!controller.signal.aborted) setPending(null);
    }
  }
  const rows: Row[] = [
    { key: 'ax', label: tr('Accessibility'), why: tr('Taskdesk pastes dictated text into other apps.'), on: own?.accessibility ?? null, act: () => ask('accessibility') },
    { key: 'im', label: tr('Input Monitoring'), why: tr('Taskdesk sees the fn key, so you can hold it and speak.'), on: own?.inputMonitoring ?? null, act: () => ask('inputMonitoring') },
    { key: 'mic', label: tr('Microphone'), why: tr('Dictation: your voice becomes text on this computer.'), on: own?.microphone ?? null, act: () => ask('microphone') },
    {
      key: 'notify',
      label: tr('Notifications'),
      why: tr('A note when a chat needs you.'),
      on: notify === null ? null : notify === 'granted',
      act: () => void Notification.requestPermission().then((p) => setNotify(p)),
      note: notify === 'denied' ? tr('Blocked: allow Taskdesk in System Settings › Notifications.') : undefined,
    },
  ];
  if (only === 'computer') rows.length = 0;
  if (cua && cua !== 'none') {
    const both = cua.accessibility && cua.screenRecording;
    const checking = !cua.installed && installed(install.state);
    const busy = !!pending || installing(install.state) || (checking && install.checks < DETECTION_RECHECKS);
    const status = pending === 'install' ? tr('Starting Cua Driver installation…')
      : pending === 'allow' ? tr('Opening the permission guide…')
      : install.state === 'waiting' ? tr('Cua Driver is waiting to install…')
      : install.state === 'running' ? tr('Installing Cua Driver…')
      : busy && checking ? tr('Cua Driver installed. Checking permissions…')
      : undefined;
    const lastError = actionError?.installed === cua.installed ? actionError.message : undefined;
    const error = busy ? undefined : lastError ?? (!cua.installed && install.state === 'failed'
      ? tr('Cua Driver did not install. Check your internet connection and try again.')
      : checking ? tr('Taskdesk could not find Cua Driver after installation. Try again.') : undefined);
    rows.push({
      key: 'cua',
      label: tr('Computer use (Cua Driver)'),
      why: tr('Agents click and type in apps in the background, never with your mouse. Cua Driver needs Accessibility (press buttons, type) and Screen Recording (see the app).'),
      on: !busy && cua.installed && both,
      act: () => void actOnCua(cua.installed),
      actLabel: error ? tr('Retry') : cua.installed ? tr('Allow…') : tr('Install'),
      busy, status, error,
      note: busy || error ? undefined : !cua.installed ? tr('Not on this computer yet: Install puts Cua Driver here (about a minute), then Allow… asks for its two switches.') : both ? undefined : !cua.accessibility && !cua.screenRecording ? tr('Still off: Accessibility and Screen Recording. The Allow window shows each switch.') : tr('Still off: {what}. The Allow window shows each switch.', { what: cua.accessibility ? tr('Screen Recording') : tr('Accessibility') }),
    });
  }

  if (only === 'computer' && cua === 'none')
    rows.push({ key: 'cua', label: tr('Computer use (Cua Driver)'), why: tr('Agents click and type in apps in the background with Cua Driver.'), on: false, note: tr('Taskdesk could not check Cua Driver permissions. It will try again automatically.') });

  return (
    <ul className="tour-checks">
      {rows.map((r) => (
        <li key={r.key} className={`tour-check ${r.on ? 'ok' : r.busy || r.on === null ? 'warn' : 'bad'}`}>
          <span className="tour-check-mark">{r.busy ? <Skeleton shape="circle" /> : <StatusMark state={r.on ? 'ok' : r.on === null ? 'idle' : 'error'} size={20} />}</span>
          <span className="tour-check-text">
            <b>{r.label}</b>
            <span>{r.why}</span>
            {!r.on && r.note && <span className="tour-fix">{r.note}</span>}
            {r.key === 'cua' && <span className={r.status ? undefined : 'sr-only'} role="status">{r.status}</span>}
            {!r.on && r.error && <span className="tour-fix" role="alert">{r.error}</span>}
          </span>
          {!r.on && r.act && (
            <Button className="tour-check-act" busy={r.busy} disabled={r.busy} onClick={r.act}>
              {r.actLabel ?? tr('Allow')}
            </Button>
          )}
        </li>
      ))}
    </ul>
  );
}
