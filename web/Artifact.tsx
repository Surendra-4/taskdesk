// claude.ai artifacts: a card in the chat and a preview pane next to the chat.
// The pane is an Electron <webview> with its own persistent claude.ai session. The person signs in there once,
// or copies the claude.ai sign-in of a Chrome profile into it (desktop app, through window.taskdeskApp;
// only the Mac's Chrome profiles can be read: Chrome on Windows binds its cookies to Chrome itself).
// claude.ai blocks iframes (CSP frame-ancestors), so outside the desktop app "View" opens a new browser tab.
import { createElement, useEffect, useMemo, useRef, useState } from "react";
import { api, type Link } from "./api.ts";
import { I } from "./icons.tsx";
import { Button, Dot, Empty, IconButton, Select, Shimmer, Kbd } from "./ui.tsx";
import { Omnibox } from "./Omnibox.tsx";
import { addressOrSearch, looksLikeUrl, matches, recordVisit, searchUrl, type HistEntry } from "./omnibox.ts";
import { Button as UiButton } from "./components/ui/button.tsx";
import { Textarea } from "./components/ui/textarea.tsx";
import { isServerMode, linkTarget } from "./mode.ts";
import { openExternal, openLink, PREVIEW_OK, previewNavKey, safeHref } from "./links.ts";
import { previewUrlHere } from "./netlinks.ts";
import { readWidgetMsg } from "./widget.ts";
import { canCapture, FrameHost, framePlace, frameShot, frameSrc, frameViewShot, isFilePreview, isWidgetPreview, shownAddress } from "./framehost.ts";
import { attachShot, flashNote, shotName } from "./shot.ts";
import { AreaSelect, type Rect } from "./AreaSelect.tsx";
import { pickScript, type Picked } from "./picker.ts";
import { quietInPage } from "./quiet.ts";
import { isTyping } from "./typing.ts";
import { t, useT, useTN } from "./i18n.ts";
import { localBrowserAddress, localBrowserFailure, restartAsk } from "./localbrowser.ts";
import { devFixAsk, devServerFor, devStartTarget, isNotListeningDetail, logTail, shareErrorDetail, type DevServer } from "./devservers.ts";

/** A picked element for a task's reply box (Chat listens): `{ taskId, pick, file }`, `file` its screenshot or null. */
export const PICKED_EVENT = "taskdesk:picked";
/** P, ⌘K "Pick an element in the local browser": the shown preview starts or stops picking. */
export const ELEMENT_PICK = "taskdesk:element-pick";
/** ⇧⌘S, ⌘K "Screenshot of the local browser": the shown preview takes a screenshot. */
export const PREVIEW_SHOT = "taskdesk:preview-shot";
/** ⌥⇧R, ⌘K "Restart the local browser's dev server": the shown preview restarts the dev server its page belongs to. */
export const DEV_RESTART = "taskdesk:dev-restart";
/** The key of DEV_RESTART: ⌥⇧R (by key code: ⌥ changes the letter on a Mac). */
export const isDevRestartKey = (e: { altKey: boolean; shiftKey: boolean; metaKey: boolean; ctrlKey: boolean; code: string }) => e.altKey && e.shiftKey && !e.metaKey && !e.ctrlKey && e.code === "KeyR";
export type PickedDetail = { taskId: string; pick: Picked; file: File | null; note?: string };
/** A comment typed after the pick was already in the reply box: `{ taskId, pick, note }` (the same `pick` object). */
export const PICK_NOTE_EVENT = "taskdesk:pick-note";
export type PickNoteDetail = { taskId: string; pick: Picked; note: string };

export const inElectron = navigator.userAgent.includes("Electron");

type ChromeProfile = { dir: string; name: string; lastUsed: boolean };
type ChromeImport = {
  chromeProfiles: () => Promise<ChromeProfile[]>;
  useChromeSignIn: (dir: string) => Promise<{ ok: boolean; count?: number; error?: string }>;
};
// Only the desktop app on macOS has these two calls (electron/preload.cjs ONLY_ON): elsewhere the pane shows no Chrome row.
const app = (window as Window & { taskdeskApp?: Partial<ChromeImport> }).taskdeskApp;
const desktop: ChromeImport | undefined = app?.chromeProfiles && app.useChromeSignIn ? (app as ChromeImport) : undefined;

/** Copy the claude.ai sign-in of a Chrome profile into the preview session. */
function ChromeSignIn({ onDone }: { onDone: (profile: string) => void }) {
  const tr = useT();
  const [profiles, setProfiles] = useState<ChromeProfile[] | null>(null);
  const [dir, setDir] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let live = true;
    desktop
      ?.chromeProfiles()
      .then((list) => {
        if (!live) return;
        setProfiles(list);
        setDir(list[0]?.dir ?? "");
      })
      .catch(() => live && setProfiles([]));
    return () => {
      live = false;
    };
  }, []);

  if (!desktop) return null;
  if (!profiles) return <span className="preview-signin muted">{tr("Looking for Chrome sign-ins…")}</span>;
  if (!profiles.length) return <span className="preview-signin muted">{tr("No Chrome profile is signed in to claude.ai.")}</span>;

  const go = async () => {
    setBusy(true);
    setError("");
    const r = await desktop.useChromeSignIn(dir).catch((e: unknown) => ({ ok: false, error: String(e) }));
    setBusy(false);
    if (r.ok) onDone(profiles.find((p) => p.dir === dir)?.name ?? dir);
    else setError(r.error || tr("The sign-in could not be copied."));
  };

  return (
    <span className="preview-signin">
      <span>{tr("Use the sign-in of Chrome profile")}</span>
      <Select value={dir} onChange={setDir} disabled={busy} ariaLabel={tr("Chrome profile")} options={profiles.map((p) => ({ value: p.dir, label: p.lastUsed ? tr("{name} (last used)", { name: p.name }) : p.name }))} />
      <Button busy={busy} variant="primary" size="sm" onClick={go} disabled={busy || !dir}>
        {busy ? tr("Copying…") : tr("Use Chrome sign-in")}
      </Button>
      {busy && <span className="preview-hint">{tr("If macOS asks for Keychain access, click “Allow”, not “Always Allow”.")}</span>}
      {error && <span className="preview-error">{error}</span>}
    </span>
  );
}

const ARTIFACT_RE =
  /^https:\/\/(?:claude\.ai\/(?:artifact|artifacts|public\/artifacts)\/|(?:[\w-]+\.)?claude\.site\/artifacts?\/)[\w-]+/i;
