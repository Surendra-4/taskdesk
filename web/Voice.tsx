// Dictation in the reply box and the new-task box: the mic records, the text comes into the box to edit (voicetext.ts),
// and Send while recording or transcribing sends the text once it is ready. Older voice messages show as a voice bubble
// ("Transcribing…", then the text). See web/voice.ts, web/voicetext.ts and server/voice.ts.
import { useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { api, type VoiceMeta } from "./api.ts";
import { watchDictationEdits } from "./dictlearn.ts";
import { I } from "./icons.tsx";
import { Button, IconButton } from "./ui/parts.tsx";
import { askSpeechAgain, clock, micErrorHere, Recorder, voiceBubble, type Recording } from "./voice.ts";
import { clearError, dropWorking, errorOf, insertAt, previewOf, showBox, watch as watchDictation, working } from "./voicetext.ts";
import { getLang, translate, useT } from "./i18n.ts";

/** Speech to text for this person: works (`ready`), not set up anywhere yet (`setup`: the mic leads to Settings › Voice),
 *  or voice input turned off (`off`: no mic). Apple Speech in the desktop app on a Mac counts as ready even when the
 *  service has no speech to text. */
type SpeechState = "ready" | "setup" | "off";
let speech: Promise<SpeechState> | null = null;
/** The last answer, so a box that opens again shows the mic at once (no pop-in). */
let speechOk = false;
let speechState: SpeechState = "off";
type DesktopApple = {
  appleSpeech?: () => Promise<{ on: boolean }>;
  appleSpeechLiveStart?: () => Promise<{ id: number } | null>;
  appleSpeechLiveChunk?: (id: number, pcm: ArrayBuffer) => void;
  appleSpeechLiveStop?: (id?: number) => Promise<boolean>;
  onAppleSpeechLive?: (cb: (d: { id: number; text: string }) => void) => () => void;
};
const desktopApple = () => (window as Window & { taskdeskApp?: DesktopApple }).taskdeskApp;
const appleOn = () => {
  const d = desktopApple();
  return d?.appleSpeech ? d.appleSpeech().then((x) => !!x?.on, () => false) : Promise.resolve(false);
};
async function askSpeech(): Promise<SpeechState> {
  const s = await api.speech();
  if (s.off) return "off";
  if (s.installed || (await appleOn())) return "ready";
  return "setup";
}
/** When the service was last asked (askSpeechAgain). */
let speechAt = 0;
/** Sent when the person turns voice input on or off. */
export const VOICE_SETTING = "taskdesk:voice-setting";
/** Whether voice messages can work here: a microphone in this browser and speech to text on the service.
 *  Asked once per page load, and again when it may have changed: the voice switch, a reconnect to the service (an
 *  install restarts it) and the window coming back (focus, visible again; askSpeechAgain), so the mic shows up after
 *  dictation was set up without a reload. */
function useVoiceAvailable(): SpeechState {
  const [state, setState] = useState<SpeechState>(() => (Recorder.supported() ? speechState : "off"));
  useEffect(() => {
    if (!Recorder.supported()) return;
    let live = true;
    const check = () => {
      if (!speech) {
        speechAt = Date.now();
        speech = askSpeech().then(
          (v) => {
            speechState = v;
            speechOk = v === "ready";
            return v;
          },
          () => speechState,
        );
      }
      void speech.then((v) => live && setState(v));
    };
    const again = () => {
      // Several boxes hear the same event: one request for all of them.
      if (Date.now() - speechAt > 1000) speech = null;
      check();
    };
    // The window came back: ask again unless it was asked a moment ago (several boxes share one answer).
    const back = () => {
      if (document.visibilityState === "hidden" || !askSpeechAgain(speechAt, Date.now(), speechOk)) return;
      again();
    };
    check();
    window.addEventListener(VOICE_SETTING, again);
    window.addEventListener("taskdesk:connected", again);
    window.addEventListener("focus", back);
    document.addEventListener("visibilitychange", back);
    return () => {
      live = false;
      window.removeEventListener(VOICE_SETTING, again);
      window.removeEventListener("taskdesk:connected", again);
      window.removeEventListener("focus", back);
      document.removeEventListener("visibilitychange", back);
    };
  }, []);
  return state;
}

export type Voice = {
  available: boolean;
  /** Speech to text is not set up yet: the mic leads to Settings › Voice. */
  setup: boolean;
  recording: boolean;
  started: number;
  levels: number[];
  /** Live on-device Apple Speech partial transcription while recording (grey preview in the box). */
  live: string;
  error: string | null;
  start: () => Promise<void>;
  /** Stops and gives the recording; null when nothing was said (nothing to send). */
  stop: () => Promise<Recording | null>;
  cancel: () => void;
  toggle: () => void;
};

/** The recorder of one box. `onToggleStop`: what the key or the mic does when it stops a recording (send it). */
export function useVoice(onToggleStop: (r: Recording | null) => void): Voice {
  const speechNow = useVoiceAvailable();
  const available = speechNow === "ready";
  const rec = useRef<Recorder | null>(null);
  const [recording, setRecording] = useState(false);
  const [levels, setLevels] = useState<number[]>([]);
  const [live, setLive] = useState("");
  const liveRef = useRef("");
  const liveIdRef = useRef<number | null>(null);
  const liveGenRef = useRef(0);
  const liveBufRef = useRef<ArrayBuffer[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [started, setStarted] = useState(0);
  const stopRef = useRef(onToggleStop);
  stopRef.current = onToggleStop;

  useEffect(() => {
    const d = desktopApple();
    if (!d?.onAppleSpeechLive) return;
    return d.onAppleSpeechLive(({ id, text }) => {
      if (liveIdRef.current !== id) return;
      liveRef.current = text;
      setLive(text);
    });
  }, []);

  const stopLive = useCallback(async () => {
    liveGenRef.current += 1;
    const id = liveIdRef.current;
    liveIdRef.current = null;
    liveBufRef.current = [];
    if (id != null) await desktopApple()?.appleSpeechLiveStop?.(id).catch(() => {});
  }, []);

  const start = useCallback(async () => {
    if (rec.current) return;
    setError(null);
    setLevels([]);
    liveRef.current = "";
    setLive("");
    liveBufRef.current = [];
    const d = desktopApple();
    const canLive = !!(d?.appleSpeechLiveStart && d.appleSpeechLiveChunk && d.appleSpeechLiveStop);
    const r = new Recorder(
      (l) => setLevels((all) => [...all.slice(-119), l]),
      canLive
        ? (pcm) => {
            if (liveIdRef.current != null) d.appleSpeechLiveChunk!(liveIdRef.current, pcm);
            else if (liveBufRef.current.length < 30) liveBufRef.current.push(pcm);
          }
        : undefined,
    );
    rec.current = r;
    try {
      await r.start();
      // Cancelled or stopped while the mic opened: the recorder closed it again.
      if (rec.current !== r) return;
      setStarted(r.started);
      setRecording(true);
      if (canLive) {
        const gen = ++liveGenRef.current;
        void d.appleSpeechLiveStart!()
          .then((res) => {
            if (!res) return;
            if (liveGenRef.current !== gen || !rec.current) {
              void d.appleSpeechLiveStop?.(res.id).catch(() => {});
              return;
            }
            liveIdRef.current = res.id;
            for (const buf of liveBufRef.current) d.appleSpeechLiveChunk!(res.id, buf);
            liveBufRef.current = [];
          })
          .catch(() => {});
      }
    } catch (e) {
      r.cancel();
      if (rec.current !== r) return;
      rec.current = null;
      void stopLive();
      setError(micErrorHere(e, (s) => translate(getLang(), s)));
    }
  }, [stopLive]);
  const stop = useCallback(async () => {
    const r = rec.current;
    rec.current = null;
    setRecording(false);
    const heardLive = liveRef.current.trim();
    liveRef.current = "";
    setLive("");
    // Stop the mic and queue this recording now, even if its live recognizer is slow to exit.
    const liveStopped = stopLive();
    if (!r) return null;
    const out = await r.stop();
    if (!out.heard && !heardLive) return null;
    return out.seconds >= 0.5 ? { ...out, live: heardLive || undefined, liveStopped } : null;
  }, [stopLive]);
  const cancel = useCallback(() => {
    rec.current?.cancel();
    rec.current = null;
    setRecording(false);
    liveRef.current = "";
    setLive("");
    void stopLive();
  }, [stopLive]);
  const toggle = useCallback(() => {
    if (rec.current) void stop().then((r) => stopRef.current(r));
    else void start();
  }, [start, stop]);
  // A recording never outlives its box.
  useEffect(
    () => () => {
      rec.current?.cancel();
      void stopLive();
    },
    [stopLive],
  );
  return { available, setup: speechNow === "setup", recording, started, levels, live, error, start, stop, cancel, toggle };
}

/** ⌃⌥R in a box: start a voice message, again: send it. */
export const isVoiceKey = (e: { ctrlKey: boolean; altKey: boolean; metaKey: boolean; code: string }) => e.ctrlKey && e.altKey && !e.metaKey && e.code === "KeyR";

/** ⌃⌥T in a task: transcribe its newest failed voice message again (Chat.tsx). */
export const isVoiceRetryKey = (e: { ctrlKey: boolean; altKey: boolean; metaKey: boolean; code: string }) => e.ctrlKey && e.altKey && !e.metaKey && e.code === "KeyT";
/** ⌘K "Transcribe the voice message again". */
export const VOICE_RETRY = "taskdesk:voice-retry";
/** ⌃⌥X in a task: cancel the transcription of its newest voice message still transcribing (Chat.tsx, #1238). */
export const isVoiceCancelKey = (e: { ctrlKey: boolean; altKey: boolean; metaKey: boolean; code: string }) => e.ctrlKey && e.altKey && !e.metaKey && e.code === "KeyX";
/** ⌘K "Cancel the transcription". */
export const VOICE_CANCEL = "taskdesk:voice-cancel";

/** The mic in the box's bar: starts a voice message. */
export function VoiceMic({ voice }: { voice: Voice }) {
  const tr = useT();
  if (voice.setup && !voice.recording)
    return (
      <IconButton
        size="sm"
        className="voice-mic voice-setup"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => (location.hash = "#/settings/voice")}
        tip={tr("Speech to text is not set up: Apple Speech on your Mac or iPhone, a cloud key (Gemini is free to start) or a model that fits this computer · Settings › Voice")}
        label={tr("Set up speech to text")}
      >
        <I.mic />
      </IconButton>
    );
  if (!voice.available || voice.recording) return null;
  return (
    <IconButton
      size="sm"
      className="voice-mic"
      data-hint="voice"
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => void voice.start()}
      tip={voice.error ?? tr("Dictate: talk, the text comes into the box to edit · ⌃⌥R")}
      label={tr("Dictate")}
    >
      <I.mic />
    </IconButton>
  );
}

