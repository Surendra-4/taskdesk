// Settings › Voice (⌘K "Voice"): where your speech becomes text.  One
// "Transcribe with" choice (off, Apple's speech on a Mac, a model on this computer or server, a cloud service with your
// key), silence filtering, filler words and your dictionary. Everything else picks itself: the model for your languages
// (Recommended / Faster / More accurate from the catalog), the language, the hardware, and the clean-up on a cheap
// model of your main provider. Server side: server/routes/speech.ts; pure rules: web/speech.ts.
import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { api, type SpeechCloudId, type SpeechPrefs, type SpeechStatus, type SpeechTestResult } from "./api.ts";
import { micErrorHere, Recorder } from "./voice.ts";
import { langLocale, useLang, useT } from "./i18n.ts";
import { SetAdvanced, SetGroup, SetRow, SetSwitch, SetTitle } from "./Settings.tsx";
import { Button as UiButton } from "./components/ui/button.tsx";
import { Badge, Button, Dialog, IconButton, InfoTip, Notice, Select, SkeletonRows, Switch, type SelectOption } from "./ui.tsx";
import { Input } from "./components/ui/input.tsx";
import { Embedded } from "./surface.tsx";
import { I } from "./icons.tsx";
import { Logo } from "./Logo.tsx";
import { record } from "./undo.ts";
import { Bars, VOICE_SETTING } from "./Voice.tsx";
import { downloadPercent, formatSize, speechLanguageChoices } from "./speech.ts";
import { langList, suggestLangs, type LangRow } from "./langsearch.ts";
import { DEFAULT_MIC, dropEntry, firstMic, loadOrder, mergeOrder, moveEntry, realInputs, saveOrder, type Mic } from "./mics.ts";

const GrokMark = () => (
  // design-lint: allow (the Grok brand mark, from lobehub/lobe-icons, MIT)
  <svg className="logo logo-grok" width="16" height="16" viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd" aria-hidden="true">
    <path d="M9.27 15.29l7.978-5.897c.391-.29.95-.177 1.137.272.98 2.369.542 5.215-1.41 7.169-1.951 1.954-4.667 2.382-7.149 1.406l-2.711 1.257c3.889 2.661 8.611 2.003 11.562-.953 2.341-2.344 3.066-5.539 2.388-8.42l.006.007c-.983-4.232.242-5.924 2.75-9.383.06-.082.12-.164.179-.248l-3.301 3.305v-.01L9.267 15.292M7.623 16.723c-2.792-2.67-2.31-6.801.071-9.184 1.761-1.763 4.647-2.483 7.166-1.425l2.705-1.25a7.808 7.808 0 00-1.829-1A8.975 8.975 0 005.984 5.83c-2.533 2.536-3.33 6.436-1.962 9.764 1.022 2.487-.653 4.246-2.34 6.022-.599.63-1.199 1.259-1.682 1.925l7.62-6.815" />
  </svg>
);
/** The cloud service Settings › Voice recommends: its free tier needs no card (Google AI Studio key). */
const RECOMMENDED_CLOUD: SpeechCloudId = "gemini";

const CLOUD_ICON: Record<SpeechCloudId, () => React.ReactNode> = {
  openai: () => <Logo kind="codex" />,
  openrouter: () => <Logo kind="openrouter" />,
  gemini: () => <Logo kind="antigravity" />,
  xai: () => <GrokMark />,
  elevenlabs: () => <img src="/connectors/elevenlabs.svg" width={16} height={16} alt="" />,
  custom: () => <I.server />,
};

/** The desktop app's calls for this computer (electron/preload.cjs): Apple Speech on a Mac, the microphone order. */
type AppleOnMac = { available: boolean; why: "mac-only" | "needs-macos-26" | "not-in-build" | null; locales: string[]; on: boolean };
type DesktopVoice = { appleSpeech?: () => Promise<AppleOnMac>; setAppleSpeech?: (on: boolean) => Promise<boolean>; appleSpeechTest?: (wav: ArrayBuffer) => Promise<SpeechTestResult>; setMics?: (order: string[]) => Promise<boolean> };
const desktop = (window as Window & { taskdeskApp?: DesktopVoice }).taskdeskApp;
const APPLE = "Apple Speech"; // i18n-ignore (a product name)

