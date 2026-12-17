---
paths:
  - "web/QrCode.tsx"
  - "web/qr.ts"
  - "web/qr.test.ts"
  - "web/css/qr-code.css"
  - "web/css/qr-tiles.css"
  - "web/GetPhoneApp.tsx"
  - "web/PairPhone.tsx"
  - "web/Network.tsx"
  - "web/WhatsApp.tsx"
---

QR codes on the web: one component, `QrCode` in `web/QrCode.tsx`, draws every QR code of the app; never call `qrcode` in a page or show a QR `<img>` of your own. Its places: the phone app's download (the App Store, with the TestFlight beta as a link; `GetAppTile` in `web/GetPhoneApp.tsx`), the phone's pairing link or network invite (⇧I, Settings › Phone app, `web/PairPhone.tsx`), Settings › Environments › Add › Add phone (`JoinBox` in `web/Network.tsx`) and WhatsApp's link code (Settings › Messenger apps › WhatsApp, `web/WhatsApp.tsx`). `QrTile` (`GetPhoneApp.tsx`) puts a step above and a note below it.

- How it looks (`web/qr.ts`, pure, `web/qr.test.ts`): an SVG data URL from qrcode's own SVG renderer (sharp at every size; a PNG scaled by the browser gave uneven, blurred modules), black on pure white with the standard quiet zone of 4 modules, in the dark theme too (the white is in the image). Error correction `L` (`QR_ECC`): on a screen a code is never damaged, and L needs fewer, bigger modules (pairing link 41 → 37 a side, network invite 49 → 41, WhatsApp's ~57 → 53).
- Pass `text` (what the code holds). `src` only when the text is not known here. WhatsApp: the server sends `qrText` (the raw code) next to `qr` (a PNG data URL, kept for older apps) in `GET /api/whatsapp/status`; its PNG and the agents' `qrFile` use L and margin 4 too (`server/whatsapp.ts`).
- Full screen: the code is a button ("Show larger", with an expand chip on its bottom-right corner, over the quiet zone only, always shown). A click, Enter or Space opens `QrFull`: shadcn's Dialog (no browser window), on the app's background, the code as large as the window allows (square, `min(100cqw, 100cqh)`), its name as the title, a close button (focused). Esc, a click anywhere or the close button close it, and focus goes back to the code. Its Esc is a window capture listener that stops the event; a page with its own earlier window Esc listener must skip while `.qr-full` is open (PairPhone does). Its top bar is in the Mac app window buttons block of `web/styles.css` (`.qr-full-bar`).
- The payloads stay as they are: shorter links would need the phone apps (iOS `API.swift`, Android `Pairing.kt`) and the desktop app to accept a new form, and leaving `:` and `/` unescaped in the invite saves too little to drop a QR version. The typed pairing code next to the QR is a separate feature (not part of `QrCode`).
