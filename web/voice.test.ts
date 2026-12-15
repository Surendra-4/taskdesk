// Voice messages on the web: when the mic asks the service again, which message "Transcribe again" means, and the
// recorder's helpers (the WAV it sends, its level in dBFS, the m:ss timer).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { askSpeechAgain, cancelableVoice, clock, dbfs, encodeWav, Recorder, retryableVoice, voiceBubble } from './voice.ts';

test('the mic asks again soon while speech to text is missing, rarely once it works', () => {
  assert.equal(askSpeechAgain(0, 10_000, false), false);
  assert.equal(askSpeechAgain(0, 15_000, false), true);
  assert.equal(askSpeechAgain(0, 60_000, true), false);
  assert.equal(askSpeechAgain(0, 5 * 60_000, true), true);
});

test('"Transcribe again" means the newest failed or empty voice message', () => {
  const ev = (id: string, kind: string, state?: string, vid = id) => ({ id, kind, ...(state ? { voice: { id: vid, state } } : {}) });
  assert.equal(retryableVoice([ev('a', 'user')]), undefined);
  assert.equal(retryableVoice([ev('a', 'user', 'failed'), ev('b', 'user', 'done'), ev('c', 'agent')])?.id, 'a');
  assert.equal(retryableVoice([ev('a', 'user', 'failed'), ev('b', 'user', 'empty')])?.id, 'b');
  // Still uploading (no id yet) or still transcribing: nothing to do.
  assert.equal(retryableVoice([ev('a', 'user', 'failed', 'local'), ev('b', 'user', 'pending')]), undefined);
});

test('Cancel (⌃⌥X) means the newest voice message still transcribing (#1238)', () => {
  const ev = (id: string, kind: string, state?: string, vid = id) => ({ id, kind, ...(state ? { voice: { id: vid, state } } : {}) });
  assert.equal(cancelableVoice([ev('a', 'user', 'done'), ev('b', 'user', 'failed')]), undefined);
  assert.equal(cancelableVoice([ev('a', 'user', 'pending'), ev('b', 'user', 'pending'), ev('c', 'agent')])?.id, 'b');
  // Still uploading (no id yet): nothing runs on the service to stop.
  assert.equal(cancelableVoice([ev('a', 'user', 'pending'), ev('b', 'user', 'pending', 'local')])?.id, 'a');
});

test('a microphone that does not start: a plain sentence, never the browser text (#1180)', async () => {
  const { micErrorText, micProblem } = await import('./voice.ts');
  const err = (name: string, message = 'Requested device not found') => Object.assign(new Error(message), { name });
  const t = (s: string) => s;
  assert.equal(micProblem(err('NotFoundError')), 'none');
  assert.equal(micProblem(err('OverconstrainedError')), 'none');
  assert.equal(micProblem(err('NotAllowedError')), 'blocked');
  assert.equal(micProblem(err('NotReadableError')), 'busy');
  assert.equal(micProblem(err('TypeError')), 'other');
  assert.equal(micProblem(null), 'other');
  assert.equal(micErrorText(err('NotFoundError'), t, 'windows', true), 'No microphone found. Connect one and try again.');
  assert.match(micErrorText(err('NotAllowedError'), t, 'windows', true), /Windows Settings › Privacy & security › Microphone/);
  assert.match(micErrorText(err('NotAllowedError'), t, 'mac', true), /System Settings › Privacy & Security › Microphone/);
  assert.match(micErrorText(err('NotAllowedError'), t, 'linux', true), /system's privacy/);
  assert.match(micErrorText(err('NotAllowedError'), t, 'windows', false), /browser's site settings/);
  for (const name of ['NotFoundError', 'NotAllowedError', 'NotReadableError', 'Weird']) {
    for (const os of ['mac', 'windows', 'linux', 'other']) assert.doesNotMatch(micErrorText(err(name), t, os, true), /Requested device/);
  }
});

test('the voice bubble: its line and Cancel or Transcribe again, the cases the phone apps run too (#1254)', () => {
  const cases = JSON.parse(fs.readFileSync(new URL('./voicebubble.cases.json', import.meta.url), 'utf8')).bubble as { name: string; voice: { id: string; state: string; error?: string }; note: string; action: string | null }[];
  assert.ok(cases.length >= 8);
  for (const c of cases) assert.deepEqual(voiceBubble(c.voice), { note: c.note, action: c.action }, c.name);
});

// #1343/#1344: the new-task box showed "No microphone found …" only in the mic's tooltip. Every box with a mic shows
// the same visible line (`VoiceError`, the one the reply box shows), right next to its recording bar.
test('every box with a mic shows the mic problem as a visible line, not only in the tooltip (#1343)', () => {
  const dir = new URL('./', import.meta.url);
  const read = (f: string) => fs.readFileSync(new URL(f, dir), 'utf8');
  const err = read('Voice.tsx').match(/export function VoiceError[\s\S]*?\n}\n/)?.[0] ?? '';
  assert.match(err, /className="voice-error"[^>]*>\{voice\.error\}</, 'VoiceError shows voice.error in the .voice-error line');
  assert.match(err, /!voice\.error \|\| voice\.recording\) return null/, 'hidden while recording or without a problem');
  const boxes = fs.readdirSync(dir, { recursive: true }).map(String).filter((f) => f.endsWith('.tsx') && f !== 'Voice.tsx' && read(f).includes('<VoiceMic'));
  for (const box of ['Chat.tsx', 'NewSession.tsx']) assert.ok(boxes.includes(box), `${box} has a mic`);
  for (const box of boxes) {
    const src = read(box);
    assert.match(src, /<VoiceError voice=\{voice\} \/>/, `${box}: the mic problem as a visible line`);
    assert.doesNotMatch(src, /className="voice-error"/, `${box}: uses VoiceError, no copy of its own`);
  }
});