export function VoicePage({ flash, server, top }: { flash: (text: string) => void; server: boolean; /** the voice on/off switch, on top of the first block */ top?: ReactNode }) {
  const tr = useT();
  const [s, setS] = useState<SpeechStatus | null>(null);
  // Apple Speech on the Mac the desktop app runs on, while Taskdesk runs on a server (a Mac's own service offers it
  // itself, `s.apple`). Its choice is this Mac's own; every other device keeps the server's.
  const [mac, setMac] = useState<AppleOnMac | null>(null);
  const [askKey, setAskKey] = useState<SpeechCloudId | null>(null);
  const loadMac = useCallback(() => (server && desktop?.appleSpeech ? desktop.appleSpeech().then(setMac, () => setMac(null)) : Promise.resolve()), [server]);
  useEffect(() => void loadMac(), [loadMac]);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(
    () =>
      api
        .speechStatus()
        .then((x) => {
          setS(x);
          setError(null);
          return x;
        })
        .catch((e) => {
          setError((e as Error).message);
          return null;
        }),
    [],
  );
  useEffect(() => {
    void load();
  }, [load]);
  // While a model downloads, look every second.
  const busy = !!s?.models.some((m) => m.state === "downloading" || m.state === "verifying");
  useEffect(() => {
    if (!busy) return;
    const t = setInterval(() => void load(), 1000);
    return () => clearInterval(t);
  }, [busy, load]);
  // When a download ends the mic may show now (web/Voice.tsx asks again).
  const wasBusy = useRef(false);
  useEffect(() => {
    if (wasBusy.current && !busy) window.dispatchEvent(new Event(VOICE_SETTING));
    wasBusy.current = busy;
  }, [busy]);

  const current = useRef(s);
  current.current = s;
  const save = async (patch: Partial<SpeechPrefs>) => {
    // Undo (Z): the same keys back to what they were before this click.
    const before = current.current?.prefs;
    if (before) {
      const back = Object.fromEntries(Object.keys(patch).map((k) => [k, before[k as keyof SpeechPrefs]])) as Partial<SpeechPrefs>;
      record(tr("Changed the voice settings"), () => api.speechPrefs(back).then(() => load()));
    }
    try {
      await api.speechPrefs(patch);
      await load();
      window.dispatchEvent(new Event(VOICE_SETTING));
    } catch (e) {
      flash((e as Error).message);
    }
  };
  const useModel = async (id: string) => {
    const before = current.current?.prefs;
    if (before) record(tr("Changed the speech model"), () => api.speechPrefs({ engine: before.engine, model: before.model }).then(() => load()));
    try {
      await api.speechModel(id, "use");
      await load();
      window.dispatchEvent(new Event(VOICE_SETTING));
    } catch (e) {
      flash((e as Error).message);
    }
  };

  if (error && !s) return <Notice tone="danger">{error}</Notice>;
  if (!s)
    return (
      <>
        <SetTitle title={tr("Voice##settings section")} />
        <SetGroup>
          {top}
          <SkeletonRows rows={4} label={tr("Loading")} className="set-skel" />
        </SetGroup>
      </>
    );
  const p = s.prefs;
  const here = server ? tr("On this server") : tr("On this computer");
  // The local models worth offering: the catalog's three picks for your languages, the downloaded ones and the one in use.
  const ROLE = { recommended: tr("Recommended"), faster: tr("Faster"), accurate: tr("More accurate") } as const;
  const local = s.models
    .filter((m) => m.role || m.state === "installed" || m.active)
    .sort((a, b) => (a.role ? Object.keys(ROLE).indexOf(a.role) : 9) - (b.role ? Object.keys(ROLE).indexOf(b.role) : 9));
  const serverValue = p.engine === "cloud" && p.cloud ? `cloud:${p.cloud.provider}` : p.engine === "local" && p.model ? `local:${p.model}` : p.engine === "apple" || p.engine === "off" || p.engine === "auto" ? p.engine : "";
  const value = mac?.on ? "mac:apple" : serverValue;
  const MAC_WHY = { "needs-macos-26": tr("Needs macOS 26"), "not-in-build": tr("Not in this version of the desktop app yet"), "mac-only": "" } as const;
  const appleOptions: SelectOption[] = mac
    ? [
        { value: "h:mac", label: tr("On this Mac"), heading: true, disabled: true },
        {
          value: "mac:apple",
          label: mac.why ? (
            <span className="speech-opt">
              {APPLE}
              <span className="speech-opt-sub">{MAC_WHY[mac.why]}</span>
            </span>
          ) : (
            APPLE
          ),
          short: APPLE,
          icon: <I.laptop />,
          disabled: !mac.available,
        },
      ]
    : s.apple.available
      ? [{ value: "h:apple", label: tr("On this Mac"), heading: true, disabled: true }, { value: "apple", label: APPLE, icon: <I.laptop /> }]
      : [];
  // Automatic (the default) names what it uses now: a downloaded model, the server's whisper.cpp or a cloud key.
  const autoName = s.route.engine === "none" || s.route.engine === "off" ? "" : s.route.label;
  const autoOption: SelectOption[] =
    p.engine === "auto"
      ? [
          {
            value: "auto",
            label: autoName ? (
              <span className="speech-opt">
                {tr("Automatic")}
                <span className="speech-opt-sub">{autoName}</span>
              </span>
            ) : (
              tr("Automatic")
            ),
            short: autoName ? `${tr("Automatic")} · ${autoName}` : tr("Automatic"),
            icon: <I.mic />,
          },
        ]
      : [];
  const options: SelectOption[] = [
    ...autoOption,
    { value: "off", label: tr("Off"), icon: <I.micOff /> },
    ...appleOptions,
    ...(s.supported && local.length
      ? [
          { value: "h:local", label: here, heading: true, disabled: true },
          ...local.map((m) => ({
            value: `local:${m.id}`,
            label: (
              <span className="speech-opt">
                {m.name}
                <span className="speech-opt-sub">{[m.role && ROLE[m.role], formatSize(m.size)].filter(Boolean).join(" · ")}</span>
              </span>
            ),
            short: m.name,
            icon: server ? <I.server /> : <I.laptop />,
            disabled: m.state !== "installed" && !s.canDownload,
          })),
        ]
      : []),
    { value: "h:cloud", label: tr("Cloud · most accurate"), heading: true, disabled: true },
    ...s.cloud.map((c) => {
      const name = c.id === "xai" ? "Grok Voice Transcribe" : c.label; // i18n-ignore (a product name)
      // Gemini is the recommended cloud service: a personal Google account's key transcribes free, without a card.
      const label = c.id === RECOMMENDED_CLOUD ? (
        <span className="speech-opt">
          {name}
          <span className="speech-opt-sub">{tr("Recommended · free to start")}</span>
        </span>
      ) : (
        name
      );
      return { value: `cloud:${c.id}`, label, short: name, icon: CLOUD_ICON[c.id]() };
    }),
  ];
  const setOnMac = async (on: boolean) => {
    const was = !!mac?.on;
    record(tr("Changed the voice settings"), () => (desktop?.setAppleSpeech?.(was) ?? Promise.resolve()).then(() => loadMac()));
    await desktop?.setAppleSpeech?.(on);
    await loadMac();
  };
  const pick = (v: string) => {
    if (v === "mac:apple") return void setOnMac(true);
    if (v.startsWith("cloud:")) {
      const provider = v.slice(6) as SpeechCloudId;
      // A service without a key cannot transcribe: the key popup comes first, and the switch happens only once the key
      // works (Cancel keeps the earlier choice). A custom address may need no key, so it switches at once.
      const c = s.cloud.find((x) => x.id === provider);
      if (c && !c.hasKey && s.keysHere && provider !== "custom") return void setAskKey(provider);
      // Another choice: this Mac follows the server's again.
      if (mac?.on) void setOnMac(false);
      if (v === serverValue) return;
      return void save({ engine: "cloud", cloud: { provider, ...(p.cloud?.provider === provider ? { model: p.cloud.model, url: p.cloud.url } : {}) } });
    }
    // Another choice: this Mac follows the server's again.
    if (mac?.on) void setOnMac(false);
    if (v === serverValue) return;
    if (v.startsWith("local:")) return void useModel(v.slice(6));
    void save({ engine: v as SpeechPrefs["engine"] });
  };
  const loading = s.models.find((m) => m.active && (m.state === "downloading" || m.state === "verifying"));
  const failed = s.models.find((m) => m.active && m.error);
  const cloud = p.engine === "cloud" && p.cloud ? s.cloud.find((c) => c.id === p.cloud?.provider) : undefined;
  const askFor = askKey ? s.cloud.find((c) => c.id === askKey) : undefined;
  const sub = mac?.on
    ? s.route.engine === "off" || s.route.engine === "none"
      ? tr("This Mac turns your speech into text; the audio stays on it. Your other devices have no speech to text.")
      : tr("This Mac turns your speech into text; the audio stays on it. Your other devices use {name}.", { name: s.route.label })
    : loading
    ? loading.state === "verifying"
      ? tr("Checking {name}…", { name: loading.name })
      : tr("Downloading {name}… {p}%", { name: loading.name, p: downloadPercent(loading.downloaded ?? 0, loading.size) })
    : failed
      ? failed.error
      : s.route.slow && p.engine === "auto"
        ? server
          ? tr("Local speech to text is too slow on this server. Add a cloud key, or pick a faster model.")
          : tr("Local speech to text is too slow on this computer. Add a cloud key, or pick a faster model.")
        : tr("Where your speech is turned into text.");
  // The recommender: while no cloud service transcribes, the row says the cloud is more accurate and offers Gemini,
  // whose free tier needs no card (a Google AI Studio key of a personal Google account).
  const recommend = !mac?.on && s.route.engine !== "cloud" && s.cloud.some((c) => c.id === RECOMMENDED_CLOUD);
  const subShown = recommend ? (
    <>
      {sub}{" "}
      {tr("For the best transcripts, use a paid cloud service. Recommended: Gemini, free to start without a card.")}{" "}
      <UiButton type="button" variant="link" size="sm" className="link-btn speech-recommend" onClick={() => pick(`cloud:${RECOMMENDED_CLOUD}`)}>
        {tr("Use Gemini")}
      </UiButton>
    </>
  ) : (
    sub
  );

  const transcribe = (
    <>
      <SetRow label={tr("Speech service")} {...(mac?.on || loading || failed || (s.route.slow && p.engine === "auto") || recommend ? { status: subShown } : { tip: sub })}>
        <Select ariaLabel={tr("Speech service")} className="speech-engine" value={value} placeholder={tr("Not set")} options={options} onChange={pick} withIcon />
      </SetRow>
      {cloud && !mac?.on && <CloudRows s={s} p={p} cloud={cloud} save={save} reload={load} flash={flash} />}
      {askFor && (
        <KeyDialog
          cloud={askFor}
          url=""
          picking
          onClose={() => setAskKey(null)}
          onDone={async (text) => {
            setAskKey(null);
            if (mac?.on) await setOnMac(false);
            await save({ engine: "cloud", cloud: { provider: askFor.id } });
            await load();
            window.dispatchEvent(new Event(VOICE_SETTING));
            flash(text);
          }}
        />
      )}
      {(mac?.on || (s.route.engine !== "off" && s.route.engine !== "none")) && <TestRow onMac={!!mac?.on} cleanup={p.cleanup.on} />}
    </>
  );
  const everywhere = (
    <>
      <Languages s={s} save={save} />
    </>
  );
  // Rarely changed: what happens to a transcript after the speech is turned into text.
  const advanced = (
    <>
      <SetRow label={tr("Skip silence")}>
        <Toggle on={p.filterSilence} label={tr("Skip silence")} onChange={(on) => void save({ filterSilence: on })} />
      </SetRow>
      <SetRow label={tr("Remove filler words")}>
        <Toggle on={p.removeFillers} label={tr("Remove filler words")} onChange={(on) => void save({ removeFillers: on })} />
      </SetRow>
      <SetRow label={tr("Clean up transcripts")} sub={tr("Fixes punctuation and spoken corrections with a fast model. Only text, never audio.")}>
        <Toggle on={p.cleanup.on} label={tr("Clean up transcripts")} onChange={(on) => void save({ cleanup: { ...p.cleanup, on } })} />
      </SetRow>
      {p.cleanup.on && <CleanupModel s={s} p={p} save={save} />}
    </>
  );
  // One order on every device: where speech is turned into text and how, then the microphone of this device last.
  return (
    <div className="speech-page">
      <SetTitle title={tr("Voice##settings section")} />
      <SetGroup>
        {top}
        {transcribe}
        {everywhere}
      </SetGroup>
      <Microphones />
      <Dictionary p={p} save={save} />
      <Snippets p={p} save={save} />
      <SetAdvanced>{advanced}</SetAdvanced>
    </div>
  );
}