/** The mic's problem as a visible line under the box ("No microphone found …", #1180, #1343): every box with a
 *  `VoiceMic` shows it, not only the mic's tooltip. */
export function VoiceError({ voice }: { voice: Voice }) {
  if (!voice.error || voice.recording) return null;
  return <div className="voice-error" role="alert">{voice.error}</div>;
}

/** The pill in the box's bottom row while recording, in place of the send button: × deletes the recording, the time,
 *  the live waveform, and ✓ stops it: the speech is transcribed and cleaned up and comes into the box to edit. */
export function VoiceBar({ voice }: { voice: Voice }) {
  const tr = useT();
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(t);
  }, []);
  const s = Math.max(0, (now - voice.started) / 1000);
  return (
    <div className="voice-bar voice-pill" role="status" aria-label={tr("Dictating")}>
      <IconButton size="sm" className="voice-bin" onMouseDown={(e) => e.preventDefault()} onClick={voice.cancel} tip={tr("Delete the recording · esc")} label={tr("Delete the recording")}>
        <I.close />
      </IconButton>
      <span className="voice-dot" />
      <span className="voice-clock">{clock(s)}</span>
      <Bars levels={voice.levels} />
      <button type="button" className="send voice-done" onMouseDown={(e) => e.preventDefault()} onClick={voice.toggle} data-tip={tr("Done: the text comes into the box to edit · ↵")} aria-label={tr("Stop and put the text in the box")}>{/* design-lint: allow the composer's round send knob, as in Chat.tsx */}
        <I.check />
      </button>
    </div>
  );
}

