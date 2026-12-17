// The Taskdesk network's parts of Settings › Environments (server/mesh.ts, docs/mesh.md): the server's own network, no
// outside account. The page itself is web/Environments.tsx; these are its network pieces.
// Add phone / Add computer (its Add menu, keys P and C): a one-time code for a new device. The phone apps (iPhone and
// Android) scan it as a QR code, next to the phone app's download as a QR code too (GetPhoneApp.tsx), so nothing has to
// be copied to the phone; the desktop app gets it as text to paste on its start page (no QR: it is on a computer, not a
// camera). The code is valid for 30 minutes and is never shown again. The phone apps have the same page (ios
// DevicesView.swift, android DevicesScreen.kt).
// Advanced › Shared links (ports shared on the network) and SSH over the Taskdesk network (the desktop app's command).
import { useCallback, useEffect, useState } from "react";
import { api, type MeshShare } from "./api.ts";
import { GetAppTile, QrTile, TypeCodeHint, TypeCodeRow } from "./GetPhoneApp.tsx";
import { uiLocale, useT } from "./i18n.ts";
import { I } from "./icons.tsx";
import { Button, CloseX } from "./ui.tsx";

export type Join = { kind: "desktop" | "phone"; code: string; expires: string; short?: { address: string; code: string }; shortPort?: number };
export type MeshSsh = { addr: string; host: string; command: string };

const desktopMeshSsh = () => (window as Window & { taskdeskApp?: { meshSsh?: () => Promise<MeshSsh | null> } }).taskdeskApp?.meshSsh;

/** A one-time code for a new device: the phone's as a QR code, the computer's as text (copied at once). */
export function useMeshJoin(flash: (text: string) => void) {
  const tr = useT();
  const [join, setJoin] = useState<Join | null>(null);
  const [error, setError] = useState("");
  const [working, setWorking] = useState<Join["kind"] | null>(null);
  const add = useCallback(
    async (kind: Join["kind"]) => {
      setError("");
      setWorking(kind);
      try {
        const r = await api.meshJoin(kind);
        setJoin({ kind, code: r.code, expires: r.expires, short: r.short, shortPort: r.shortPort });
        // A computer's code goes to the clipboard at once (the browser may refuse without a fresh click: then Copy).
        if (kind === "desktop") navigator.clipboard.writeText(r.code).then(() => flash(tr("Code copied")), () => {});
      } catch (e) {
        setError((e as Error).message);
      } finally {
        setWorking(null);
      }
    },
    [flash, tr],
  );
  const close = useCallback(() => {
    // A phone code's typed form goes with the box (the QR code's key stays until it expires).
    setJoin((j) => {
      if (j?.short) api.meshJoinDrop().catch(() => {});
      return null;
    });
    setError("");
  }, []);
  return { join, error, working, add, close };
}

/** The code of a new device in a box of its own, under the page's head. */
export function JoinBox({ join, onClose, flash }: { join: Join; onClose: () => void; flash: (text: string) => void }) {
  const tr = useT();
  const copy = async () => {
    await navigator.clipboard.writeText(join.code);
    flash(tr("Code copied"));
  };
  const until = new Date(join.expires).toLocaleTimeString(uiLocale(), { hour: "2-digit", minute: "2-digit" });
  return (
    <div className="mgroup env-add-box">
      <div className="mgroup-head">
        <span className="mgroup-text">
          <span className="mgroup-title">{join.kind === "phone" ? tr("Add phone") : tr("Paste this code in the desktop app on the other computer")}</span>
        </span>
        <span className="mgroup-actions">
          <CloseX label={tr("Close")} tip={tr("Close · Esc")} onClick={onClose} />
        </span>
      </div>
      {join.kind === "phone" ? (
        <>
        <div className="mrow qr-tiles">
          <GetAppTile step={tr("1. Get the phone app")} />
          <QrTile step={tr("2. Scan this in the app")} text={join.code} alt={tr("Invite link for the Taskdesk network")}>
            <span>{tr("On the app's start screen: one scan connects and pairs.")}</span>
          </QrTile>
        </div>
        {join.short ? <TypeCodeRow short={join.short} /> : join.shortPort ? <TypeCodeHint port={join.shortPort} /> : null}
        </>
      ) : (
        <div className="mrow join-code">
          <code className="mono">{join.code}</code>
          <Button size="sm" onClick={() => void copy()} tip={tr("Paste it on the desktop app's start page, or in its menu: File › Server › Add Server…")}>
            <I.copy /> {tr("Copy")}
          </Button>
        </div>
      )}
      <p className="mgroup-note">{tr("Valid once, until {time}. Keep it private: whoever uses it acts as you.", { time: until })}</p>
    </div>
  );
}

/** The ports shared on the network that the person may see, with Open, Copy link and Stop. */
export function useMeshShares(flash: (text: string) => void, on: boolean) {
  const tr = useT();
  const [shares, setShares] = useState<MeshShare[] | null>(null);
  const [error, setError] = useState("");
  const [stopping, setStopping] = useState<string | null>(null);
  const load = useCallback(() => {
    api
      .meshShares()
      .then((r) => setShares(r.shares))
      .catch(() => setShares((s) => s ?? []));
  }, []);
  useEffect(() => {
    if (on) load();
  }, [on, load]);
  const stop = async (s: MeshShare) => {
    setStopping(s.id);
    try {
      await api.deleteMeshShare(s.id);
      flash(tr("Stopped sharing {label}", { label: s.label }));
      load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setStopping(null);
    }
  };
  const open = (s: MeshShare) => {
    const h = window.location.hostname.toLowerCase();
    const target =
      h === "127.0.0.1" || h === "localhost" || h === "taskdesk.localhost"
        ? `http://${s.id}.share.localhost${window.location.port ? `:${window.location.port}` : ""}/`
        : s.path;
    window.open(target, "_blank", "noopener,noreferrer");
  };
  const copy = async (s: MeshShare) => {
    await navigator.clipboard.writeText(s.link);
    flash(tr("Link copied"));
  };
  return { shares, error, stopping, open, copy, stop };
}

/** The desktop app's SSH command over the network (null outside the desktop app or without the network). */
export function useMeshSsh() {
  const [ssh, setSsh] = useState<MeshSsh | null>(null);
  useEffect(() => {
    const fn = desktopMeshSsh();
    if (!fn) return;
    fn()
      .then((r) => setSsh(r))
      .catch(() => {});
  }, []);
  return ssh;
}