/** Settings › Voice › Microphone: this device's microphones in your order; voice input uses the first
 *  one that is connected (web/mics.ts; the desktop app's dictation gets the same order). */
const modelName = (m: string) => (/^(sonnet|haiku|opus)$/.test(m) ? m[0].toUpperCase() + m.slice(1) : m);

/** The clean-up's model: every quick model of the person's providers, the recommended one (a cheap model of the main
 *  provider) preselected; picking it again goes back to automatic. */
function CleanupModel({ s, p, save }: { s: SpeechStatus; p: SpeechPrefs; save: (patch: Partial<SpeechPrefs>) => Promise<unknown> | void }) {
  const tr = useT();
  const rec = s.cleanupDefault ?? null;
  const key = (m: { provider: string; model: string }) => `${m.provider}\u0000${m.model}`;
  const options: SelectOption[] = s.cleanupChoices.flatMap((c) => [
    { value: `h:${c.provider}`, label: c.name, heading: true },
    ...c.models.map((m) => {
      const isRec = !!rec && rec.provider === c.provider && rec.model === m;
      const icon = c.kind === "anthropic" ? <I.server /> : <Logo kind={c.kind} />;
      return { value: key({ provider: c.provider, model: m }), label: isRec ? tr("{model} (Recommended)", { model: modelName(m) }) : modelName(m), short: modelName(m), icon };
    }),
  ]);
  if (!s.cleanupChoices.length) return null;
  const current = p.cleanup.model ?? rec;
  return (
    // Part of the switch above: no line between them (web/css/voice.css).
    <div className="speech-sub-row">
      <SetRow label={tr("Clean-up model")} sub={tr("Recommended: a cheap, fast model of your main AI provider.")}>
        <Select
        withIcon
        ariaLabel={tr("Clean-up model")}
        value={current ? key(current) : ""}
        placeholder={tr("Not set")}
        options={options}
        onChange={(v) => {
          const [provider, model] = v.split("\u0000");
          const auto = !!rec && rec.provider === provider && rec.model === model;
          void save({ cleanup: { ...p.cleanup, model: auto ? null : { provider, model } } });
        }}
      />
      </SetRow>
    </div>
  );
}

