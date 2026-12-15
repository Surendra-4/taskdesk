// Voice messages on the web and in the Mac app: record in the page, send at once, Taskdesk transcribes afterwards
// (server/voice.ts). The recording becomes a 16 kHz mono 16-bit WAV, the format the speech to text takes.
import { firstMic, loadOrder } from './mics.ts';
import { clientOs } from './device.ts';

export type Recording = {
  wav: Blob;
  seconds: number;
  heard: boolean;
  /** Live on-device preview heard while recording. */
  live?: string;
  /** Apple Speech can start its final pass once the live recognizer has exited. */
  liveStopped?: Promise<void>;
};

/** Float samples (any rate) downsampled to 16 kHz mono 16-bit PCM. */
export function downsamplePcm16(samples: Float32Array, rate: number): Int16Array {
  const out = Math.floor((samples.length * 16000) / rate);
  const pcm = new Int16Array(out);
  const step = rate / 16000;
  for (let i = 0; i < out; i++) {
    // The mean of the samples this one stands for: a simple low-pass against aliasing.
    const a = Math.floor(i * step);
    const b = Math.min(samples.length, Math.max(a + 1, Math.floor((i + 1) * step)));
    let sum = 0;
    for (let k = a; k < b; k++) sum += samples[k];
    const v = Math.max(-1, Math.min(1, sum / (b - a)));
    pcm[i] = v < 0 ? v * 0x8000 : v * 0x7fff;
  }
  return pcm;
}

/** Float samples (any rate) to a 16 kHz mono 16-bit WAV. */
export function encodeWav(samples: Float32Array, rate: number): Blob {
  const pcm = downsamplePcm16(samples, rate);
  const buf = new ArrayBuffer(44 + pcm.byteLength);
  const d = new DataView(buf);
  const str = (o: number, s: string) => [...s].forEach((c, i) => d.setUint8(o + i, c.charCodeAt(0)));
  str(0, 'RIFF');
  d.setUint32(4, 36 + pcm.byteLength, true);
  str(8, 'WAVE');
  str(12, 'fmt ');
  d.setUint32(16, 16, true);
  d.setUint16(20, 1, true);
  d.setUint16(22, 1, true);
  d.setUint32(24, 16000, true);
  d.setUint32(28, 32000, true);
  d.setUint16(32, 2, true);
  d.setUint16(34, 16, true);
  str(36, 'data');
  d.setUint32(40, pcm.byteLength, true);
  new Int16Array(buf, 44).set(pcm);
  return new Blob([buf], { type: 'audio/wav' });
}

/** Level of a block in dBFS. */
export function dbfs(block: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < block.length; i++) sum += block[i] * block[i];
  return 10 * Math.log10(sum / Math.max(1, block.length) + 1e-12);
}

/** Records from the microphone. `onLevel` gets 0…1 about 12 times a second. */
export class Recorder {
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private node: ScriptProcessorNode | null = null;
  private closed = false;
  private chunks: Float32Array[] = [];
  private pcmPending: Float32Array[] = [];
  private pcmSamples = 0;
  private loud = 0;
  private lastLevel = 0;
  started = 0;
  private onLevel: (l: number) => void;
  private onPcm?: (pcm: ArrayBuffer) => void;

  constructor(onLevel: (l: number) => void, onPcm?: (pcm: ArrayBuffer) => void) {
    this.onLevel = onLevel;
    this.onPcm = onPcm;
  }

  static supported(): boolean {
    return typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia && typeof AudioContext !== 'undefined';
  }

  async start(): Promise<void> {
    // Settings › Voice › Microphone: the first connected microphone of this device's order (web/mics.ts).
    const order = loadOrder();
    const chosen = order.length ? firstMic(order, await navigator.mediaDevices.enumerateDevices().catch(() => [])).deviceId : null;
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true, ...(chosen ? { deviceId: { ideal: chosen } } : {}) } });
    // Cancelled or stopped while it opened (a headset takes a second, the browser may still ask): it must not stay on.
    if (this.closed) return this.close();
    this.ctx = new AudioContext();
    const src = this.ctx.createMediaStreamSource(this.stream);
    // ScriptProcessor: deprecated but everywhere, and no worklet file to serve.
    this.node = this.ctx.createScriptProcessor(4096, 1, 1);
    this.node.onaudioprocess = (e) => {
      const block = new Float32Array(e.inputBuffer.getChannelData(0));
      this.chunks.push(block);
      const rate = this.ctx?.sampleRate ?? 48000;
      if (this.onPcm) {
        this.pcmPending.push(block);
        this.pcmSamples += block.length;
        if (this.pcmSamples >= rate * 0.2) {
          const all = new Float32Array(this.pcmSamples);
          let o = 0;
          for (const c of this.pcmPending) {
            all.set(c, o);
            o += c.length;
          }
          this.pcmPending = [];
          this.pcmSamples = 0;
          const pcm = downsamplePcm16(all, rate);
          this.onPcm(pcm.buffer as ArrayBuffer);
        }
      }
      const db = dbfs(block);
      if (db > -42) this.loud += block.length / rate;
      const now = performance.now();
      if (now - this.lastLevel > 80) {
        this.lastLevel = now;
        this.onLevel(Math.max(0, Math.min(1, (db + 50) / 50)));
      }
    };
    src.connect(this.node);
    // A ScriptProcessor runs only while connected to the output; it writes silence there.
    this.node.connect(this.ctx.destination);
    this.started = Date.now();
  }

  /** Stops and returns the recording (heard: at least 0.3 s louder than -42 dBFS, as the server checks). */
  async stop(): Promise<Recording> {
    const rate = this.ctx?.sampleRate ?? 48000;
    this.close();
    const n = this.chunks.reduce((s, c) => s + c.length, 0);
    const all = new Float32Array(n);
    let o = 0;
    for (const c of this.chunks) {
      all.set(c, o);
      o += c.length;
    }
    this.chunks = [];
    return { wav: encodeWav(all, rate), seconds: Math.round((n / rate) * 10) / 10, heard: this.loud >= 0.3 };
  }

  cancel() {
    this.close();
    this.chunks = [];
    this.pcmPending = [];
    this.pcmSamples = 0;
  }

  private close() {
    this.closed = true;
    this.node?.disconnect();
    if (this.node) this.node.onaudioprocess = null;
    this.stream?.getTracks().forEach((t) => t.stop());
    void this.ctx?.close().catch(() => {});
    this.node = null;
    this.stream = null;
    this.ctx = null;
  }
}