/** The live waveform of a recording (the reply box's recording bar, Settings › Voice › Test). */
export function Bars({ levels }: { levels: number[] }) {
  const shown = levels.slice(-72);
  return (
    <span className="voice-wave" aria-hidden="true">
      {shown.map((l, i) => (
        <i key={levels.length - shown.length + i} style={{ height: `${Math.max(12, Math.min(100, l * 100))}%` }} />
      ))}
    </span>
  );
}

// One voice message plays at a time, like in WhatsApp.
let playing: HTMLAudioElement | null = null;

/** Plays a sent voice message from the service (`/media?voice=<id>`): play/pause, progress over the waveform. */
function usePlayer(id: string) {
  const audio = useRef<HTMLAudioElement | null>(null);
  const [on, setOn] = useState(false);
  const [at, setAt] = useState(0);
  useEffect(
    () => () => {
      audio.current?.pause();
      if (playing === audio.current) playing = null;
    },
    [],
  );
  const toggle = () => {
    let a = audio.current;
    if (!a) {
      a = new Audio(`/media?voice=${encodeURIComponent(id)}`);
      a.ontimeupdate = () => setAt(a!.currentTime);
      a.onplay = () => setOn(true);
      a.onpause = () => setOn(false);
      a.onended = () => {
        setOn(false);
        setAt(0);
      };
      audio.current = a;
    }
    if (on) return a.pause();
    if (playing && playing !== a) playing.pause();
    playing = a;
    void a.play().catch(() => setOn(false));
  };
  return { on, at, toggle };
}