function Microphones() {
  const tr = useT();
  const [devices, setDevices] = useState<Mic[] | null>(null);
  const [order, setOrder] = useState(() => loadOrder());
  // Drag to reorder, like a native list: the row follows the pointer, the others slide out of its way, and the order
  // changes on release. Pointer events (mouse, touch, pen) instead of HTML drag and drop (its ghost image and gap line
  // felt clunky). `dy`: how far the row moved; `h`: a row's height, the step for the target place.
  const [drag, setDrag] = useState<{ from: number; startY: number; dy: number; h: number } | null>(null);
  const refresh = useCallback(async () => {
    try {
      setDevices(((await navigator.mediaDevices?.enumerateDevices()) ?? []) as Mic[]);
    } catch {
      setDevices([]);
    }
  }, []);
  useEffect(() => {
    void refresh();
    navigator.mediaDevices?.addEventListener?.("devicechange", refresh);
    return () => navigator.mediaDevices?.removeEventListener?.("devicechange", refresh);
  }, [refresh]);
  if (!devices) return null;
  const list = mergeOrder(order, devices);
  const connected = new Set([DEFAULT_MIC, ...realInputs(devices).map((d) => d.label)]);
  const inUse = firstMic(list, devices).entry;
  // Without the microphone permission the browser names no microphone.
  const unnamed = devices.some((d) => d.kind === "audioinput" && !d.label);
  const change = (next: string[]) => {
    const before = order;
    record(tr("Changed the microphone order"), () => {
      saveOrder(before);
      setOrder(before);
      void desktop?.setMics?.(before);
    });
    saveOrder(next);
    setOrder(next);
    void desktop?.setMics?.(next);
  };
  const targetOf = (d: { from: number; dy: number; h: number }) => Math.max(0, Math.min(list.length - 1, d.from + Math.round(d.dy / d.h)));
  // Where each row is drawn while a row is dragged: the dragged one under the pointer, the ones it passed one step back.
  const shiftOf = (i: number): CSSProperties | undefined => {
    if (!drag) return undefined;
    if (i === drag.from) return { transform: `translateY(${Math.max(-drag.from * drag.h, Math.min((list.length - 1 - drag.from) * drag.h, drag.dy))}px)` };
    const to = targetOf(drag);
    if (drag.from < i && i <= to) return { transform: `translateY(${-drag.h}px)` };
    if (to <= i && i < drag.from) return { transform: `translateY(${drag.h}px)` };
    return undefined;
  };
  const allow = async () => {
    try {
      const st = await navigator.mediaDevices.getUserMedia({ audio: true });
      st.getTracks().forEach((t) => t.stop());
    } catch {}
    void refresh();
  };
  return (
    <SetGroup>
      <div className="speech-dict-head speech-mic-head">
        <span className="set-label">
          <span>{tr("Microphone")}</span>
          <InfoTip>{tr("Voice input uses the first connected microphone in this list.")}</InfoTip>
        </span>
        <Button size="sm" variant="ghost" onClick={() => void refresh()} aria-label={tr("Look for microphones again")} data-tip={tr("Look for microphones again")}>
          <I.refresh />
        </Button>
      </div>
      <ol className={drag ? "speech-mics sorting" : "speech-mics"}>
        {list.map((m, i) => (
          <li
            key={m}
            className={[connected.has(m) ? "" : "gone", drag?.from === i ? "dragging" : ""].filter(Boolean).join(" ")}
            style={shiftOf(i)}
            onPointerDown={(e) => {
              if (e.button !== 0 || (e.target as HTMLElement).closest("button")) return;
              e.currentTarget.setPointerCapture(e.pointerId);
              setDrag({ from: i, startY: e.clientY, dy: 0, h: e.currentTarget.getBoundingClientRect().height });
            }}
            onPointerMove={(e) => drag?.from === i && setDrag({ ...drag, dy: e.clientY - drag.startY })}
            onPointerUp={() => {
              if (drag?.from !== i) return;
              const to = targetOf(drag);
              setDrag(null);
              if (to !== drag.from) change(dropEntry(list, drag.from, to > drag.from ? to + 1 : to));
            }}
            onPointerCancel={() => setDrag(null)}
          >
            <span className="speech-mic-n">{i + 1}</span>
            <span className="speech-mic-name">
              <span className="speech-mic-label">{m === DEFAULT_MIC ? tr("System default") : m}</span>
              {m === inUse && <Badge tone="ok" size="sm">{tr("In use")}</Badge>}
              {!connected.has(m) && <Badge size="sm">{tr("Not connected")}</Badge>}
            </span>
            <span className="speech-mic-grip" aria-hidden="true" data-tip={tr("Drag to change the order")}>
              <I.grip />
            </span>
            <IconButton size="xs" className="speech-mic-btn" disabled={i === 0} label={tr("Move up")} onClick={() => change(moveEntry(list, i, -1))}>
              <I.arrowUp />
            </IconButton>
            <IconButton size="xs" className="speech-mic-btn down" disabled={i === list.length - 1} label={tr("Move down")} onClick={() => change(moveEntry(list, i, 1))}>
              <I.arrowUp />
            </IconButton>
            {m === DEFAULT_MIC ? (
              <span className="speech-mic-btn-space" />
            ) : (
              <IconButton size="xs" className="speech-mic-btn" label={tr("Remove {name}", { name: m })} onClick={() => change(list.filter((x) => x !== m))}>
                <I.close />
              </IconButton>
            )}
          </li>
        ))}
      </ol>
      {unnamed && (
        <div className="speech-mic-allow">
          <Button size="sm" variant="ghost" onClick={() => void allow()}>
            {tr("Allow the microphone to list them by name")}
          </Button>
        </div>
      )}
    </SetGroup>
  );
}

