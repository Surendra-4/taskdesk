// ⇧I: pair the Taskdesk phone app (iPhone and Android) with this Taskdesk server, without a Mac or SSH. The phone
// reaches a server only over its Taskdesk network (docs/mesh.md, TAS-298): this page shows the phone invite link
// (POST /api/mesh/join, the same as Settings › Environments › Taskdesk network › Add phone) as a QR code to scan on the
// app's pairing screen (on the iPhone the Camera app opens it too); one scan connects and pairs. "Open in the app" for
// when this page is open in the phone's own browser. Beside it the app's download (the App Store) as a QR code too
// (GetPhoneApp.tsx), so nothing has to be copied to the phone.
// GET /api/mobile/pair says whether pairing works here: a computer without a server answers "The phone app needs a
// Taskdesk server." (409), a server without the network says so too; this page shows that sentence. On a computer that
// is connected to a server, the phone belongs to the server: this page says so and shows no code of this computer.
import { useEffect, useState } from 'react';
import { api } from './api.ts';
import { CloseButton, Surface, keyAway } from './surface.tsx';
import { Notice } from "./ui.tsx";
import { Button as UiButton } from "./components/ui/button.tsx";
import { buttonClass } from "./ui/classes.ts";
import { GetAppTile, QrTile, TypeCodeHint, TypeCodeRow } from './GetPhoneApp.tsx';
import { serverText, uiLocale, useT, useTN } from './i18n.ts';

// The server's pairing section. The old address on purpose: a server that is not updated yet knows only this one, a
// newer one sends it on to #/settings/phone (route.ts).
const SERVER_PAIRING = '#settings=iphone';

export function PairPhone({ onClose, serverHost }: { onClose: () => void; serverHost?: string | null }) {
  const tr = useT();
  const tn = useTN();
  // A computer connected to a server: the phone pairs with the server, not here.
  const showLocal = !serverHost;
  // The phone invite link of the Taskdesk network (a taskdesk://join code), its typed form and when it expires.
  const [link, setLink] = useState<{ url: string; expires: string; short?: { address: string; code: string }; shortPort?: number } | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!showLocal) return;
    let live = true;
    setError('');
    (async () => {
      // 409 without a server or without its network: the error says so ("The phone app needs a Taskdesk server.").
      const r = await api.mobilePair();
      if (!r.mesh) throw new Error(tr("The phone app needs a Taskdesk server."));
      // The person's own click (⇧I) makes the code; the server refuses an agent.
      const j = await api.meshJoin('phone');
      if (!live) return;
      setLink({ url: j.code, expires: j.expires, short: j.short, shortPort: j.shortPort });
    })().catch((e) => live && setError(serverText((e as Error).message)));
    return () => {
      live = false;
    };
  }, [showLocal]);

  // The dialog closes: its typed phone code goes with it.
  const hasShort = !!link?.short;
  useEffect(() => {
    if (!hasShort) return;
    return () => void api.meshJoinDrop().catch(() => {});
  }, [hasShort]);

  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (keyAway()) return;
      // An open ⓘ card takes Esc first (it closes only the card), so does a QR code shown full screen (QrCode.tsx).
      if (e.key !== 'Escape' || document.querySelector('.infotip.open, .qr-full')) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      onClose();
    };
    window.addEventListener('keydown', on, true);
    return () => window.removeEventListener('keydown', on, true);
  }, [onClose]);

  const openInApp = showLocal && link && (
    <UiButton asChild variant="default" size="sm" className={buttonClass("primary", "sm")}>
      <a href={link.url} data-tip={tr("On the phone itself: opens the connection in the Taskdesk app")}>
        {tr("Open in the app")}
      </a>
    </UiButton>
  );
  return (
    <Surface onClose={onClose} className="pair-dialog">
      <div className="mpage-head">
        <h2>{tr("Phone app")}</h2>
        <span className="mrow-fill" />
        {serverHost ? (
          <UiButton asChild variant="default" size="sm" className={buttonClass("primary", "sm")}>
            <a href={`${serverHost.startsWith('http') ? serverHost : `https://${serverHost}`}/${SERVER_PAIRING}`} target="_blank" rel="noreferrer" data-tip={tr("Your phone connects to the server, where your chats run")}>
              {tr("Open the server's code")}
            </a>
          </UiButton>
        ) : (
          openInApp
        )}
      </div>
      {serverHost && !showLocal && (
        <div className="mgroup">
          <div className="mrow qr-tiles">
            <GetAppTile />
          </div>
        </div>
      )}
      {serverHost && (
        <div className="mgroup">
          <div className="mrow set-row">
            <span className="set-label">
              {tn("Connects to {host}", { host: <span className="mono">{serverHost.replace(/^https?:\/\//, '')}</span> })}
            </span>
          </div>
        </div>
      )}
      {showLocal && (
        <div className="mgroup">
          <div className="mgroup-head" data-tip={tr("The device connects to this server's own network with it; no account needed")}>
            {tr("Scan it on the phone app's start screen, then confirm in the app")}
          </div>
          <p className="mgroup-note">{tr("iPhone: the Camera app opens the code too. Android: scan it on the app's own start screen, not with the camera app.")}</p>
          {error ? (
            <Notice tone="danger" inline className="mrow">{error}</Notice>
          ) : (
            <div className="mrow qr-tiles">
              <GetAppTile step={tr("1. Get the phone app")} />
              <QrTile step={tr("2. Scan this in the app")} text={link?.url} alt={tr("Connection code for the Taskdesk phone app")} />
            </div>
          )}
          {!error && link?.short && <TypeCodeRow short={link.short} />}
          {!error && link && !link.short && link.shortPort && <TypeCodeHint port={link.shortPort} />}
          {!error && <p className="mgroup-note pair-warn">{tr("Keep this code private: whoever scans it controls your chats.")}</p>}
          {!error && link && (
            <p className="mgroup-note">{tr("Valid once, until {time}.", { time: new Date(link.expires).toLocaleTimeString(uiLocale(), { hour: "2-digit", minute: "2-digit" }) })}</p>
          )}
        </div>
      )}
      <div className="dialog-bar">
        <CloseButton onClose={onClose} />
      </div>
    </Surface>
  );
}
