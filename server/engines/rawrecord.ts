// Opt-in native raw stream recording for the chat canary (`TASKDESK_RECORD_RAW_STREAMS=<dir>`).
// When the env var is unset (normal production use), recordRawEvent is a single fast no-op.
// When set, each native engine event is appended as one NDJSON line in `<dir>/<engine>.ndjson` so the canary can
// compare the provider's live event types against `server/engines/fixtures/<engine>/*.ndjson`.
import fs from 'node:fs';
import path from 'node:path';

export type RawEngine = 'claude' | 'codex' | 'acp' | 'loop';

const created = new Set<string>();

/** Append one native engine event when `TASKDESK_RECORD_RAW_STREAMS` points to a directory. */
export function recordRawEvent(engine: RawEngine, event: unknown): void {
  const dir = process.env.TASKDESK_RECORD_RAW_STREAMS;
  if (!dir) return;
  try {
    if (!created.has(dir)) {
      fs.mkdirSync(dir, { recursive: true });
      created.add(dir);
    }
    fs.appendFileSync(path.join(dir, `${engine}.ndjson`), `${JSON.stringify(event)}\n`);
  } catch {
    // Recording must never break a turn.
  }
}