/** A switch on the right of a row with a description (SetSwitch has no description line). */
function Toggle({ on, label, onChange }: { on: boolean; label: string; onChange: (on: boolean) => void }) {
  return <Switch aria-label={label} checked={on} onCheckedChange={onChange} />;
}

function CloudRows({ s, p, cloud, save, reload, flash }: { s: SpeechStatus; p: SpeechPrefs; cloud: SpeechStatus["cloud"][number]; save: (patch: Partial<SpeechPrefs>) => Promise<void>; reload: () => Promise<unknown>; flash: (t: string) => void }) {
  const tr = useT();
  const [url, setUrl] = useState(p.cloud?.url ?? "");
  const [open, setOpen] = useState(false);
  const label = tr("{name} key", { name: cloud.label });
  return (
    <>
      {cloud.id === "custom" && (
        <SetRow label={tr("Address")} sub={tr("An OpenAI-compatible speech-to-text server, e.g. http://localhost:8000/v1")}>
          <Input className="set-input" value={url} placeholder="http://localhost:8000/v1" onChange={(e) => setUrl(e.target.value)} onBlur={() => url !== (p.cloud?.url ?? "") && void save({ cloud: { provider: cloud.id, url } })} aria-label={tr("Address")} />
        </SetRow>
      )}
      {cloud.id === "gemini" && (
        <SetRow label={tr("Free tier")} sub={tr("A key from Google AI Studio (aistudio.google.com) of a personal Google account transcribes free, without a card (work accounts often need billing). Google may use free-tier audio to improve its products; with billing it does not.")} />
      )}
      {s.keysHere ? (
        <SetRow label={label} status={cloud.hasKey ? tr("Saved and checked.") : undefined} tip={cloud.hasKey ? undefined : cloud.id === "custom" ? tr("Only if your server needs one.") : tr("Needed to transcribe with {name}.", { name: cloud.label })}>
          <span className="speech-key-state">
            {cloud.hasKey ? <Badge tone="ok" size="sm">{tr("Saved")}</Badge> : <Badge size="sm">{tr("Not set")}</Badge>}
            <Button size="sm" onClick={() => setOpen(true)}>
              {cloud.hasKey ? tr("Change key…") : tr("Add key…")}
            </Button>
          </span>
        </SetRow>
      ) : (
        <SetRow label={label} status={cloud.hasKey ? tr("Saved") : undefined} tip={cloud.hasKey ? undefined : tr("On this server the key goes into /etc/taskdesk/env as TASKDESK_SECRET_{name}", { name: cloud.key })}>
          {!cloud.hasKey && <KeyPageLink id={cloud.id} name={cloud.label} />}
        </SetRow>
      )}
      {open && (
        <KeyDialog
          cloud={cloud}
          url={url}
          onClose={() => setOpen(false)}
          onDone={async (text) => {
            setOpen(false);
            await reload();
            window.dispatchEvent(new Event(VOICE_SETTING));
            flash(text);
          }}
        />
      )}
    </>
  );
}

/** Add, change or remove a cloud speech key. The server tries the key with one second of quiet audio before it keeps it
 *  (POST /api/speech/key answers 422 with the reason), so a key that is saved is a key that works. */
/** Where each provider makes an API key (the key dialog links there). */
const KEY_PAGES: Partial<Record<SpeechCloudId, string>> = {
  openai: "https://platform.openai.com/api-keys",
  openrouter: "https://openrouter.ai/settings/keys",
  gemini: "https://aistudio.google.com/app/apikey",
  xai: "https://console.x.ai/",
  elevenlabs: "https://elevenlabs.io/app/settings/api-keys",
};