/** m:ss */
export const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;

/** When the window comes back (focus, visible again): whether to ask the service again if speech to text is set up.
 *  Not available yet: every 15 s at most, so the mic shows soon after dictation was installed or turned on (no reload).
 *  Available: every 5 min at most (turned off on another device). */
export function askSpeechAgain(lastAsked: number, now: number, available: boolean): boolean {
  return now - lastAsked >= (available ? 5 * 60_000 : 15_000);
}

/** The voice message the chat's "Transcribe again" (⌃⌥T) means: the newest one whose transcription failed or heard
 *  nothing. Events are oldest first. */
export function retryableVoice<E extends { id: string; kind: string; voice?: { id: string; state: string } }>(events: readonly E[]): E | undefined {
  for (let i = events.length - 1; i >= 0; i--) {
    const v = events[i].kind === 'user' ? events[i].voice : undefined;
    if (v && v.id !== 'local' && (v.state === 'failed' || v.state === 'empty')) return events[i];
  }
  return undefined;
}

/** The voice message the chat's Cancel (⌃⌥X) means: the newest one still transcribing (#1238). Events are oldest
 *  first; one still uploading (no id yet) has nothing to stop on the service. */
export function cancelableVoice<E extends { id: string; kind: string; voice?: { id: string; state: string } }>(events: readonly E[]): E | undefined {
  for (let i = events.length - 1; i >= 0; i--) {
    const v = events[i].kind === 'user' ? events[i].voice : undefined;
    if (v && v.id !== 'local' && v.state === 'pending') return events[i];
  }
  return undefined;
}

/** A voice bubble's line and its button, on the web, the iPhone and Android alike (voicebubble.cases.json): Cancel while
 *  it transcribes, Transcribe again once it failed, was cancelled or heard nothing (#1238, #1254). A message still on its
 *  way (no id yet, `local`) is not on the service: nothing to stop or transcribe again. */
export type VoiceBubbleNote = 'transcribing' | 'empty' | 'cancelled' | 'stopped' | 'failed' | 'text';
export function voiceBubble(v: { id: string; state: string; error?: string }): { note: VoiceBubbleNote; action: 'cancel' | 'retry' | null } {
  const note: VoiceBubbleNote = v.state === 'pending' ? 'transcribing' : v.state === 'empty' ? 'empty' : v.state === 'failed' ? (v.error === 'Cancelled' ? 'cancelled' : v.error === 'Stopped' ? 'stopped' : 'failed') : 'text';
  const onService = !!v.id && v.id !== 'local';
  const action = !onService ? null : note === 'transcribing' ? 'cancel' : note === 'text' ? null : 'retry';
  return { note, action };
}

/** What went wrong when the microphone did not start, from the browser's error name (getUserMedia). The desktop app's
 *  dictation bar sorts it the same way (micProblem in electron/micpick.cjs). */
export type MicProblem = 'none' | 'blocked' | 'busy' | 'other';
export function micProblem(err: unknown): MicProblem {
  const name = String((err as { name?: unknown } | null)?.name ?? '');
  if (['NotFoundError', 'DevicesNotFoundError', 'OverconstrainedError'].includes(name)) return 'none';
  if (['NotAllowedError', 'PermissionDeniedError', 'SecurityError'].includes(name)) return 'blocked';
  if (['NotReadableError', 'TrackStartError', 'AbortError'].includes(name)) return 'busy';
  return 'other';
}

/** The sentence a person reads when the microphone did not start: never the browser's own text ("Requested device not
 *  found"), but what to do. `os` is this device's (web/device.ts clientOs), `app` true in the desktop app, where a block
 *  comes from the system's privacy settings, not the browser's site settings. */
export function micErrorText(err: unknown, t: (s: string) => string, os: string, app: boolean): string {
  const p = micProblem(err);
  if (p === 'none') return t('No microphone found. Connect one and try again.');
  if (p === 'busy') return t('The microphone is in use or not working. Close other apps that use it and try again.');
  if (p === 'other') return t('The microphone did not start. Check that it is connected and try again.');
  if (!app) return t("The microphone is blocked. Allow it for this page in your browser's site settings.");
  if (os === 'windows') return t('The microphone is blocked. Turn it on in Windows Settings › Privacy & security › Microphone.');
  if (os === 'mac') return t('The microphone is blocked. Allow Taskdesk in System Settings › Privacy & Security › Microphone.');
  return t("The microphone is blocked. Check your system's privacy and sound settings.");
}

/** micErrorText for this device. */
export const micErrorHere = (err: unknown, t: (s: string) => string) =>
  micErrorText(err, t, clientOs(), typeof navigator !== 'undefined' && navigator.userAgent.includes('Electron'));