/** A still waveform for a sent voice message, from its id; `done` (0…1) of it shows as played. */
function StillWave({ id, seconds, done = 0 }: { id: string; seconds: number; done?: number }) {
  const n = Math.max(14, Math.min(34, Math.round(seconds * 2.2)));
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const bars = Array.from({ length: n }, (_, i) => {
    h = (h * 1103515245 + 12345) >>> 0;
    const r = (h >>> 16) / 65536;
    const shape = Math.sin((i / (n - 1)) * Math.PI) * 0.5 + 0.5;
    return 0.22 + r * 0.55 * shape + 0.2 * shape;
  });
  return (
    <span className="voice-still" aria-hidden="true">
      {bars.map((b, i) => (
        <i key={i} className={done > 0 && i / bars.length < done ? "vbar played" : "vbar"} style={{ height: `${Math.round(b * 100)}%` }} />
      ))}
    </span>
  );
}

/** The head of a voice message in the chat: mic, waveform, length, and where the text is. `onRetry`: "Transcribe
 *  again" on a message whose transcription failed or heard nothing (the service transcribes the saved recording).
 *  `onCancel`: Cancel while it transcribes (the engine stops, the agent gets the audio, the task goes on; #1238). */
export function VoiceHead({ voice, onRetry, onCancel, dictated = false }: { voice: VoiceMeta; onRetry?: () => Promise<unknown>; onCancel?: () => Promise<unknown>; /** dictated text sent before it was ready: one quiet line, no audio */ dictated?: boolean }) {
  const tr = useT();
  const [retrying, setRetrying] = useState(false);
  const [retryError, setRetryError] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const cancel = () => {
    if (!onCancel || cancelling) return;
    setCancelling(true);
    setCancelError(null);
    onCancel()
      .catch((e) => setCancelError((e as Error).message))
      .finally(() => setCancelling(false));
  };
  const look = voiceBubble(voice);
  const canCancel = !!onCancel && look.action === "cancel";
  const retry = () => {
    if (!onRetry || retrying) return;
    setRetrying(true);
    setRetryError(null);
    onRetry()
      .catch((e) => setRetryError((e as Error).message))
      .finally(() => setRetrying(false));
  };
  const canRetry = !!onRetry && look.action === "retry";
  const state =
    voice.state === "pending" ? (
      <span className="voice-state pending">
        <span className="td-shimmer-text">{tr("Transcribing…")}</span>
      </span>
    ) : voice.state === "empty" ? (
      <span className="voice-state">{tr("Nothing heard")}</span>
    ) : look.note === "cancelled" ? (
      <span className="voice-state bad">{tr("Cancelled · the agent has the audio")}</span>
    ) : look.note === "stopped" ? (
      <span className="voice-state bad">{tr("Stopped · not sent to the agent")}</span>
    ) : voice.state === "failed" ? (
      <span className="voice-state bad" data-tip={voice.error}>
        {tr("Could not transcribe · the agent has the audio")}
      </span>
    ) : (
      <span className="voice-state">{tr("Transcribed")}</span>
    );
  // Shown at once while it still uploads (no id yet): nothing to play then.
  const canPlay = voice.id !== "local" && !dictated;
  const player = usePlayer(voice.id);
  return (
    <div className={`voice-head ${voice.state}${dictated ? " dictated" : ""}`}>
      {canPlay ? (
        <IconButton
          size="sm"
          className={`voice-icon voice-play${player.on ? " on" : ""}`}
          onClick={player.toggle}
          label={player.on ? tr("Pause") : tr("Play the voice message")}
        >
          {player.on ? <I.pause /> : <I.play />}
        </IconButton>
      ) : (
        <span className="voice-icon">
          <I.mic />
        </span>
      )}
      {!dictated && <StillWave id={voice.id} seconds={voice.seconds} done={player.at / Math.max(0.1, voice.seconds)} />}
      {!dictated && <span className="voice-len">{clock(player.on || player.at ? player.at : voice.seconds)}</span>}
      {state}
      {canCancel && (
        <Button
          size="sm"
          variant="ghost"
          className="voice-cancel"
          icon={<I.close />}
          disabled={cancelling}
          onClick={cancel}
          tip={cancelError ?? tr("Stop transcribing; the agent gets the audio and the task goes on · ⌃⌥X")}
        >
          {tr("Cancel")}
        </Button>
      )}
      {canRetry && (
        <Button
          size="sm"
          variant="ghost"
          className="voice-retry"
          icon={<I.refresh />}
          disabled={retrying}
          onClick={retry}
          tip={retryError ?? tr("Transcribe the recording again; the agent gets the text · ⌃⌥T")}
        >
          {tr("Transcribe again")}
        </Button>
      )}
    </div>
  );
}