/** "<provider> API keys · <site>": opens the provider's API key page (none for a custom endpoint). */
function KeyPageLink({ id, name }: { id: SpeechCloudId; name: string }) {
  const tr = useT();
  const page = KEY_PAGES[id];
  if (!page) return null;
  return (
    <a className="speech-key-link" href={page} target="_blank" rel="noreferrer">
      {tr("{name} API keys", { name })} · {new URL(page).host}
      <I.external />
    </a>
  );
}

function KeyDialog({ cloud, url, picking = false, onClose, onDone }: { cloud: SpeechStatus["cloud"][number]; url: string; picking?: boolean; onClose: () => void; onDone: (text: string) => Promise<void> }) {
  const tr = useT();
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState<"" | "check" | "remove">("");
  const [error, setError] = useState("");
  const run = async (value: string) => {
    setBusy(value ? "check" : "remove");
    setError("");
    try {
      await api.speechKey(cloud.id, value, cloud.id === "custom" ? url : undefined);
      await onDone(!value ? tr("{name} key removed.", { name: cloud.label }) : picking ? tr("{name} key works. Speech is now transcribed with {name}.", { name: cloud.label }) : tr("{name} key works and is saved.", { name: cloud.label }));
    } catch (e) {
      setError((e as Error).message);
      setBusy("");
    }
  };
  return (
    // A popup over the page: inside Settings dialogs render inline (Embedded), this one floats like any other.
    <Embedded.Provider value={false}>
      <Dialog
        className="speech-key-dialog"
        onClose={() => !busy && onClose()}
        onKeyDown={(e) => {
          if (e.key === "Escape" && !busy) {
            e.stopPropagation();
            onClose();
          }
        }}
      >
      <form
        className="speech-key-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (key.trim() && !busy) void run(key.trim());
        }}
      >
        <h2>{cloud.hasKey ? tr("Change {name} key", { name: cloud.label }) : tr("Add {name} key", { name: cloud.label })}</h2>
        <p className="dialog-lede">{picking ? tr("{name} needs your API key. Taskdesk tries it with one second of quiet audio and switches to {name} only when {name} takes it.", { name: cloud.label }) : tr("Taskdesk tries the key with one second of quiet audio and saves it only when {name} takes it.", { name: cloud.label })}</p>
        <KeyPageLink id={cloud.id} name={cloud.label} />
        <Input
          className="set-input speech-key-input"
          type="password"
          autoComplete="off"
          spellCheck={false}
          autoFocus
          value={key}
          disabled={!!busy}
          placeholder={cloud.hasKey ? tr("New key") : tr("Paste your {name} key", { name: cloud.label })}
          onChange={(e) => (setKey(e.target.value), setError(""))}
          aria-label={tr("{name} key", { name: cloud.label })}
        />
        {error && (
          <Notice tone="danger" inline>
            {error}
          </Notice>
        )}
        <div className="dialog-bar">
          {cloud.hasKey && (
            <Button busy={busy === "remove"} variant="ghost" size="sm" disabled={!!busy} onClick={() => void run("")}>
              {busy === "remove" ? tr("Removing…") : tr("Remove key")}
            </Button>
          )}
          <span style={{ flex: 1 }} />
          <Button size="sm" variant="ghost" disabled={!!busy} onClick={onClose} kbd="esc">
            {tr("Cancel")}
          </Button>
          <Button type="submit" size="sm" variant="primary" disabled={!key.trim() || (!!busy && busy !== "check")} busy={busy === "check"} kbd="↵">
            {busy === "check" ? tr("Checking…") : picking ? tr("Check and use") : tr("Check and save")}
          </Button>
        </div>
      </form>
      </Dialog>
    </Embedded.Provider>
  );
}

/** Test: record a few words and see what the engine and the clean-up make of them, and how long each took. On a Mac
 *  with Apple Speech on, the desktop app does it (electron/dictation.cjs `appleTest`), else the server. */
function TestRow({ onMac, cleanup }: { onMac: boolean; cleanup: boolean }) {
  const tr = useT();
  const [state, setState] = useState<"idle" | "recording" | "working">("idle");
  // The live waveform while recording: one bar per level report (about every 80 ms), and the time.
  const [levels, setLevels] = useState<number[]>([]);
  const [started, setStarted] = useState(0);
  const [now, setNow] = useState(0);
  useEffect(() => {
    if (state === "idle") return;
    const t = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(t);
  }, [state]);
  const [result, setResult] = useState<SpeechTestResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const rec = useRef<Recorder | null>(null);
  useEffect(() => () => rec.current?.cancel(), []);
  const start = async () => {
    if (rec.current) return;
    setResult(null);
    setError(null);
    setLevels([]);
    const r = new Recorder((l) => setLevels((x) => [...x.slice(-71), l]));
    // Before the mic opens: leaving the page cancels it then too.
    rec.current = r;
    try {
      await r.start();
    } catch (e) {
      rec.current = null;
      return setError(micErrorHere(e, tr));
    }
    setStarted(Date.now());
    setNow(Date.now());
    setState("recording");
  };
  const stop = async () => {
    const r = rec.current;
    rec.current = null;
    if (!r) return;
    setState("working");
    setStarted(Date.now());
    try {
      const { wav, heard } = await r.stop();
      if (!heard) throw new Error(tr("Nothing heard. Speak a little louder or check the microphone."));
      setResult(onMac && desktop?.appleSpeechTest ? await desktop.appleSpeechTest(await wav.arrayBuffer()) : await api.speechTest(wav));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setState("idle");
      setLevels([]);
    }
  };
  const secs = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
  const changed = !!result && cleanup && result.text.trim() !== result.raw.trim();
  return (
    <div className="speech-test">
      <SetRow
        label={tr("Test dictation")}
        status={
          state === "recording"
            ? tr("Speak now, then press Stop.")
            : state === "working" && onMac && now - started > 6000
              ? tr("The first time in a language, this Mac downloads Apple's speech model. This can take a minute.")
              : undefined
        }
      >
        {state === "recording" ? (
          <span className="speech-test-rec" role="status" aria-label={tr("Recording")}>
            <span className="voice-dot" />
            <span className="speech-test-clock">{Math.floor((now - started) / 1000)} s</span>
            <Bars levels={levels} />
            <Button size="sm" onClick={() => void stop()}>
              {tr("Stop")}
            </Button>
          </span>
        ) : (
          <Button size="sm" busy={state === "working"} icon={<I.mic />} onClick={() => void start()}>
            {state === "working" ? tr("Transcribing…") : tr("Record")}
          </Button>
        )}
      </SetRow>
      {error && <p className="speech-test-out speech-test-error">{error}</p>}
      {result && (
        <div className="speech-test-out">
          <p className="speech-test-text">{result.text || result.raw || tr("(no text)")}</p>
          {changed && (
            <p className="speech-test-raw">
              {tr("Before the clean-up:")} {result.raw}
            </p>
          )}
          <p className="speech-test-meta">
            {[result.engine, result.language, tr("{s} to text", { s: secs(result.ms) }), cleanup && result.raw ? tr("{s} clean-up", { s: secs(result.cleanupMs) }) : ""].filter(Boolean).join(" · ")}
          </p>
        </div>
      )}
    </div>
  );
}