const URL_RE =
  /\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)|(https?:\/\/[^\s)<>"'`\]]+)/g;

export const isArtifact = (url: string) => ARTIFACT_RE.test(url);

/** In an <iframe> (not the desktop app's webview): a task's files everywhere, share links in a browser. */
/** A share link of the server (server/meshshare.ts) on this page's own origin: `/s/<id>/`, which the server sends on to
 *  the share's own origin or serves in a sandbox (a browser; the desktop app shows it in its webview). */
const sharePage = (url: string) => !inElectron && typeof location !== "undefined" && /^\/s\/[a-f0-9]{12,32}(\/|$)/.test(url.startsWith(location.origin) ? url.slice(location.origin.length) : url);
/** A share's own origin on this computer (`<id>.share.localhost`, netlinks.ts `shareUrlHere`): a browser resolves it to
 *  this computer like the page itself, and it is an origin of its own, so it frames safely. */
const SHARE_LOCAL = /^http:\/\/[a-f0-9]{12,32}\.share\.localhost(:\d+)?(\/|$)/;
const inFrame = (url: string) => isFilePreview(url) || sharePage(url) || (!inElectron && SHARE_LOCAL.test(url));
/** The desktop app shows any http(s) site in a session of its own (electron/main.cjs WEB_PARTITION); an older app
 *  refuses them, so only one that says it can. */
const webInApp = inElectron && typeof window !== "undefined" && (typeof (window as Window & { taskdeskApp?: { localBrowser?: unknown; webPreview?: unknown } }).taskdeskApp?.localBrowser === "function" || typeof (window as Window & { taskdeskApp?: { webPreview?: unknown } }).taskdeskApp?.webPreview === "function");
/** Another site (not one of the pages above, not Taskdesk's own). */
const outsideSite = (url: string) => {
  if (!/^https?:\/\//i.test(url) || PREVIEW_OK.test(url) || inFrame(url)) return false;
  try {
    return typeof location === "undefined" || new URL(url).origin !== location.origin;
  } catch {
    return false;
  }
};
/** In a browser another https site shows in a sandboxed <iframe> when it allows frames (server/framecheck.ts asks it). */
export const outsideFramed = (url: string) => !inElectron && /^https:\/\//i.test(url) && outsideSite(url);
/** A task's files (/preview/…) show in every client, share links in a browser too; claude.ai and this computer's
 *  pages in the desktop app's webview (links.ts `PREVIEW_OK`); any other site in the desktop app's own web session,
 *  and in a browser when the site allows frames. */
export const canPreview = (url: string) => inFrame(url) || (inElectron && (PREVIEW_OK.test(url) || (webInApp && outsideSite(url)))) || outsideFramed(url);

const shortId = (url: string) =>
  url.replace(/[?#].*$/, "").split("/").filter(Boolean).pop() ?? "";

/** Artifact links of a message: card links first, then links in its text. One entry per artifact. */
export function artifactsIn(links: Link[], ...texts: (string | undefined)[]): Link[] {
  const out = new Map<string, Link>();
  for (const l of links) if (isArtifact(l.url) && !out.has(l.url)) out.set(l.url, l);
  for (const text of texts) {
    for (const m of (text ?? "").matchAll(URL_RE)) {
      const url = (m[2] ?? m[3]).replace(/[.,;:]+$/, "");
      if (isArtifact(url) && !out.has(url))
        out.set(url, { label: m[1] ?? "", url });
    }
  }
  return [...out.values()];
}

/** `rev`: the page's version (server/store.ts TaskPreview): when it grows, the pane loads the page again. */
export type Preview = Link & { rev?: number };

/** Opens the preview pane (App listens). Outside the desktop app the artifact opens in a new browser tab. */
export function viewArtifact(l: Link) {
  if (!inElectron && !inFrame(previewUrlHere(l.url, location.origin))) {
    openLink(l.url);
    return;
  }
  window.dispatchEvent(new CustomEvent("taskdesk:artifact", { detail: l }));
}

/** "Open in your browser" or "Open in the server browser" (mode.ts `linkTarget`), one key each. */
const openIn = (tr: (key: string) => string) => (linkTarget() === "your browser" ? tr("Open in your browser") : tr("Open in the server browser"));

export function ArtifactCards({ items }: { items: Link[] }) {
  const tr = useT();
  if (!items.length) return null;
  return (
    <div className="artifacts">
      {items.map((a) => (
        <div className="artifact-card" key={a.url}>
          <span className="artifact-icon">
            <I.artifact />
          </span>
          <UiButton
            type="button"
            variant="ghost"
            className="artifact-main"
            onClick={() => viewArtifact(a)}
            title={a.url}
          >
            <span className="artifact-title">
              {a.label && a.label !== a.url ? a.label : tr("Claude artifact")}
            </span>
            {/* i18n-ignore */}
            <span className="artifact-sub">claude.ai · {shortId(a.url)}</span>
          </UiButton>
          <Button
            variant="primary" size="sm"
            onClick={() => viewArtifact(a)}
            tip={inElectron ? tr("Show next to the chat") : openIn(tr)}
          >
            {tr("View")}
          </Button>
          <UiButton asChild variant="ghost" size="icon" className="icon-btn">
            <a href={a.url} target="_blank" rel="noreferrer" data-here="" data-tip={openIn(tr)} aria-label={openIn(tr)}>
              <I.external />
            </a>
          </UiButton>
        </div>
      ))}
    </div>
  );
}

/** ⌘K "Local browser: full screen" toggles the open preview through this event. */
export const PREVIEW_FULL = "taskdesk:preview-full";

type WebviewEl = HTMLElement & {
  reload: () => void;
  getURL: () => string;
  getTitle: () => string;
  canGoBack: () => boolean;
  goBack: () => void;
  canGoForward: () => boolean;
  goForward: () => void;
  loadURL: (url: string) => Promise<void>;
  executeJavaScript: (code: string, userGesture?: boolean) => Promise<unknown>;
  capturePage: (rect?: { x: number; y: number; width: number; height: number }) => Promise<{ toDataURL: () => string; isEmpty: () => boolean }>;
  focus: () => void;
  setAudioMuted: (muted: boolean) => void;
};

/** A hidden pane's webview makes no sound: muted (also Web Audio), its playing media paused, and back on when shown. */
function quietWebview(wv: WebviewEl, on: boolean) {
  try {
    wv.setAudioMuted(on);
  } catch {
    // not attached yet: dom-ready runs this again
  }
  wv.executeJavaScript(`(${quietInPage.toString()})(${on})`).catch(() => {});
}

/** The screenshot of a picked element: what is in view of it, with a little room around, as a PNG file. */
async function shotOf(wv: WebviewEl, p: Picked, n: number): Promise<File | null> {
  const v = p.visible;
  if (!v) return null;
  try {
    // The page took its overlay away; let it paint once more before the picture.
    await wv.executeJavaScript("new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(1))))");
    const pad = 6;
    const x = Math.max(0, v.x - pad);
    const y = Math.max(0, v.y - pad);
    const rect = { x, y, width: Math.min(p.viewport.width - x, v.width + pad * 2), height: Math.min(p.viewport.height - y, v.height + pad * 2) };
    if (rect.width < 1 || rect.height < 1) return null;
    const img = await wv.capturePage(rect);
    if (img.isEmpty()) return null;
    const blob = await (await fetch(img.toDataURL())).blob();
    return new File([blob], `element-${n}.png`, { type: "image/png" });
  } catch {
    return null;
  }
}


/** `onFail`: whether the page failed to load (App forgets such a preview on close, so no chip points to a dead page). */
export function ArtifactPane({ preview: given, onClose, hidden, onFail, taskId, onList, onWhere }: { preview: Preview; onClose: () => void; hidden?: boolean; onFail?: (failed: boolean) => void; taskId: string; /** Shows the task's list of pages and dev servers (PreviewList.tsx). */ onList?: () => void; /** The address the desktop app's webview moved to (a link, the address bar), so the tab is named by it. */ onWhere?: (url: string) => void }) {
  // A share link (taskdesk://netshare/<id>, web/netlinks.ts) shows at this client's own address for it.
  const preview = useMemo(() => ({ ...given, url: previewUrlHere(given.url, location.origin) }), [given]);
  const tr = useT();
  const tn = useTN();
  const ref = useRef<WebviewEl | null>(null);
  const [title, setTitle] = useState(preview.label || t(isArtifact(preview.url) ? "Claude artifact" : "Local browser"));
  const shown = canPreview(preview.url);
  // A task's files: an <iframe> that talks with the page's own script (framehost.ts), not a webview.
  const outside = outsideFramed(preview.url);
  const framed = inFrame(preview.url) || outside;
  // Another site in a browser: shown only once the site said it allows frames; else the server browser shows it
  // (server mode, in the panel next to the chat) or the person opens it in their own browser.
  const [frameOk, setFrameOk] = useState<boolean | null>(null);
  useEffect(() => {
    if (!outside) return;
    let live = true;
    setFrameOk(null);
    api.frameCheck(preview.url).then(
      (r) => live && setFrameOk(r.ok),
      () => live && setFrameOk(false),
    );
    return () => {
      live = false;
    };
  }, [outside, preview.url]);
  useEffect(() => {
    if (outside && frameOk === false) setLoading(false);
    if (outside && frameOk === false && isServerMode()) window.dispatchEvent(new CustomEvent("taskdesk:browser", { detail: preview.url }));
  }, [outside, frameOk, preview.url]);
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const [frameUrl, setFrameUrl] = useState("");
  const [frameLoad, setFrameLoad] = useState<{ key: number; source?: string; src?: string }>({ key: 0 });
  // The frame's own history (a sandboxed frame's history is not readable from here): the pages it showed, and where
  // Back and Forward stand in it. `jump` is the page a Back or Forward is loading, so its arrival is no new step.
  const hist = useRef<{ list: string[]; at: number; jump: string | null }>({ list: [], at: -1, jump: null });
  const host = useRef<FrameHost | null>(null);
  // The page has Taskdesk's script (an HTML page; not a PDF or an image): only then can it pick.
  const [talks, setTalks] = useState(false);
  const [loading, setLoading] = useState(shown);
  const [signIn, setSignIn] = useState(false);
  const [account, setAccount] = useState(false);
  const [done, setDone] = useState("");
  // Where the page is: Back, Forward and Start page (the page the agent opened) are on only when they lead somewhere.
  const [nav, setNav] = useState({ back: false, forward: false, away: false });
  // The address bar (like a browser's): the page's address, or what the person types until ↵ or Esc.
  const [here, setHere] = useState("");
  const onWhereRef = useRef(onWhere);
  onWhereRef.current = onWhere;
  useEffect(() => {
    onWhereRef.current?.(here);
  }, [here]);
  // The page did not load (its server is down, a wrong port, or an upstream HTTP error): say so instead of a blank pane.
  const [failed, setFailed] = useState("");
  const [failedDetail, setFailedDetail] = useState("");
  const failedRef = useRef("");
  const afterStartRef = useRef(false);
  // Electron throws when reload() runs before the webview emitted dom-ready. Each new webview (a new address) starts
  // not ready; a Reload before then waits (only one) and runs at dom-ready, and the Reload button is off until then.
  const [ready, setReady] = useState(false);
  const pending = useRef(false);
  // Hidden (another task is open): its page makes no sound (web/quiet.ts). A ref, so a page that loads later hears it.
  const hiddenRef = useRef(!!hidden);
  hiddenRef.current = !!hidden;
  const reload = () => {
    if (framed) {
      setLoading(true);
      // Mount a new frame at the current address. Setting its src to the same URL with a fragment can skip loading.
      setFrameLoad(({ key }) => ({ key: key + 1, source: preview.url, src: frameUrl || frameSrc(preview.url) }));
      return;
    }
    const wv = ref.current;
    if (!wv) return;
    if (!ready) {
      pending.current = true;
      return;
    }
    try {
      wv.reload();
    } catch {
      pending.current = true;
    }
  };

  // A newer version of the same page (the agent opened it again, or its file changed: server/previewwatch.ts): load
  // the agent's page again at once, no click. The address is the same, so nothing else would load it. A new address
  // mounts a new frame by itself. A pane without a rev yet (kept from before) starts at the time it loaded: a rev is a
  // file's time or an open's time, so a later one is a newer version.
  const seenRev = useRef({ url: given.url, rev: given.rev ?? Date.now() });
  useEffect(() => {
    const was = seenRev.current;
    if (given.rev === undefined) return;
    seenRev.current = { url: given.url, rev: given.rev };
    if (was.url !== given.url || given.rev <= was.rev) return;
    if (framed) {
      setLoading(true);
      setFrameLoad(({ key }) => ({ key: key + 1, source: preview.url, src: frameSrc(preview.url) }));
    } else reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [given.url, given.rev]);

  // The element picker (picker.ts): P or the pointer button; a click in the page puts the element into the reply box.
  // Each run has its number: a page that navigates away mid-pick never answers, and a late answer of an old run is dropped.
  const [picking, setPicking] = useState(false);
  const run = useRef(0);
  const picked = useRef(0);
  // After each pick (already in the reply box): the comment field right at it (like a comment on a design). ↵ puts the
  // comment next to the element in the reply box, esc or an empty ↵ leaves it without one. Picking goes on until Done,
  // P or esc in the page.
  const [ask, setAsk] = useState<{ pick: Picked; done: (note: string | null) => void } | null>(null);
  const askRef = useRef(ask);
  askRef.current = ask;
  const askNote = (pick: Picked) => new Promise<string | null>((done) => setAsk({ pick, done: (note) => (setAsk(null), done(note)) }));
  const stopPick = () => {
    if (!run.current) return;
    run.current = 0;
    setPicking(false);
    ask?.done(null);
    if (framed) host.current?.stop();
    else void ref.current?.executeJavaScript(pickScript({ stop: true })).catch(() => {});
  };
  const startPick = async () => {
    if (framed) return startFramePick();
    const wv = ref.current;
    if (!wv || !ready || run.current) return;
    const mine = Date.now();
    run.current = mine;
    setPicking(true);
    try {
      wv.focus();
      for (;;) {
        const got = (await wv.executeJavaScript(pickScript(), true)) as Picked | null;
        if (run.current !== mine || !got) break;
        const file = await shotOf(wv, got, picked.current + 1);
        // Into the reply box at once; the comment field after it is optional (its text goes next to the element).
        picked.current++;
        window.dispatchEvent(new CustomEvent<PickedDetail>(PICKED_EVENT, { detail: { taskId, pick: got, file } }));
        const note = await askNote(got);
        if (run.current !== mine) break;
        if (note) window.dispatchEvent(new CustomEvent<PickNoteDetail>(PICK_NOTE_EVENT, { detail: { taskId, pick: got, note } }));
        // The keys go back to the page (↑ ↓, Enter, Esc) for the next pick.
        setTimeout(() => run.current === mine && wv.focus(), 60);
      }
    } catch {
      // The page went away (navigated, closed): nothing was picked.
    } finally {
      if (run.current === mine) {
        run.current = 0;
        setPicking(false);
      }
    }
  };
  const startFramePick = async () => {
    const h = host.current;
    const f = frameRef.current;
    if (!h || !f || !ready || !talks || run.current) return;
    const mine = Date.now();
    run.current = mine;
    setPicking(true);
    try {
      h.focus();
      for (;;) {
        const got = await h.pick();
        if (run.current !== mine || !got) break;
        // The picture first: frameShot takes it from the window, the comment field must not be in it.
        const file = await frameShot(f, got, picked.current + 1);
        // Into the reply box at once; the comment field after it is optional (its text goes next to the element).
        picked.current++;
        window.dispatchEvent(new CustomEvent<PickedDetail>(PICKED_EVENT, { detail: { taskId, pick: got, file } }));
        const note = await askNote(got);
        if (run.current !== mine) break;
        if (note) window.dispatchEvent(new CustomEvent<PickNoteDetail>(PICK_NOTE_EVENT, { detail: { taskId, pick: got, note } }));
        setTimeout(() => run.current === mine && h.focus(), 60);
      }
    } finally {
      if (run.current === mine) {
        run.current = 0;
        setPicking(false);
      }
    }
  };
  // The iframe's talk: its title and address; a new page ends a running pick (its answer never comes).
  useEffect(() => {
    if (!framed) return;
    const h = new FrameHost(() => frameRef.current, {
      onPage: (t, said) => {
        // The page says where it is; it could say anything (a javascript: address for Reload or Open). Only an
        // address under this preview's own token counts.
        const u = framePlace(preview.url, said);
        if (!u) return;
        setTalks(true);
        if (hiddenRef.current) h.quiet(true);
        rememberPreview(u, t);
        if (t) setTitle(t.slice(0, 200));
        const hs = hist.current;
        const page = u.split("#")[0];
        if (hs.jump === page) hs.jump = null;
        else if (hs.list[hs.at] !== page) {
          hs.list = [...hs.list.slice(0, hs.at + 1), page];
          hs.at = hs.list.length - 1;
        }
        setFrameUrl((old) => {
          if (old && old.split("#")[0] !== u.split("#")[0] && run.current) {
            run.current = 0;
            setPicking(false);
            h.stop();
          }
          return u;
        });
      },
    });
    host.current = h;
    return () => {
      h.dispose();
      host.current = null;
    };
  }, [framed, preview.url]);
  // A widget page's buttons (taskdesk.prompt, web/widget.ts) put their text into the reply box, as in the chat card;
  // only from this pane's own frame, and never sent by itself.
  useEffect(() => {
    if (!framed) return;
    const on = (e: MessageEvent) => {
      if (!frameRef.current || e.source !== frameRef.current.contentWindow) return;
      const id = (e.data as { taskdeskWidget?: unknown } | null)?.taskdeskWidget;
      const m = typeof id === "string" ? readWidgetMsg(e.data, id) : null;
      if (m && "prompt" in m) window.dispatchEvent(new CustomEvent("taskdesk:draft", { detail: { taskId, text: m.prompt } }));
    };
    window.addEventListener("message", on);
    return () => window.removeEventListener("message", on);
  }, [framed, taskId]);
  useEffect(() => {
    if (!framed) return;
    const hs = hist.current;
    setNav({ back: hs.at > 0, forward: hs.at < hs.list.length - 1, away: !!frameUrl && frameUrl.split("#")[0] !== new URL(frameSrc(preview.url), location.href).href.split("#")[0] });
  }, [framed, frameUrl, preview.url]);

  // The screenshot button (⇧⌘S): the person drags over an area (a click takes the whole view); its picture goes
  // straight into the reply box, and a short note at the bottom says so.
  const [marking, setMarking] = useState(false);
  const [flashKey, setFlashKey] = useState(0);
  const [shooting, setShooting] = useState(false);
  const takeShot = async (area: Rect) => {
    setMarking(false);
    if (shooting) return;
    setShooting(true);
    try {
      // The layer is gone before the picture: let the window paint once more.
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const name = shotName(new Date());
      let file: File | null = null;
      if (framed) {
        if (frameRef.current) file = await frameViewShot(frameRef.current, name, area);
      } else if (ref.current) {
        const v = (ref.current as unknown as HTMLElement).getBoundingClientRect();
        const rect = { x: Math.round(area.x - v.left), y: Math.round(area.y - v.top), width: Math.round(area.width), height: Math.round(area.height) };
        const img = await ref.current.capturePage(rect);
        if (!img.isEmpty()) file = new File([await (await fetch(img.toDataURL())).blob()], name, { type: "image/png" });
      }
      if (file) {
        setFlashKey((k) => k + 1);
        attachShot(taskId, file, flashNote, t);
      } else flashNote(t("No screenshot: this page cannot be captured here."));
    } catch {
      flashNote(t("No screenshot: this page cannot be captured here."));
    } finally {
      setShooting(false);
    }
  };
  const startShot = () => {
    if (!ready || shooting) return;
    if (run.current) pickRef.current.stopPick();
    setMarking((m) => !m);
  };
  const canShot = framed ? canCapture() : !!desktop;
  const shotRef = useRef(startShot);
  shotRef.current = startShot;
  useEffect(() => {
    if (hidden) return;
    const on = () => shotRef.current();
    window.addEventListener(PREVIEW_SHOT, on);
    return () => window.removeEventListener(PREVIEW_SHOT, on);
  }, [hidden]);
  useEffect(() => setMarking(false), [preview.url, hidden]);
  const pickRef = useRef({ startPick, stopPick });
  pickRef.current = { startPick, stopPick };
  const togglePick = () => (setMarking(false), run.current ? pickRef.current.stopPick() : void pickRef.current.startPick());
  // P (App) toggles it on the shown preview; Esc in Taskdesk's own page stops it too (in the page the picker has its own).
  useEffect(() => {
    if (hidden || !shown) return;
    const onToggle = () => (run.current ? pickRef.current.stopPick() : void pickRef.current.startPick());
    window.addEventListener(ELEMENT_PICK, onToggle);
    return () => window.removeEventListener(ELEMENT_PICK, onToggle);
  }, [hidden, shown]);
  useEffect(() => {
    if (!picking) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopImmediatePropagation();
      // In the comment field: only that pick goes; picking goes on.
      if (askRef.current) askRef.current.done(null);
      else pickRef.current.stopPick();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [picking]);
  // Hidden: the page's sound pauses; shown again, it plays on. A page not ready yet hears it when it is (above).
  const quietWas = useRef(false);
  useEffect(() => {
    const on = !!hidden;
    if (on === quietWas.current) return;
    quietWas.current = on;
    if (framed) host.current?.quiet(on);
    else if (ref.current && ready) quietWebview(ref.current, on);
  }, [hidden, framed, ready]);
  // Hidden (another task) or another page: the pick ends.
  useEffect(() => {
    if (hidden) pickRef.current.stopPick();
  }, [hidden]);
  useEffect(() => () => pickRef.current.stopPick(), [preview.url]);

  // A new page starts with its label; the same page with a new label keeps the title its page told (a file preview).
  const lastUrl = useRef("");
  useEffect(() => {
    const same = lastUrl.current === preview.url;
    lastUrl.current = preview.url;
    if (same && framed && talks) return;
    setTitle(preview.label || t(isArtifact(preview.url) ? "Claude artifact" : "Local browser"));
    if (!same) setLoading(canPreview(preview.url));
  }, [preview.url, preview.label]);

  useEffect(() => {
    setReady(false);
    failedRef.current = "";
    setFailed("");
    setFailedDetail("");
    afterStartRef.current = false;
    setHere("");
    pending.current = false;
    if (framed) {
      setFrameUrl("");
      setFrameLoad((load) => load.src ? { key: load.key } : load);
      hist.current = { list: [], at: -1, jump: null };
      return;
    }
    const wv = ref.current;
    if (!wv) return;
    const onReady = () => {
      setReady(true);
      if (hiddenRef.current) quietWebview(wv, true);
      if (!pending.current) return;
      pending.current = false;
      try {
        wv.reload();
      } catch {
        // detached again
      }
    };
    const onTitle = (e: Event) => {
      const t = String((e as Event & { title?: string }).title ?? "");
      const login = /anmeld|log ?in|sign ?in/i.test(t);
      setSignIn(login);
      if (t && !login && !/^claude( artifact)?$/i.test(t.trim())) setTitle(t.replace(/\s*[|–-]\s*Claude$/, ""));
    };
    // A load keeps the "not running" screen of a failed one until a page arrives (did-navigate below): a retry (back
    // on the tab, online again, Reload) that fails again must not flash the loading state between two dead screens.
    const onStart = () => {
      setLoading(true);
      // A new page: a running pick is gone with the old one.
      if (run.current) {
        run.current = 0;
        setPicking(false);
      }
    };
    const sync = () => {
      try {
        const url = wv.getURL();
        setNav({ back: wv.canGoBack(), forward: wv.canGoForward(), away: !!url && url !== preview.url });
        if (url) {
          setHere(url);
          rememberPreview(url, wv.getTitle());
        }
      } catch {
        // not attached yet
      }
    };
    const onStop = () => {
      setLoading(false);
      sync();
      if (/^HTTP_50[234]$/.test(failedRef.current)) {
        void wv
          .executeJavaScript("document.contentType?.startsWith('text/plain') ? (document.body?.innerText || '').slice(0, 500) : ''")
          .then((txt) => {
            if (typeof txt === "string" && failedRef.current) setFailedDetail(shareErrorDetail(txt));
          })
          .catch(() => {});
      }
    };
    // -3 is an aborted load (a redirect or a new navigation), not a failure.
    const onFail = (e: Event) => {
      const f = e as Event & { errorCode?: number; errorDescription?: string; isMainFrame?: boolean };
      if (f.isMainFrame === false || f.errorCode === -3) return;
      const next = f.errorDescription || "the page did not load";
      failedRef.current = next;
      setFailed(next);
      setFailedDetail("");
    };
    // Taskdesk's share proxy returns HTTP 502/503/504 on upstream failures: Electron does not
    // emit did-fail-load for HTTP errors, only did-navigate with httpResponseCode. Show the dead-server state instead
    // of a blank white pane.
    const onNavigate = (e: Event) => {
      const code = (e as Event & { httpResponseCode?: number }).httpResponseCode;
      const next = code === 502 || code === 503 || code === 504 ? `HTTP_${code}` : "";
      failedRef.current = next;
      setFailed(next);
      if (!next) {
        setFailedDetail("");
        setDevErr(null);
        afterStartRef.current = false;
      }
      sync();
    };
    wv.addEventListener("dom-ready", onReady);
    wv.addEventListener("page-title-updated", onTitle);
    wv.addEventListener("did-start-loading", onStart);
    wv.addEventListener("did-stop-loading", onStop);
    wv.addEventListener("did-fail-load", onFail);
    wv.addEventListener("did-navigate", onNavigate);
    wv.addEventListener("did-navigate-in-page", sync);
    return () => {
      wv.removeEventListener("dom-ready", onReady);
      wv.removeEventListener("did-navigate", onNavigate);
      wv.removeEventListener("did-navigate-in-page", sync);
      wv.removeEventListener("page-title-updated", onTitle);
      wv.removeEventListener("did-start-loading", onStart);
      wv.removeEventListener("did-stop-loading", onStop);
      wv.removeEventListener("did-fail-load", onFail);
    };
  }, [preview.url]);

  const go = (to: "back" | "forward" | "start") => {
    if (framed) {
      if (to === "start") {
        setLoading(true);
        setFrameLoad(({ key }) => ({ key: key + 1 }));
        return;
      }
      const hs = hist.current;
      const at = hs.at + (to === "back" ? -1 : 1);
      const f = frameRef.current;
      if (!f || at < 0 || at >= hs.list.length) return;
      hs.at = at;
      hs.jump = hs.list[at];
      setLoading(true);
      f.src = hs.list[at];
      return;
    }
    const wv = ref.current;
    if (!wv) return;
    try {
      if (to === "back" && wv.canGoBack()) wv.goBack();
      else if (to === "forward" && wv.canGoForward()) wv.goForward();
      else if (to === "start") void wv.loadURL(preview.url).catch(() => {});
    } catch {
      // not attached yet
    }
  };
  const goRef = useRef(go);
  goRef.current = go;

  const reloadRef = useRef(reload);
  reloadRef.current = reload;
  // The dev server this page belongs to (the task's .taskdesk/launch.json, server/devservers.ts): Taskdesk starts and
  // restarts it in one click. Looked up again when the page fails or when entering the chat, so a running server counts.
  const [dev, setDev] = useState<DevServer | null>(null);
  const [devBusy, setDevBusy] = useState<"" | "start" | "restart">("");
  const [devErr, setDevErr] = useState<{ error: string; log: string } | null>(null);
  useEffect(() => {
    setDevErr(null);
  }, [taskId, preview.url]);
  useEffect(() => {
    if (framed || !shown || !taskId || !/^https?:\/\//.test(preview.url)) return setDev(null);
    let gone = false;
    api.devServers(taskId).then((l) => !gone && setDev(devServerFor(preview.url, l.servers)), () => !gone && setDev(null));
    return () => {
      gone = true;
    };
  }, [taskId, preview.url, framed, shown, failed !== "", !!hidden]);
  // A configured dev server that is already running (or just started on TCP) but whose page still fails HTTP: surface
  // the real upstream error and recent server logs instead of silently looping back to "Start server".
  useEffect(() => {
    if (!dev || !dev.running || !failed || devBusy) return;
    let gone = false;
    const msg =
      failedDetail && !isNotListeningDetail(failedDetail)
        ? failedDetail
        : afterStartRef.current
          ? tr("The server started, but the page still did not load ({error}).", { error: failed })
          : tr("The server is running, but the page did not load ({error}).", { error: failed });
    setDevErr((prev) => ({ error: msg, log: prev?.log ?? "" }));
    api.devServerLogs(taskId, dev.name).then(
      (r) => !gone && setDevErr({ error: msg, log: logTail(r.log) }),
      () => !gone && setDevErr((prev) => prev ?? { error: msg, log: "" }),
    );
    return () => {
      gone = true;
    };
  }, [taskId, dev?.name, dev?.running, failed, failedDetail, devBusy, tr]);
  const runDev = async (kind: "start" | "restart") => {
    if (!dev || devBusy) return;
    setDevBusy(kind);
    setDevErr(null);
    setFailedDetail("");
    try {
      const r = kind === "start" ? await api.devServerStart(taskId, dev.name) : await api.devServerRestart(taskId, dev.name);
      if (r.ok) {
        afterStartRef.current = true;
        failedRef.current = "";
        setFailed("");
        setDev((d) => (d ? { ...d, running: true, url: r.url ?? d.url, port: r.port ?? d.port } : d));
        const movedTo = devStartTarget(r.url, preview.url, location.origin);
        if (movedTo) void ref.current?.loadURL(movedTo).catch(() => {});
        else reload();
      } else setDevErr({ error: r.error ?? tr("The server did not start."), log: logTail(r.log) });
    } catch (e) {
      setDevErr({ error: (e as Error).message, log: "" });
    } finally {
      setDevBusy("");
    }
  };
  const dead = Boolean(failed || (dev && !dev.running));
  useEffect(() => {
    onFail?.(dead);
  }, [dead, onFail]);
  // Returning to a chat whose preview failed to load (e.g. brief offline/reconnect): try reloading once automatically.
  const wasHidden = useRef(!!hidden);
  useEffect(() => {
    const entered = wasHidden.current && !hidden;
    wasHidden.current = !!hidden;
    if (entered && shown && dead) reloadRef.current();
  }, [hidden, shown, dead]);
  useEffect(() => {
    if (hidden || !shown || !dead) return;
    const onOnline = () => reloadRef.current();
    window.addEventListener("online", onOnline);
    return () => window.removeEventListener("online", onOnline);
  }, [hidden, shown, dead]);
  const runDevRef = useRef(runDev);
  runDevRef.current = runDev;
  useEffect(() => {
    if (hidden || !dev) return;
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e) || !isDevRestartKey(e)) return;
      e.preventDefault();
      void runDevRef.current("restart");
    };
    const onEv = () => void runDevRef.current("restart");
    window.addEventListener("keydown", onKey);
    window.addEventListener(DEV_RESTART, onEv);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener(DEV_RESTART, onEv);
    };
  }, [hidden, dev]);
  // Full screen is the side panel's (RightPanel.tsx, ⇧V): its tabs stay on screen.
  const full = false;
  useEffect(() => {
    if (hidden || !shown) return;
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e)) return;
      const to = previewNavKey(e);
      if (!to) return;
      e.preventDefault();
      goRef.current(to);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [hidden, shown]);

  /** ↵ in the address bar: a task's file page opens in the pane (a path is read in the local browser's folder); a web page
   *  opens in the desktop app's webview, else in the person's browser (a sandboxed frame cannot show other sites). */
  const openAddress = (text: string) => {
    const want = text.trim();
    if (!want) return;
    // Words (not an address or a file path): a Google search, as in a browser's address bar.
    if (!looksLikeUrl(want) && (/\s/.test(want) || !/[./]/.test(want))) {
      const q = searchUrl(want);
      if (framed) openExternal(q);
      else {
        try {
          void ref.current?.loadURL(q).catch(() => {});
        } catch {
          // not attached yet
        }
      }
      return;
    }
    if (framed) {
      const start = new URL(frameSrc(preview.url), location.href);
      const scope = /^\/preview\/[\w-]+\//.exec(start.pathname)?.[0] ?? "/";
      const inside = /^[a-z]+:\/\//i.test(want) ? want : new URL(want.replace(/^\/+/, ""), new URL(scope, start)).href;
      const u = framePlace(preview.url, inside);
      if (u && frameRef.current) {
        const current = frameUrl || start.href;
        if (u.split("#")[0] !== current.split("#")[0]) setLoading(true);
        frameRef.current.src = u;
        return;
      }
      if (/^https?:\/\//i.test(want)) openExternal(want);
      return;
    }
    const url = addressOrSearch(want);
    if (!/^https?:\/\//i.test(url)) return;
    try {
      void ref.current?.loadURL(url).catch(() => {});
    } catch {
      // not attached yet
    }
  };
  const current = () => {
    if (framed) return frameUrl || new URL(frameSrc(preview.url), location.href).href;
    try {
      return ref.current?.getURL() || preview.url;
    } catch {
      return preview.url;
    }
  };
  const copyPreviewLink = async () => {
    try {
      // Share the portable link rather than the address of this client's mesh proxy.
      await navigator.clipboard.writeText(given.url.startsWith("taskdesk://netshare/") ? given.url : current());
      flashNote(tr("Link copied"));
    } catch {
      flashNote(tr("Could not copy the link."));
    }
  };

  // A widget page (the agent's `widget` tool): its title instead of the address bar and no back/forward (one page).
  const widgetPage = isWidgetPreview(preview.url);
  return (
    <aside className={`preview${full ? " full" : ""}`} hidden={hidden}>
      <div className="preview-head">
        {onList ? (
          <IconButton size="sm" onClick={onList} tip={tr("All pages and dev servers of this chat")} label={tr("All pages and dev servers of this chat")}>
            <I.listView />
          </IconButton>
        ) : (
          <span className="artifact-icon sm">
            <I.artifact />
          </span>
        )}
        {shown && !widgetPage ? (
          <Omnibox
            className="preview-address"
            value={framed ? frameUrl || new URL(frameSrc(preview.url), location.href).href : here || preview.url}
            show={(u) => shownAddress(u, preview.url)}
            title={title}
            placeholder={tr("Search Google or type an address")}
            history={(q) => {
              // A task's files: only pages under this preview's folder; else only pages that are no task's files.
              const scope = framed ? new URL(/^\/preview\/[\w-]+\//.exec(new URL(frameSrc(preview.url), location.href).pathname)?.[0] ?? "/", location.href).href : null;
              return matches(previewHistory().filter((e) => (scope ? e.url.startsWith(scope) : !isFilePreview(e.url))), q, Date.now());
            }}
            searchLabel={(q) => tr("Search Google for “{q}”", { q })}
            onGo={(text) => openAddress(text)}
            onForget={forgetPreview}
          />
        ) : (
          <span className="preview-title" title={widgetPage ? preview.label || title : preview.url}>
            {widgetPage ? preview.label || title : title}
          </span>
        )}
        {!widgetPage && (<>
        <IconButton disabled={!nav.back} onClick={() => go("back")} tip={tr("Back · ⌘[ or ⌘←")} label={tr("Back")}>
          <I.back />
        </IconButton>
        <IconButton disabled={!nav.forward} onClick={() => go("forward")} tip={tr("Forward · ⌘] or ⌘→")} label={tr("Forward")}>
          <I.forward />
        </IconButton>
        <IconButton
          
          disabled={!nav.away}
          onClick={() => go("start")}
          tip={tr("Back to the page the agent opened · ⌘↑")} label={tr("Back to the page the agent opened")}
        >
          <I.home />
        </IconButton>
        </>)}
        {desktop && !framed && isArtifact(preview.url) && (
          <IconButton on={account} className={account ? "on" : undefined} onClick={() => setAccount((a) => !a)} label={tr("Change claude.ai account")}>
            <I.user />
          </IconButton>
        )}
        {shown && (
          <IconButton
            on={picking}
            className={picking ? "on" : undefined}
            disabled={!ready || (framed && !talks)}
            onClick={togglePick}
            tip={picking ? tr("Stop picking · esc") : tr("Pick an element · P")}
            label={picking ? tr("Stop picking") : tr("Pick an element")}
          >
            <I.pick />
          </IconButton>
        )}
        {shown && canShot && (
          <IconButton
            on={marking}
            className={marking ? "on" : undefined}
            disabled={!ready || shooting}
            onClick={startShot}
            tip={marking ? tr("Cancel the screenshot · esc") : tr("Screenshot of an area, into the chat · ⇧⌘S")}
            label={tr("Screenshot")}
          >
            <I.camera />
          </IconButton>
        )}
        {dev && (
          <IconButton
            disabled={!!devBusy}
            onClick={() => void runDev("restart")}
            tip={tr("Restart server “{name}” · ⌥⇧R", { name: dev.name })}
            label={tr("Restart server")}
          >
            <I.server />
          </IconButton>
        )}
        <IconButton tip={tr("Copy link")} label={tr("Copy link")} onClick={() => void copyPreviewLink()}>
          <I.copy />
        </IconButton>
        <IconButton disabled={!ready} onClick={() => reload()} tip={tr("Reload")} label={tr("Reload")}>
          <I.reload />
        </IconButton>
        <IconButton
          
          onClick={() => openExternal(current())}
          tip={tr("Open in your browser")} label={tr("Open in your browser")}
        >
          <I.external />
        </IconButton>
      </div>
      {picking && (
        <div className="preview-note pick-note">
          <span>
            {tn("{click}, then say what to change. {up} {down}: parent, child · {esc}: stop", {
              click: <b>{tr("Click an element or drag over an area")}</b>,
              up: <Kbd>↑</Kbd>,
              down: <Kbd>↓</Kbd>,
              esc: <Kbd>esc</Kbd>,
            })}
          </span>
          <Button size="sm" onClick={stopPick}>
            {tr("Done")}
          </Button>
        </div>
      )}
      {(signIn || account) && (
        <div className="preview-note">
          {signIn && !desktop && tr("Sign in to claude.ai once here. Taskdesk keeps this sign-in for all artifacts.")}
          {signIn && desktop && `${tr("This artifact needs a claude.ai sign-in.")} `}
          {account && !signIn && `${tr("Show the artifact with another claude.ai account.")} `}
          <ChromeSignIn
            onDone={(name) => {
              setDone(name);
              setAccount(false);
              setSignIn(false);
              reload();
            }}
          />
          {signIn && desktop && <span className="muted"> {tr("Or sign in on the page below.")}</span>}
        </div>
      )}
      {done && !signIn && !account && (
        <div className="preview-note ok" onAnimationEnd={() => setDone("")}>
          {tr("Signed in with Chrome profile “{name}”.", { name: done })}
        </div>
      )}
      {shown && dead && (() => {
        // The page did not load (or its configured dev server is stopped): an empty state in the pane's place.
        const upstreamErr = failedDetail && !isNotListeningDetail(failedDetail) ? failedDetail : "";
        const runningFail = Boolean(dev?.running && failed);
        const why = failed ? localBrowserFailure(preview.url, failed, runningFail || Boolean(upstreamErr)) : "stopped";
        const where = localBrowserAddress(preview.url);
        const askUrl = given.url.startsWith("taskdesk://netshare/") ? given.url : preview.url;
        const shownErr = dev ? devErr : upstreamErr ? { error: upstreamErr, log: "" } : null;
        return (
          <Empty
            page
            className="preview-dead"
            icon={<I.unplugged />}
            title={why === "stopped" ? tr("This page's server is not running") : why === "local" ? tr("This page on your computer does not answer") : tr("This page did not load")}
            actions={
              <>
                {shownErr && (
                  <div className="preview-dead-fail" role="alert">
                    <span>{shownErr.error}</span>
                    {shownErr.log && <pre>{shownErr.log}</pre>}
                  </div>
                )}
                {dev ? (
                  devErr || runningFail ? (
                    <div className="preview-dead-row">
                      <Button
                        variant="primary"
                        size="sm"
                        icon={<I.sparkle />}
                        onClick={() =>
                          window.dispatchEvent(
                            new CustomEvent("taskdesk:send", {
                              detail: {
                                taskId,
                                text: devFixAsk({
                                  name: dev.name,
                                  url: askUrl,
                                  error: devErr?.error ?? (upstreamErr || failed),
                                  log: devErr?.log ?? "",
                                  running: dev.running,
                                }),
                              },
                            }),
                          )
                        }
                      >
                        {tr("Ask the agent to fix it")}
                      </Button>
                      <Button
                        size="sm"
                        icon={dev.running ? <I.reload /> : <I.play />}
                        busy={devBusy === (dev.running ? "restart" : "start")}
                        disabled={!!devBusy}
                        onClick={() => void runDev(dev.running ? "restart" : "start")}
                      >
                        {dev.running ? (devBusy === "restart" ? tr("Restarting…") : tr("Restart server")) : devBusy === "start" ? tr("Starting…") : tr("Start server")}
                      </Button>
                    </div>
                  ) : (
                    <div className="preview-dead-row">
                      <Button variant="primary" size="sm" icon={<I.play />} busy={devBusy === "start"} disabled={devBusy === "restart"} onClick={() => void runDev("start")}>
                        {devBusy ? tr("Starting…") : tr("Start server")}
                      </Button>
                      <Button size="sm" icon={<I.sparkle />} onClick={() => window.dispatchEvent(new CustomEvent("taskdesk:send", { detail: { taskId, text: restartAsk({ url: askUrl, label: preview.label ?? "" }) } }))}>
                        {tr("Ask the agent to start it")}
                      </Button>
                    </div>
                  )
                ) : (
                  <div className="preview-dead-row">
                    <Button
                      variant="primary"
                      size="sm"
                      icon={<I.sparkle />}
                      onClick={() =>
                        window.dispatchEvent(
                          new CustomEvent("taskdesk:send", {
                            detail: {
                              taskId,
                              text: restartAsk({ url: askUrl, label: preview.label ?? "", ...(upstreamErr ? { detail: upstreamErr } : {}) }),
                            },
                          }),
                        )
                      }
                    >
                      {upstreamErr ? tr("Ask the agent to fix it") : tr("Ask the agent to start it")}
                    </Button>
                  </div>
                )}
                <Button variant="ghost" size="sm" onClick={onClose}>
                  {tr("Close local browser")}
                </Button>
              </>
            }
          >
            {!dev && (
              <>
                {why === "stopped" && tr("Nothing answers at its address any more. The chat that started it may have stopped it when it was done.")}
                {why === "local" && tr("Is its server still running?")}
              </>
            )}
            {where && (
              <span className="preview-dead-addr" title={preview.url}>
                <Dot tone="warn" size="sm" />
                {where}
              </span>
            )}
          </Empty>
        );
      })()}
      {(!shown || (outside && frameOk === false)) && (
        <div className="preview-note">
          {tr("This page can't be shown here.")}{" "}
          {outside && isServerMode() && (
            <Button variant="ghost" size="sm" onClick={() => window.dispatchEvent(new CustomEvent("taskdesk:browser", { detail: preview.url }))}>
              {tr("Open in the server browser")}
            </Button>
          )}
          {safeHref(preview.url) && (
            <Button variant="primary" size="sm" onClick={() => openExternal(preview.url)}>
              {tr("Open in your browser")}
            </Button>
          )}
        </div>
      )}
      {shown && framed && (!outside || frameOk) && (
        <iframe
          ref={frameRef}
          key={`${preview.url}#${frameLoad.key}`}
          src={frameLoad.source === preview.url ? frameLoad.src : frameSrc(preview.url)}
          className={`preview-view preview-frame${loading ? " is-loading" : ""}`}
          title={title}
          sandbox={outside ? "allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads" : undefined}
          allow="clipboard-write; fullscreen"
          onLoad={() => {
            // A page with the script says so right after this (its own load); anything else stays without picking.
            setTalks(false);
            setLoading(false);
            setReady(true);
            setFailed("");
          }}
        />
      )}
      {ask && <PickComment pick={ask.pick} view={(framed ? frameRef.current : ref.current) as HTMLElement | null} onDone={ask.done} />}
      {shown && !framed && createElement("webview", {
        ref,
        key: preview.url,
        src: preview.url,
        partition: PREVIEW_OK.test(preview.url) ? "persist:claude" : "persist:web",
        allowpopups: "true",
        className: dead ? "preview-view is-dead" : "preview-view",
      })}
      {shown && loading && !dead && (
        <div className="preview-loading">
          <div className="preview-loading-label"><Shimmer aria-label={tr("Loading")}>{tr("Loading…")}</Shimmer></div>
        </div>
      )}
      {flashKey > 0 && <div key={flashKey} className="shot-flash" onAnimationEnd={() => setFlashKey(0)} />}
      {marking && <AreaSelect target={(framed ? frameRef.current : ref.current) as HTMLElement | null} onDone={(r) => void takeShot(r)} onCancel={() => setMarking(false)} />}
    </aside>
  );
}

/** The comment field at a pick in the local browser: a dashed frame on what was picked and a field below it (above when
 *  there is no room). ↵ adds the pick with the comment (empty is fine), esc or a click outside drops it. */
function PickComment({ pick, view, onDone }: { pick: Picked; view: HTMLElement | null; onDone: (note: string | null) => void }) {
  const tr = useT();
  const [text, setText] = useState("");
  const input = useRef<HTMLTextAreaElement | null>(null);
  useEffect(() => {
    input.current?.focus();
  }, []);
  if (!view) return null;
  const v = view.getBoundingClientRect();
  const b = pick.area ?? pick.visible ?? pick.rect;
  const x = v.left + Math.max(0, b.x);
  const y = v.top + Math.max(0, b.y);
  const w = Math.min(b.width, v.width - Math.max(0, b.x));
  const h = Math.min(b.height, v.height - Math.max(0, b.y));
  const W = Math.min(320, v.width - 16);
  const left = Math.max(v.left + 8, Math.min(x, v.right - W - 8));
  const below = y + h + 8 + 56 < v.bottom;
  const top = below ? y + h + 8 : Math.max(v.top + 8, y - 8 - 56);
  const what = pick.area ? tr("this area") : `<${pick.tag}>`;
  const send = () => onDone(text.trim());
  return (
    <div className="pick-comment-layer" onMouseDown={(e) => e.target === e.currentTarget && onDone(null)}>
      <div className="pick-comment-frame" style={{ left: x, top: y, width: w, height: h }} />
      <div className="pick-comment" style={{ left, top, width: W }}>
        <span className="pick-comment-icon" aria-hidden="true">
          <I.pick />
        </span>
        <Textarea
          bare
          ref={input}
          rows={1}
          value={text}
          placeholder={tr("In the chat. Comment on {what} (optional)", { what })}
          aria-label={tr("Comment for the agent")}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              send();
            } else if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              onDone(null);
            }
          }}
        />
        <IconButton size="sm" className="pick-comment-send" onClick={send} tip={tr("Add the comment · ↵")} label={tr("Add the comment")}>
          <I.arrowUp />
        </IconButton>
      </div>
    </div>
  );
}

/** The preview's address bar history, on this device (pages the preview showed, newest first). */
const PREVIEW_HISTORY = "previewHistory";
export function previewHistory(): HistEntry[] {
  try {
    const list = JSON.parse(localStorage.getItem(PREVIEW_HISTORY) ?? "[]");
    return Array.isArray(list) ? (list as HistEntry[]) : [];
  } catch {
    return [];
  }
}
function savePreviewHistory(list: HistEntry[]) {
  try {
    localStorage.setItem(PREVIEW_HISTORY, JSON.stringify(list.slice(0, 500)));
  } catch {
    // storage full or off: no history
  }
}
function rememberPreview(url: string, title: string) {
  const list = previewHistory();
  // The same page again within a minute (a reload, a title change) is one visit.
  const old = list.find((e) => e.url === url.split("#")[0]);
  if (old && Date.now() - old.last < 60_000) {
    if (title && old.title !== title) savePreviewHistory(list.map((e) => (e === old ? { ...e, title } : e)));
    return;
  }
  savePreviewHistory(recordVisit(list, url, title, Date.now()));
}
export function forgetPreview(url: string) {
  savePreviewHistory(previewHistory().filter((e) => e.url !== url));
}
