---
paths:
  - "design/tokens.json"
  - "scripts/tokens.mjs"
  - "ios/Taskdesk/Theme.swift"
  - "android/app/src/main/java/dev/taskdesk/mobile/ui/Theme.kt"
  - "web/ui.tsx"
  - "web/components/ui/**"
  - "web/tailwind.css"
  - "web/lib/utils.ts"
  - "web/surface.tsx"
  - "web/typing.ts"
  - "web/ui/**"
  - "web/ui/classes.ts"
  - "web/DesignGallery.tsx"
  - "scripts/design-lint.mjs"
  - "design/lint-baseline.json"
  - "scripts/design-audit.mjs"
  - "design/audit-baseline.json"
  - "scripts/headless.mjs"
  - "scripts/pngdiff.mjs"
  - ".github/workflows/design.yml"
---

Design system (docs/design-system.md): `design/tokens.json` is the one source of the tokens (`scripts/tokens.mjs` writes `web/tokens.css` and checks the phone apps' `Theme.swift`/`Theme.kt` against it, tested); every control is a shadcn component (Radix + Tailwind v4) in `web/components/ui/`, themed on the tokens in `web/tailwind.css` (Tailwind's layers sit below the app's unlayered CSS; only the parts are scanned), wrapped with the app's props in `web/ui.tsx` + `web/ui/` (`Button`, `IconButton`, `Badge`, `Chip`, `Segmented`, `Switch`, `Select`, `Dialog` = `web/surface.tsx` on Radix Dialog, the app keeps Esc; no Radix part is modal for the browser (docs/ui.md rule 2: a modal one restyles the whole page on open and close), dialogs keep Tab inside with `web/focustrap.ts`, `Select` is built on the menu's radio items; classes in `web/ui/classes.ts`, tested); loading is always an animated shimmer (`Skeleton`, `SkeletonRows`, `PageSkeleton`, `Shimmer`, `<Button busy>`; no spinners, no blank `Suspense` fallbacks or static loading text, lint `spinner`, `loading-static`) and motion is the shared `td-enter`/`td-pop` of `web/css/motion.css`; keycaps are `<Kbd>` (`web/ui/keycap.ts`, tested), inside controls use `<Button kbd>` or `<Kbd hint>` with `aria-keyshortcuts={ariaKeys(key)}` on the control; window key handlers skip keys of an open Radix overlay with `inOverlay(e)` (`web/typing.ts`, tested); a key the input method is composing with (Japanese, Korean, Chinese, a dead key) reaches no key handler at all: `guardComposing` (`web/typing.ts`, started in `web/main.tsx`, tested) stops it on the window before every other listener, so a new handler needs no `isComposing` check of its own (the terminal keeps its own: xterm.js reads them); the gallery `#/design` (`web/DesignGallery.tsx`, G D) shows every token and part. Checks that ratchet (counts may only go down): `scripts/design-lint.mjs` (`design/lint-baseline.json`, part of `pnpm design:check` in CI) and `scripts/design-audit.mjs` (`design/audit-baseline.json`: every main page in headless Chrome through `scripts/headless.mjs`, axe-core and token checks, screenshots compared by `scripts/pngdiff.mjs`; workflow `design.yml`). New UI uses the shared parts and tokens only (no raw `<button>`, `<input>`, `<select>`, `<details>`, menus or scrims: lint `control-raw`, `button-raw`, `menu-raw`, `dialog-raw`); run `pnpm design:check` before you commit.

- Sub texts: a small grey second line under a label only when the person needs it to decide or act; otherwise a badge, the value, or an ⓘ tip (`InfoTip`). Applies on the web and the phone apps alike (docs/design-system.md, "Building new UI").

- Ask before a step that cannot be undone (remove, delete, disconnect, sign out) with the shared confirm dialog: `useConfirm()` from `web/ConfirmDialog.tsx` (shadcn AlertDialog, `web/components/ui/alert-dialog.tsx`: title as a question, an optional one-line note, Cancel and the red action; Esc cancels), or `confirm` on a `RowMenu` item. No "Click again to …" two-click buttons. A step that can be undone (to the archive, an Undo toast) asks nothing.

- CSS selectors stay cheap for the browser: no bare tag or `*` next to `+`/`~` (`span + span`, `> * + *`) and no `:nth-*`/`:*-of-type` on a compound without a class, id or attribute (`div:nth-child(2)`); put a class on the element (`.ib-item + .ib-item`, `.vbar:nth-child(3n)`). Such a rule is checked against every element of that tag and marks its parent, so each row added to a long chat restyled all the others. Lint `selector-slow`.