/** The languages you speak. None picked: only the app's language. One: always transcribed as that language. Several:
 *  the engine detects which of them you speak. */
function Languages({ s, save }: { s: SpeechStatus; save: (patch: Partial<SpeechPrefs>) => Promise<void> }) {
  const tr = useT();
  const [lang] = useLang();
  const names = new Intl.DisplayNames([langLocale(lang)], { type: "language" });
  const nameOf = (code: string) => {
    try {
      return names.of(code) ?? code;
    } catch {
      return code;
    }
  };
  const app = s.appLanguage ?? lang;
  const mine = s.prefs.languages.length ? s.prefs.languages : [app];
  const setLanguages = (next: string[]) => void save({ languages: next.length === 1 && next[0] === app ? [] : next, language: "auto" });
  const offered = speechLanguageChoices(s.models, mine);
  const sub =
    mine.length === 1
      ? tr("Always transcribed as {lang}. Add a language if you also speak another one.", { lang: nameOf(mine[0]) })
      : tr("Taskdesk detects which of these languages you speak.");
  return (
    <div className="speech-langs">
      <SetRow label={tr("Languages")} sub={sub}>
        <LanguageAdd offered={offered} added={mine} nameOf={nameOf} add={(code) => setLanguages([...mine, code])} />
      </SetRow>
      <div className="speech-words">
        {mine.map((code) => (
          <span className="speech-word" key={code}>
            {nameOf(code)}
            {mine.length > 1 && (
              <IconButton size="xs" className="speech-word-x" label={tr("Remove {name}", { name: nameOf(code) })} onClick={() => setLanguages(mine.filter((x) => x !== code))}>
                <I.close />
              </IconButton>
            )}
          </span>
        ))}
      </div>
    </div>
  );
}

/** "Add a language": a button that opens a small card with a search field. Empty, it lists suggestions (the
 *  browser's languages, then the most spoken ones) and below them every language A–Z; typing finds a language by
 *  its name here, its own name ("Deutsch") or its code, without accents. ↑ ↓ move, ↵ adds, Esc closes. */
