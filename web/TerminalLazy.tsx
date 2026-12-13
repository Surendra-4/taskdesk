// The terminal pane, loaded when a terminal first opens. xterm.js is about 320 kB of the main script and most people
// never open a terminal in a session, so web/Terminal.tsx (and xterm with it) lives in a chunk of its own.
// Import TerminalPane from here; take the TermSpec type from ./Terminal.tsx with `import type` (types cost nothing).
// A chunk that an update has removed is handled in web/main.tsx (vite:preloadError reloads the page).
import { Suspense, lazy, type ComponentProps } from 'react';

const Pane = lazy(() => import('./Terminal.tsx').then((m) => ({ default: m.TerminalPane })));

export function TerminalPane(props: ComponentProps<typeof Pane>) {
  return (
    <Suspense fallback={null}>
      <Pane {...props} />
    </Suspense>
  );
}
