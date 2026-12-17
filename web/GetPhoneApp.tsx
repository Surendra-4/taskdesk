// The phone app's download as a QR code (the App Store link), next to the codes the phone scans to join or pair
// (Settings › Environments › Add phone, and Settings › Phone app). Pointing the phone's camera at it opens the App
// Store, so nobody has to copy a link from the computer to the phone. The TestFlight beta is a link below it.
// Every QR code is drawn by web/QrCode.tsx (sharp, black on white, opens full screen).
import { useState, type ReactNode } from 'react';
import { ANDROID_BUILD, APP_STORE, TESTFLIGHT_PUBLIC } from './phoneapp.ts';
import { useT } from './i18n.ts';
import { Button } from './ui.tsx';
import { I } from './icons.tsx';
import { QrCode } from './QrCode.tsx';

/** One QR code of `text` with its step above and what to do below. */
export function QrTile({ step, text, alt, children }: { step: string; text: string | null | undefined; alt: string; children?: ReactNode }) {
  return (
    <figure className="qr-tile">
      <figcaption className="qr-step">{step}</figcaption>
      <div className="pair-qr">
        <QrCode text={text} alt={alt} />
      </div>
      {children && <div className="qr-note">{children}</div>}
    </figure>
  );
}

/** Step 1: get the app. The iPhone app from the App Store by QR code, the beta on TestFlight as a link; Android is not
 *  on Google Play for everyone yet, so a link to building it yourself (docs/android.md). */
export function GetAppTile({ step }: { step?: string }) {
  const tr = useT();
  return (
    <QrTile step={step ?? tr('Get the phone app')} text={APP_STORE} alt={tr('QR code: the Taskdesk phone app on the App Store')}>
      <span>{tr('iPhone: point the Camera at it, it opens the App Store.')}</span>
      <a href={APP_STORE} target="_blank" rel="noreferrer">
        {tr('Open in the App Store')}
      </a>
      <a href={TESTFLIGHT_PUBLIC} target="_blank" rel="noreferrer">
        {tr('Or try the beta on TestFlight')}
      </a>
      <span>{tr('Android: Google Play is coming soon; until then, build it yourself.')}</span>
      <a href={ANDROID_BUILD} target="_blank" rel="noreferrer">
        {tr('How to build the Android app')}
      </a>
    </QrTile>
  );
}

/** No typed code: the server's own sign-in address was not reached from outside yet, so a phone could not ask it. */
export function TypeCodeHint({ port }: { port: number }) {
  const tr = useT();
  return <p className="mgroup-note pair-type-hint">{tr("To type a code instead of scanning, open port {port}/tcp on the server's firewall.", { port })}</p>;
}

/** Beside the QR code to scan: the server's address and a short one-time code to type in the phone app by hand
 *  (web/paircode.ts; the phone app's "Type the code instead"), each with Copy. */
export function TypeCodeRow({ short }: { short: { address: string; code: string } }) {
  const tr = useT();
  const [copied, setCopied] = useState<'address' | 'code' | null>(null);
  const copy = (what: 'address' | 'code') =>
    navigator.clipboard.writeText(short[what]).then(
      () => {
        setCopied(what);
        setTimeout(() => setCopied((c) => (c === what ? null : c)), 1500);
      },
      () => {},
    );
  const cell = (what: 'address' | 'code', label: string) => (
    <div className="pair-type-cell">
      <span className="pair-type-label">{label}</span>
      <code className="mono pair-type-value">{short[what]}</code>
      <Button size="sm" variant="ghost" onClick={() => void copy(what)} tip={tr('Copy')}>
        <I.copy /> {copied === what ? tr('Copied') : tr('Copy')}
      </Button>
    </div>
  );
  return (
    <div className="mrow pair-type">
      <span className="pair-type-head">{tr("Cannot scan? In the app tap “Type the code instead” and enter:")}</span>
      {cell('address', tr('Server'))}
      {cell('code', tr('Code'))}
    </div>
  );
}