/** Live grey preview text in a composer box while recording or transcribing, replaced by the final cleaned text. */
export function VoiceLive({ text, onFocus }: { text: string; onFocus?: () => void }) {
  const trimmed = text.trim();
  if (!trimmed) return null;
  return (
    <div className="voice-live" aria-live="polite" onClick={onFocus}>
      {trimmed}
    </div>
  );
}

/** How many texts of this box are still being written down (voicetext.ts), its live preview, and its last error. */
export function useDictation(box: string): { working: number; preview: string; error: string | null } {
  const [, setTick] = useState(0);
  useEffect(() => watchDictation(() => setTick((n) => n + 1)), []);
  return { working: working(box), preview: previewOf(box), error: errorOf(box) };
}

/** Put dictated words at the cursor in New task or Reply, or append them when the box is unfocused. */
export function useDictationBox(box: string, ref: React.RefObject<HTMLTextAreaElement | null>, setText: React.Dispatch<React.SetStateAction<string>>) {
  useEffect(() => {
    let stopLearn: (() => void) | undefined;
    const off = showBox(box, (said) => {
      const el = ref.current;
      const value = el?.value ?? "";
      const at = el && document.activeElement === el ? el.selectionStart : null;
      const { text, caret } = insertAt(value, at ?? value.length, said);
      // Commit the text and advance the selection before another result reads the same cursor.
      flushSync(() => setText((cur) => (cur === value ? text : insertAt(cur, at ?? cur.length, said).text)));
      if (!el || ref.current !== el || el.value !== text) return;
      if (document.activeElement === el) el.setSelectionRange(caret, caret);
      stopLearn?.();
      stopLearn = watchDictationEdits(el, caret - said.length, said, (words) => void api.speechLearn(words).catch(() => {}));
    });
    return () => {
      stopLearn?.();
      off();
    };
  }, [box, ref, setText]);
  return useDictation(box);
}

/** The pill in the box's bottom row while its dictated text is being written down: × drops it, "Transcribing…";
 *  the send button next to it sends the text once it is ready. Or why it failed. */
export function DictationState({ box }: { box: string }) {
  const tr = useT();
  const d = useDictation(box);
  if (!d.working && !d.error) return null;
  if (!d.working)
    return (
      <div className="voice-pill voice-error" role="alert" data-tip={d.error ?? undefined}>
        <IconButton size="sm" onMouseDown={(e) => e.preventDefault()} onClick={() => clearError(box)} label={tr("Close")}>
          <I.close />
        </IconButton>
        <span className="voice-pill-text">{tr("Not transcribed: {error}", { error: d.error ?? "" })}</span>
      </div>
    );
  return (
    <div className="voice-pill dictation-state" role="status" data-tip={tr("↵ sends it when ready")}>
      <IconButton size="sm" onMouseDown={(e) => e.preventDefault()} onClick={() => dropWorking(box)} label={tr("Drop the dictated text")}>
        <I.close />
      </IconButton>
      <span className="spin" aria-hidden="true" />
      <span className="voice-pill-text">{tr("Transcribing…")}</span>
    </div>
  );
}
