// The server's state in a few words: the Server page of the phone apps (iPhone ServerView, Android ServerPage) and
// the desktop app's Settings › Environments › Connection. One rule, the same cases everywhere (serverinfo.cases.json, run by
// web/serverinfo.test.ts, ios/TaskdeskTests/ServerInfoTests.swift and Android's ServerInfoTest): change them together.

/** What the phone and the web know of a server's updates (GET /api/server-update, the fields the words need). */
export type UpdateFacts = { installed?: boolean; state?: string; pending?: boolean; auto?: boolean };
export type Tone = "ok" | "now" | "warn";
import { t as tr } from "./i18n.ts";

/** The update state as a badge: "Up to date", "Updating…", "New version waits", "Last update failed", … */
export function updateLabel(s: UpdateFacts | null | undefined): { text: string; tone: Tone } | null {
  const u = updateLabelEn(s);
  return u && { ...u, text: tr(u.text) };
}

/** The same in English (the words the rules compare). */
function updateLabelEn(s: UpdateFacts | null | undefined): { text: string; tone: Tone } | null {
  if (!s) return null;
  if (!s.installed) return { text: "Not set up", tone: "warn" }; // i18n-ignore (English for the rules; updateLabel translates)
  if (s.pending) return { text: "Starting…", tone: "now" }; // i18n-ignore (English for the rules; updateLabel translates)
  switch (s.state) {
    case "updating":
      return { text: "Updating…", tone: "now" }; // i18n-ignore (English for the rules; updateLabel translates)
    case "waiting":
      return { text: "New version waits", tone: "now" }; // i18n-ignore (English for the rules; updateLabel translates)
    case "failed":
      return { text: "Last update failed", tone: "warn" }; // i18n-ignore (English for the rules; updateLabel translates)
    case "off":
      return { text: "Paused", tone: "warn" }; // i18n-ignore (English for the rules; updateLabel translates)
    default:
      return { text: "Up to date", tone: "ok" }; // i18n-ignore (English for the rules; updateLabel translates)
  }
}

/** How far it is behind the newest Taskdesk of its channel; null when it is not behind (or nobody knows). */
export function behindLabel(b: { commits?: number } | null | undefined): string | null {
  const n = b?.commits ?? 0;
  if (n <= 0) return null;
  return n === 1 ? tr("{n} change behind", { n }) : tr("{n} changes behind", { n });
}

/** The Settings row's short state: offline first, then an update that needs a look, then far behind, else Connected. */
export function serverSummary(f: { offline?: boolean; update?: UpdateFacts | null; behind?: { commits?: number; stale?: boolean } | null }): string {
  if (f.offline) return tr("Offline");
  const u = updateLabelEn(f.update);
  if (u && u.text !== "Up to date" && u.text !== "Not set up" && u.text !== "Paused") return tr(u.text);
  if (f.behind?.stale) return behindLabel(f.behind) ?? tr("Connected");
  return tr("Connected");
}

/**
 * An app's version as every app shows it (docs/RELEASING.md, "Version names"): the Taskdesk version, the same on the
 * server, the desktop app, the iPhone and Android, and the build that counts up per platform: "0.3.3 (build 195)".
 * Null without a version.
 */
export function appVersionLabel(version: string | null | undefined, build: string | number | null | undefined): string | null {
  if (!version) return null;
  return build === null || build === undefined || build === "" ? version : tr("{version} (build {build})", { version, build: String(build) });
}

/** The server's (or this computer's service's) version: the Taskdesk version and the commit it runs, its build. */
export function serverVersionLabel(version: string | null | undefined, commit: string | null | undefined): string | null {
  const c = commit ? commit.slice(0, 7) : "";
  if (!version) return c || null;
  return c ? `${version} · ${c}` : version;
}