function LanguageAdd({ offered, added, nameOf, add }: { offered: string[]; /** already yours: found by the search too, shown as Added */ added: string[]; nameOf: (code: string) => string; add: (code: string) => void }) {
  const tr = useT();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [hi, setHi] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const rows: LangRow[] = [...offered, ...added.filter((c) => !offered.includes(c))].map((code) => {
    let native = "";
    try {
      native = new Intl.DisplayNames([code], { type: "language" }).of(code) ?? "";
    } catch {
      /* an unknown code: no own name */
    }
    return { code, name: nameOf(code), native: native && native !== code ? native : "" };
  });
  const { suggested, rest } = langList(query.trim() ? rows : rows.filter((r) => !added.includes(r.code)), query, suggestLangs(offered, navigator.languages ?? []));
  const flat = [...suggested, ...rest];
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener("mousedown", away);
    return () => document.removeEventListener("mousedown", away);
  }, [open]);
  useEffect(() => {
    list.current?.querySelector(".hi")?.scrollIntoView({ block: "nearest" });
  }, [hi, open]);
  const close = () => {
    setOpen(false);
    setQuery("");
    setHi(0);
  };
  const pick = (r?: LangRow) => {
    if (!r || added.includes(r.code)) return;
    add(r.code);
    close();
  };
  const onKey = (e: React.KeyboardEvent) => {
    e.stopPropagation();
    if (e.key === "Escape") { e.preventDefault(); close(); }
    else if (e.key === "ArrowDown") { e.preventDefault(); setHi((h) => Math.min(h + 1, flat.length - 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setHi((h) => Math.max(h - 1, 0)); }
    else if (e.key === "Enter") { e.preventDefault(); pick(flat[hi]); }
  };
  const row = (r: LangRow, i: number) => (
    <div key={r.code} role="option" aria-selected={i === hi} aria-disabled={added.includes(r.code) || undefined} className={`lang-opt ${i === hi ? "hi" : ""} ${added.includes(r.code) ? "added" : ""}`} onMouseEnter={() => setHi(i)} onMouseDown={(e) => { e.preventDefault(); pick(r); }}>
      <span className="lang-name">{r.name}</span>
      {added.includes(r.code) ? (
        <span className="lang-native">
          <I.check /> {tr("Added")}
        </span>
      ) : (
        r.native && r.native.toLowerCase() !== r.name.toLowerCase() && <span className="lang-native">{r.native}</span>
      )}
    </div>
  );
  return (
    <div ref={box} className="lang-add">
      <Button size="sm" onClick={() => (open ? close() : setOpen(true))} aria-expanded={open}>
        <I.plus />
        {tr("Add a language")}
      </Button>
      {open && (
        <div className="lang-pop">
          <div className="lang-search">
            <I.search />
            <input autoFocus value={query} placeholder={tr("Search languages")} aria-label={tr("Search languages")} role="combobox" aria-expanded="true" onChange={(e) => { setQuery(e.target.value); setHi(0); }} onKeyDown={onKey} />
          </div>
          <div ref={list} className="lang-list" role="listbox" aria-label={tr("Languages")}>
            {suggested.length > 0 && <div className="lang-head">{tr("Suggested")}</div>}
            {suggested.map((r, i) => row(r, i))}
            {suggested.length > 0 && rest.length > 0 && <div className="lang-head">{tr("All languages")}</div>}
            {rest.map((r, i) => row(r, i + suggested.length))}
            {flat.length === 0 && <div className="lang-empty">{tr("No language matches “{q}”.", { q: query.trim() })}</div>}
          </div>
        </div>
      )}
    </div>
  );
}

function Dictionary({ p, save }: { p: SpeechPrefs; save: (patch: Partial<SpeechPrefs>) => Promise<void> }) {
  const tr = useT();
  const [term, setTerm] = useState("");
  const add = () => {
    const t = term.trim();
    if (!t) return setTerm("");
    const existing = p.words.find((w) => w.term.toLowerCase() === t.toLowerCase());
    if (existing && !existing.learned && existing.term === t) return setTerm("");
    setTerm("");
    const rest = p.words.filter((w) => w.term.toLowerCase() !== t.toLowerCase());
    void save({ words: [...rest, { term: t, aliases: existing?.aliases ?? [] }] });
  };
  return (
    <SetGroup>
      <div className="speech-dict-head">
        <span className="set-label">
          <span>{tr("Your dictionary")}</span>
          <InfoTip>{tr("Names and terms to spell your way; words you correct after dictating are added automatically.")}</InfoTip>
        </span>
      </div>
      <form
        className="speech-dict-add"
        onSubmit={(e) => {
          e.preventDefault();
          add();
        }}
      >
        <Input className="set-input" value={term} placeholder={tr("Add a word or name")} aria-label={tr("Add a word or name")} onChange={(e) => setTerm(e.target.value)} />
        <Button type="submit" size="sm" disabled={!term.trim()}>
          {tr("Add")}
        </Button>
      </form>
      {p.words.length > 0 && (
        <div className="speech-words">
          {p.words.map((w) => (
            <span className="speech-word" key={w.term} data-tip={w.learned ? tr("Learned from a correction") : undefined}>
              {w.term}
              {w.learned && <span className="speech-word-learned" aria-label={tr("Learned from a correction")}>·</span>}
              <IconButton size="xs" className="speech-word-x" label={tr("Remove {name}", { name: w.term })} onClick={() => void save({ words: p.words.filter((x) => x.term !== w.term) })}>
                <I.close />
              </IconButton>
            </span>
          ))}
        </div>
      )}
    </SetGroup>
  );
}

function Snippets({ p, save }: { p: SpeechPrefs; save: (patch: Partial<SpeechPrefs>) => Promise<void> }) {
  const tr = useT();
  const [cue, setCue] = useState("");
  const [text, setText] = useState("");
  const snippets = p.snippets ?? [];
  const add = () => {
    const c = cue.replace(/\s+/g, " ").trim();
    const t = text.trim();
    if (c.length < 2 || !t) return;
    setCue("");
    setText("");
    const next = [...snippets.filter((s) => s.cue.toLowerCase() !== c.toLowerCase()), { cue: c, text: t }].sort((a, b) => a.cue.localeCompare(b.cue));
    void save({ snippets: next });
  };
  return (
    <SetGroup>
      <div className="speech-dict-head">
        <span className="set-label">
          <span>{tr("Your snippets")}</span>
          <InfoTip>{tr("Say the cue while dictating and its text goes in instead; a dictation of only the cue becomes the whole text.")}</InfoTip>
        </span>
      </div>
      {snippets.map((s) => (
        <SetRow key={s.cue} label={s.cue} status={s.text.length > 80 ? `${s.text.slice(0, 80)}…` : s.text}>
          <IconButton size="xs" className="speech-word-x" label={tr("Remove {name}", { name: s.cue })} onClick={() => void save({ snippets: snippets.filter((x) => x.cue !== s.cue) })}>
            <I.close />
          </IconButton>
        </SetRow>
      ))}
      <form
        className="speech-snippet-add"
        onSubmit={(e) => {
          e.preventDefault();
          add();
        }}
      >
        <Input className="set-input speech-snippet-cue" value={cue} placeholder={tr("Cue, e.g. my calendar link")} aria-label={tr("Cue")} onChange={(e) => setCue(e.target.value)} />
        <Input className="set-input speech-snippet-text" value={text} placeholder={tr("Text")} aria-label={tr("Text")} onChange={(e) => setText(e.target.value)} />
        <Button type="submit" size="sm" disabled={cue.trim().length < 2 || !text.trim()}>
          {tr("Add")}
        </Button>
      </form>
    </SetGroup>
  );
}
