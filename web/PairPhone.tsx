// ⇧I: pair the Taskdesk phone app (iPhone and Android) with this Taskdesk, without a Mac or SSH. A QR code of my own
// pairing link (taskdesk://pair from GET /api/mobile/pair: this machine's Tailscale address and my token) to scan on the
// app's pairing screen (on the iPhone the Camera app opens it too), and "Open in the app" for when this page is open in
// the phone's own browser. The token text never shows. Beside it the app's download (TestFlight) as a QR code too
// (GetPhoneApp.tsx), so nothing has to be copied to the phone.
// On a computer that is connected to a server, the phone belongs to the server: this page says so first, and this
// computer's own code (its private side only) stays folded behind a button.
// A server on the Taskdesk network (docs/mesh.md) shows the phone invite link instead (POST /api/mesh/join, the same as
// Settings › Environments › Taskdesk network › Add a phone; one scan connects and pairs, no Tailscale on the phone). When the
// server runs Tailscale too, its code stays one click away ("Use Tailscale instead").
import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { api } from './api.ts';
import { here } from './mode.ts';
import { CloseButton, Surface, keyAway } from './surface.tsx';
import { Button, Notice } from "./ui.tsx";
import { Button as UiButton } from "./components/ui/button.tsx";
import { buttonClass } from "./ui/classes.ts";
import { GetAppTile, QrTile } from './GetPhoneApp.tsx';
import { uiLocale, useT, useTN } from './i18n.ts';

// The server's pairing section. The old address on purpose: a server that is not updated yet knows only this one, a
// newer one sends it on to #/settings/phone (route.ts).
const SERVER_PAIRING = '#settings=iphone';

export function PairPhone({ onClose, serverHost }: { onClose: () => void; serverHost?: string | null }) {
  const tr = useT();
  const tn = useTN();
  const [showLocal, setShowLocal] = useState(!serverHost);
  const [link, setLink] = useState<{ url: string; host: string; port: number } | null>(null);
  const [qr, setQr] = useState('');
  const [error, setError] = useState('');
  // The Taskdesk network: its phone invite link (expires) and whether Tailscale's code is offered beside it.
  const [mesh, setMesh] = useState<{ expires: string; tailscale: boolean } | null>(null);
  const [useTailscale, setUseTailscale] = useState(false);

  useEffect(() => {
    if (!showLocal) return;
    let live = true;
    setError('');
    (async () => {
      const r = await api.mobilePair();
      const ts = r.url && r.host && r.port ? { url: r.url, host: r.host, port: r.port } : null;
      if (r.mesh && !useTailscale) {
        // The person's own click (⇧I) makes the code; the server refuses an agent.
        const j = await api.meshJoin('phone');
        const img = await QRCode.toDataURL(j.code, { errorCorrectionLevel: 'M', margin: 2, width: 240 });
        if (!live) return;
        setMesh({ expires: j.expires, tailscale: !!ts });
        setLink({ url: j.code, host: '', port: 0 });
        setQr(img);
        return;
      }
      if (!ts) throw new Error(tr('Tailscale is not running on {where}, so the phone cannot reach it.', { where: tr(here()) }));
      const img = await QRCode.toDataURL(ts.url, { errorCorrectionLevel: 'M', margin: 2, width: 240 });
      if (!live) return;
      setMesh(null);
      setLink(ts);
      setQr(img);
    })().catch((e) => live && setError((e as Error).message));
    return () => {
      live = false;
    };
  }, [showLocal, useTailscale]);

  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (keyAway()) return;
      // An open ⓘ card takes Esc first (it closes only the card).
      if (e.key !== 'Escape' || document.querySelector('.infotip.open')) return;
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
            <a href={`${serverHost.startsWith('http') ? serverHost : `https://${serverHost}`}/${SERVER_PAIRING}`} target="_blank" rel="noreferrer" data-tip={tr("Your phone connects to the server, where your tasks run")}>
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
            {!showLocal && (
              <Button variant="ghost" size="sm" onClick={() => setShowLocal(true)} tip={tr("Connects the phone to this computer's private side only (private chats)")}>
                {tr("Show this computer's code")}
              </Button>
            )}
            {showLocal && openInApp}
          </div>
        </div>
      )}
      {showLocal && (
        <div className="mgroup">
          <div className="mgroup-head" data-tip={mesh ? tr("The device connects to this server's own network with it; no account needed") : link ? tr('The phone must be on the same Tailscale network as {where}; the app connects to {host}:{port}', { where: tr(here()), host: link.host, port: link.port }) : tr('The phone must be on the same Tailscale network as {where}', { where: tr(here()) })}>
            {serverHost ? tr("This computer's private side: scan it on the phone app's start screen, then confirm in the app") : tr("Scan it on the phone app's start screen, then confirm in the app")}
          </div>
          <p className="mgroup-note">{tr("iPhone: the Camera app opens the code too. Android: scan it on the app's own start screen, not with the camera app.")}</p>
          {error ? (
            <Notice tone="danger" inline className="mrow">{error}</Notice>
          ) : (
            <div className="mrow qr-tiles">
              <GetAppTile step={tr("1. Get the phone app")} />
              <QrTile step={tr("2. Scan this in the app")} img={qr} alt={tr("Connection code for the Taskdesk phone app")} />
            </div>
          )}
          {!error && <p className="mgroup-note pair-warn">{tr("Keep this code private: whoever scans it controls your tasks.")}</p>}
          {!error && mesh && (
            <p className="mgroup-note">{tr("Valid once, until {time}.", { time: new Date(mesh.expires).toLocaleTimeString(uiLocale(), { hour: "2-digit", minute: "2-digit" }) })}</p>
          )}
          {(mesh?.tailscale || useTailscale) && (
            <div className="mrow">
              <Button variant="ghost" size="sm" onClick={() => setUseTailscale((v) => !v)} tip={useTailscale ? tr("A code for this server's own network: no Tailscale on the phone") : tr("For a phone that already has Tailscale in this server's tailnet")}>
                {useTailscale ? tr("Use the Taskdesk network instead") : tr("Use Tailscale instead")}
              </Button>
            </div>
          )}
        </div>
      )}
      <div className="dialog-bar">
        <CloseButton onClose={onClose} />
      </div>
    </Surface>
  );
}
