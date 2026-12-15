// The Files tab's rules (SidePane.tsx FilesView): the filter box (names, or "?" for the files' text), the open files
// on its left and file paths in the chat that open there. Pure, tested in filetree.test.ts.
import { fold } from "./find.ts";

/** What the filter box asks: nothing, file names (every word in the path), or text in the files ("?" first). */
export type Query = { kind: "none" } | { kind: "name"; words: string[] } | { kind: "text"; text: string };

export function readQuery(raw: string): Query {
  const s = raw.trim();
  if (s.startsWith("?")) {
    const text = s.slice(1).trim();
    return text ? { kind: "text", text } : { kind: "none" };
  }
  const words = fold(s).split(/\s+/).filter(Boolean);
  return words.length ? { kind: "name", words } : { kind: "none" };
}

/** The paths whose name holds every word; hits in the file's own name first, then shorter paths, then A-Z. */
export function filterPaths(paths: string[], words: string[], max = 500): string[] {
  const base = (p: string) => fold(p.slice(p.lastIndexOf("/") + 1));
  const hits = paths.filter((p) => {
    const l = fold(p);
    return words.every((w) => l.includes(w));
  });
  const inName = (p: string) => (words.every((w) => base(p).includes(w)) ? 0 : 1);
  return hits.sort((a, b) => inName(a) - inName(b) || a.length - b.length || a.localeCompare(b)).slice(0, max);
}

/** Search hits grouped by file, in the order the files first come. */
export function groupHits<H extends { path: string }>(hits: H[]): { path: string; hits: H[] }[] {
  const by = new Map<string, H[]>();
  for (const h of hits) {
    const l = by.get(h.path);
    if (l) l.push(h);
    else by.set(h.path, [h]);
  }
  return [...by].map(([path, hits]) => ({ path, hits }));
}

/** The folders that lead to `path` ("a/b/c.ts" → ["a", "a/b"]): what the tree opens to show it. */
export function foldersTo(path: string): string[] {
  const parts = path.split("/").filter(Boolean);
  return parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join("/"));
}

/** One task's open files: their paths in tab order, the one on screen, and a line to scroll to once. */
export type OpenFiles = { open: string[]; active: string | null; line?: number };
export const NO_FILES: OpenFiles = { open: [], active: null };

export function openFile(s: OpenFiles, path: string, line?: number): OpenFiles {
  const open = s.open.includes(path) ? s.open : [...s.open, path];
  return line ? { open, active: path, line } : { open, active: path };
}

/** Close one; when it showed, its right neighbour shows, else its left one. */
export function closeFile(s: OpenFiles, path: string): OpenFiles {
  const at = s.open.indexOf(path);
  if (at < 0) return s;
  const open = s.open.filter((p) => p !== path);
  const active = s.active === path ? open[Math.min(at, open.length - 1)] ?? null : s.active;
  return { open, active };
}

/** A kept value from local storage; anything broken is no files, never thrown. */
export function readOpen(raw: unknown): OpenFiles {
  if (!raw || typeof raw !== "object") return NO_FILES;
  const o = raw as Record<string, unknown>;
  const open = Array.isArray(o.open) ? [...new Set(o.open.filter((p): p is string => typeof p === "string" && p.length > 0))].slice(0, 30) : [];
  const active = typeof o.active === "string" && open.includes(o.active) ? o.active : open[open.length - 1] ?? null;
  return { open, active };
}

/**
 * Inline code in the chat that names a file of the task's folder: "web/App.tsx", "web/App.tsx:120", "./a.md:3:7",
 * a range of lines ("web/App.tsx:120-135", which opens at its first line) or an absolute path inside `cwd`. Returns the
 * path relative to the folder and the line, or null (a command, a URL, a word, a path outside the folder).
 */
export function chatPath(text: string, cwd: string): { path: string; line?: number } | null {
  const s = text.trim();
  if (!s || s.length > 300 || /\s/.test(s) || /^[a-z][a-z0-9+.-]*:\/\//i.test(s) || s.startsWith("~")) return null;
  const m = /^(.*?)(?::(\d+)(?:-\d+)?)?(?::\d+)?$/.exec(s);
  if (!m) return null;
  let p = m[1];
  const line = m[2] ? Number(m[2]) : undefined;
  if (p.startsWith("/")) {
    const root = cwd.replace(/\/+$/, "");
    if (!root || !p.startsWith(root + "/")) return null;
    p = p.slice(root.length + 1);
  }
  p = p.replace(/^\.\//, "");
  const parts = p.split("/");
  if (!p || parts.some((x) => !x || x === "..") || /[<>|"'`*?{}()$;,]/.test(p)) return null;
  // A file name with an extension ("App.tsx", "README.md"), or a known name without one; a bare word stays code.
  const last = parts[parts.length - 1];
  const named = /^[^.].*\.[A-Za-z0-9]{1,10}$/.test(last) || /^\.[A-Za-z0-9][\w.-]*$/.test(last) || /^(Makefile|Dockerfile|LICENSE|README|Procfile|Gemfile)$/.test(last);
  if (!named || (parts.length === 1 && !line && !/\.[a-z]{1,5}$/i.test(last))) return null;
  // "1.5" or "v2.0" alone is a number, not a file.
  if (parts.length === 1 && /^v?\d+(\.\d+)+$/.test(last)) return null;
  return line ? { path: p, line } : { path: p };
}

/** The chat asks the app to open a file of the open task in Files (md.tsx → App.tsx). Cancelled when the app checks it:
 *  the app opens it when the folder really has that file, else it calls `copied` (the click copied the text). */
export const OPEN_FILE_EVENT = "taskdesk:open-file";
export type OpenFileDetail = { text: string; copied: () => void };

/** A page's address for the list: without http(s)://, and a file of the task's folder relative to it. */
export function shortUrl(url: string, cwd: string): string {
  const root = cwd.replace(/\/+$/, "");
  if (root && url.startsWith(root + "/")) return url.slice(root.length + 1);
  // A task's file in the preview (server/preview.ts): /preview/<token>/<file>.
  const file = /^\/preview\/[\w-]+\/(.*)$/.exec(url);
  if (file) return decodeURIComponent(file[1]) || url;
  return url.replace(/^https?:\/\//, "");
}
