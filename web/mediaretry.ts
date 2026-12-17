// A media image that fails to load (the service restarts for a deploy, the network drops for a moment) tries again by
// itself: an <img> never retries on its own, so a card's screenshots stayed broken until the page was reloaded.
import { useCallback, useEffect, useState } from "react";

/** Waits before each new try, in ms; after the last one the image stays broken (the file is really gone or refused). */
export const RETRY_DELAYS = [1000, 2000, 4000, 8000, 15000, 30000, 60000];

/** The wait before try `n` (0 = the first retry), or null when there is no try left. */
export function retryDelay(n: number): number | null {
  return n >= 0 && n < RETRY_DELAYS.length ? RETRY_DELAYS[n] : null;
}

/** The address of try `n`: a file on the server gets `&retry=n`, so the browser asks again instead of reusing the failed
 *  answer. A local preview (blob:, data:) stays as it is. */
export function retrySrc(src: string, n: number): string {
  if (n <= 0 || /^(blob|data):/.test(src)) return src;
  return `${src}${src.includes("?") ? "&" : "?"}retry=${n}`;
}

/** The src to show for `src` and the `onError` handler for its <img>. A failed load tries again after RETRY_DELAYS, and
 *  at once when the browser comes back online. */
export function useRetrySrc(src: string): { src: string; onError: () => void } {
  const [tries, setTries] = useState(0);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setTries(0);
    setFailed(false);
  }, [src]);
  useEffect(() => {
    if (!failed) return;
    const wait = retryDelay(tries);
    if (wait === null) return;
    const again = () => {
      setFailed(false);
      setTries((n) => n + 1);
    };
    const t = setTimeout(again, wait);
    window.addEventListener("online", again);
    return () => {
      clearTimeout(t);
      window.removeEventListener("online", again);
    };
  }, [failed, tries]);
  const onError = useCallback(() => setFailed(true), []);
  return { src: retrySrc(src, tries), onError };
}