const view = async (wav: Blob) => new DataView(await wav.arrayBuffer());
const text = (d: DataView, o: number) => String.fromCharCode(d.getUint8(o), d.getUint8(o + 1), d.getUint8(o + 2), d.getUint8(o + 3));
const pcm = async (wav: Blob) => [...new Int16Array(await wav.arrayBuffer(), 44)];

test('the WAV has a 44-byte header for 16 kHz mono 16-bit PCM', async () => {
  const wav = encodeWav(new Float32Array(160), 16000);
  assert.equal(wav.type, 'audio/wav');
  assert.equal(wav.size, 44 + 320);
  const d = await view(wav);
  assert.equal(text(d, 0), 'RIFF');
  assert.equal(d.getUint32(4, true), 36 + 320);
  assert.equal(text(d, 8), 'WAVE');
  assert.equal(text(d, 12), 'fmt ');
  assert.equal(d.getUint32(16, true), 16); // fmt chunk size
  assert.equal(d.getUint16(20, true), 1); // PCM
  assert.equal(d.getUint16(22, true), 1); // mono
  assert.equal(d.getUint32(24, true), 16000); // sample rate
  assert.equal(d.getUint32(28, true), 32000); // bytes per second
  assert.equal(d.getUint16(32, true), 2); // bytes per sample
  assert.equal(d.getUint16(34, true), 16); // bits per sample
  assert.equal(text(d, 36), 'data');
  assert.equal(d.getUint32(40, true), 320);
});

test('48 kHz comes out at a third of the samples, each the mean of its three', async () => {
  const out = await pcm(encodeWav(new Float32Array(4800).fill(0.5), 48000));
  assert.equal(out.length, 1600);
  assert.ok(out.every((s) => s === 16383));
  // +1 -1 +1 | -1 +1 -1: the mean (±1/3), not every third sample (±1).
  assert.deepEqual(await pcm(encodeWav(new Float32Array([1, -1, 1, -1, 1, -1]), 48000)), [10922, -10922]);
  assert.equal((await pcm(encodeWav(new Float32Array(44100), 44100))).length, 16000);
});

test('samples past ±1 are clipped to the full 16-bit range', async () => {
  assert.deepEqual(await pcm(encodeWav(new Float32Array([2, -2, 1, -1, 0]), 16000)), [32767, -32768, 32767, -32768, 0]);
});

test('an empty recording is a header with no data', async () => {
  const wav = encodeWav(new Float32Array(0), 48000);
  assert.equal(wav.size, 44);
  assert.equal((await view(wav)).getUint32(40, true), 0);
});

test('dbfs: silence about -120, full scale 0, half scale about -6', () => {
  assert.equal(Math.round(dbfs(new Float32Array(4096))), -120);
  assert.equal(Math.round(dbfs(new Float32Array(0))), -120);
  assert.equal(Math.round(dbfs(new Float32Array(4096).fill(1))), 0);
  assert.equal(Math.round(dbfs(new Float32Array(4096).fill(-1))), 0);
  assert.ok(Math.abs(dbfs(new Float32Array(4096).fill(0.5)) + 6.02) < 0.01);
});

test('clock shows m:ss and never rounds up', () => {
  assert.equal(clock(0), '0:00');
  assert.equal(clock(59.9), '0:59');
  assert.equal(clock(65), '1:05');
  assert.equal(clock(600), '10:00');
});

test('a recording cancelled or stopped while the microphone still opens does not leave it on', async () => {
  for (const leave of ['cancel', 'stop'] as const) {
    let on = false;
    let open = () => {};
    const opened = new Promise<void>((r) => (open = r));
    const getUserMedia = () => opened.then(() => ((on = true), { getTracks: () => [{ stop: () => (on = false) }] }));
    Object.defineProperty(globalThis, 'localStorage', { value: { getItem: () => null }, configurable: true });
    Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia }, configurable: true });
    const r = new Recorder(() => {});
    const started = r.start().catch(() => {});
    await r[leave]();
    open();
    await started;
    assert.equal(on, false, leave);
  }
});
