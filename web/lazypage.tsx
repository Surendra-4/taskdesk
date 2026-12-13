// Pages that only show when the person opens them (Settings sections, the live browser, the welcome tour, Hire a Bot)
// load with their first opening instead of with the app: the start bundle was over 3 MB. Each keeps its own Suspense,
// so a call site stays a plain <Page .../>. An update that removed an older chunk reloads the page (main.tsx).
import { Suspense, lazy, type ComponentType, type JSX } from "react";

export function lazyPage<P extends object>(load: () => Promise<ComponentType<P>>): (props: P) => JSX.Element {
  const Page = lazy(async () => ({ default: await load() }));
  const Lazy = (props: P) => (
    <Suspense fallback={<div className="lazy-page" aria-busy="true" />}>
      <Page {...(props as P & JSX.IntrinsicAttributes)} />
    </Suspense>
  );
  return Lazy;
}
