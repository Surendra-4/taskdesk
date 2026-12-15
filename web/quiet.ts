// A preview next to the chat stays mounted while the person looks at another task (App.tsx keeps every task's pane,
// hidden). A hidden page must not play sound: `quietInPage(true)` pauses its playing <video> and <audio> and every one
// that starts while it is hidden (an autoplay after load, a playlist's next track); `quietInPage(false)` plays again
// what it paused. It runs inside the previewed page: the desktop app's <webview> runs it with executeJavaScript, the
// file previews' first script (`shimOf`, server/preview.ts) on the pane's {kind: "quiet"} message. So it stays
// self-contained (no imports, no helpers outside its body) and keeps its state on the page's window.

export function quietInPage(on: boolean): number {
  const w = window as unknown as { __taskdeskQuiet?: { on: boolean; paused: HTMLMediaElement[]; hooked: boolean } };
  const s = w.__taskdeskQuiet || (w.__taskdeskQuiet = { on: false, paused: [], hooked: false });
  s.on = on;
  const hold = (m: HTMLMediaElement) => {
    m.pause();
    if (s.paused.indexOf(m) < 0) s.paused.push(m);
  };
  if (on) {
    const all = document.querySelectorAll('video, audio');
    for (let i = 0; i < all.length; i++) {
      const m = all[i] as HTMLMediaElement;
      if (!m.paused) hold(m);
    }
    if (!s.hooked) {
      s.hooked = true;
      // `play` does not bubble: caught on the way down, for media added later too.
      document.addEventListener(
        'play',
        (e) => {
          const m = e.target as HTMLMediaElement | null;
          if (s.on && m && typeof m.pause === 'function') hold(m);
        },
        true,
      );
    }
    return s.paused.length;
  }
  const back = s.paused;
  s.paused = [];
  for (const m of back) {
    if (m.isConnected) {
      try {
        const p = m.play();
        if (p && typeof p.catch === 'function') p.catch(() => {});
      } catch {
        // gone or not allowed: it stays paused
      }
    }
  }
  return back.length;
}
