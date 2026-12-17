// Queued Edit and Rewind put the message back into the composer as text, a quote and file tiles.
import { splitAttachments } from './imagerefs.ts';
import { splitPicks } from './picker.ts';
import { splitQuote } from './quote.ts';

export function splitForRestore(raw: string) {
  const { body: typed, files: paths, refs } = splitAttachments(raw);
  const images = [...refs.entries()].sort((a, b) => a[0] - b[0]).map(([, path]) => path);
  const others = paths.filter((p) => !images.includes(p));
  const files = [...images.map((path) => ({ path, image: true })), ...others.map((path) => ({ path, image: false }))];
  // Keep a pick-only message, but never fall back to the file list when the caption is empty.
  const { quote, body } = splitQuote(splitPicks(typed).body || typed);
  return { body: body.trim(), quote, files };
}
