// Your subscriptions (server/fallback.ts): the person's ready subscriptions (Claude, ChatGPT through Codex, Google through
// Antigravity, xAI through Grok Build) in their order. Automatic picks among them, and when one runs out the next takes over: in this order, or
// the one with the most usage left (`fallback.by`). Pay-per-use providers and local models never do by themselves.
// One group for the Models page (shared server) and ⇧A (one computer).
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useState,
} from "react";
import { api, logoKey, type Fallback, type ProviderStatus, type SwitchMode } from "./api.ts";
import { Logo } from "./Logo.tsx";
import { refreshModels } from "./Models.tsx";
import { I } from "./icons.tsx";
import { RowMenu } from "./RowMenu.tsx";
import { moveInOrder } from "./team.ts";
import { record } from "./undo.ts";
import { useT } from "./i18n.ts";
import { Segmented } from "./ui.tsx";
import { byRoom, roomOf } from "./suborder.ts";

export const FALLBACK_INFO: Record<
  Fallback["by"],
  { label: string; tip: string }
> = {
  // English here (the keys); translated where they show.
  order: {
    // i18n-ignore
    label: "Your order",
    // i18n-ignore
    tip: "Automatic starts on the first subscription with room; at a limit the next one takes over · O",
  },
  room: {
    // i18n-ignore
    label: "Most room left",
    // i18n-ignore
    tip: "Automatic starts on the subscription with the most usage left; at a limit the one with the most left takes over · O",
  },
};

/** The ready subscriptions of `subs` (the server's order), Claude by its accounts. Pure. */
export function readySubscriptions(
  subs: string[],
  providers: Pick<ProviderStatus, "id" | "ready">[],
  claudeReady: boolean,
): string[] {
  return subs.filter(
    (id) =>
      (id === "claude" && claudeReady) ||
      !!providers.find((p) => p.id === id)?.ready,
  );
}

export type OrderHandle = { toggle: () => void };

type OrderArgs = {
  providers: ProviderStatus[];
  claudeReady: boolean;
  rev?: unknown;
  /** Room left on the Claude account new tasks use (%), for the live order of "Most room left". */ claudeRoom?: number | null;
  /** Preloaded subscription list and fallback setting (e.g. from /api/providers?fast=1); skips redundant fetches. */
  initialSubs?: string[];
  initialFallback?: Fallback;
  onSaved: (message: string) => void;
  onError: (e: unknown) => void;
};

/** The subscription order (`fallback`): its state, the ready subscriptions in the order shown (`shown`: the live order
 *  for "Most room left") and the calls that change it. The Models page shows it as chips (SubChips.tsx), ⇧A as a group. */
export function useSubscriptionOrder({ providers, claudeReady, rev, claudeRoom, initialSubs, initialFallback, onSaved, onError }: OrderArgs) {
  const tr = useT();
  const [subs, setSubs] = useState<string[]>(() => initialSubs ?? []);
  const [fb, setFb] = useState<Fallback>(() => initialFallback ?? { by: "order", order: [] });
  /** Every provider's effective switch mode (the person's own setting, else the default for its kind). */
  const [modes, setModes] = useState<Record<string, SwitchMode>>({});
  useEffect(() => {
    if (initialSubs) setSubs(initialSubs);
  }, [initialSubs]);
  useEffect(() => {
    if (initialFallback) setFb(initialFallback);
  }, [initialFallback]);
  const load = useCallback(() => {
    api.providersFast().then(
      (r) => {
        if (r.subscriptions) setSubs(r.subscriptions);
        if (r.fallback) setFb(r.fallback);
        if (r.switchModes) setModes(r.switchModes);
      },
      () => {},
    );
  }, []);
  useEffect(() => {
    load();
  }, [load, rev]);
  const ready = readySubscriptions(subs, providers, claudeReady);
  const save = (next: Fallback, what: string) => {
    const was = fb;
    const wasSubs = subs;
    setFb(next);
    if (next.order.length)
      setSubs((l) => [
        ...next.order.filter((id) => l.includes(id)),
        ...l.filter((id) => !next.order.includes(id)),
      ]);
    record(
      what,
      () => (
        setFb(was),
        setSubs(wasSubs),
        api.saveSettings({ fallback: was }).then(load)
      ),
    );
    api.saveSettings({ fallback: next }).then(
      () => (onSaved(`${what}.`), load(), void refreshModels()),
      (e) => (setFb(was), setSubs(wasSubs), onError(e)),
    );
  };
  const pick = (by: Fallback["by"]) =>
    by !== fb.by &&
    save(
      { ...fb, by },
      by === "order" ? tr("Next provider: your order") : tr("Next provider: most room left"),
    );
  /** Room left per subscription, for the live order of "Most room left" (the server's rule, suborder.ts). */
  const roomFor = (id: string) => (id === "claude" ? (claudeRoom ?? null) : roomOf(providers.find((p) => p.id === id)?.usage));
  const reorder = (ids: string[]) =>
    ids.join() !== ready.join() &&
    save({ ...fb, order: [...ids, ...subs.filter((x) => !ids.includes(x))] }, tr("Changed the order of your providers"));
  /** Save a flat global order of individual accounts and providers (`claude:<id>`, `codex-2`, `openrouter`, …). */
  const reorderFlat = (ids: string[]) =>
    ids.join() !== fb.order.join() &&
    save({ ...fb, order: ids }, tr("Changed the order of your providers"));
  const move = (id: string, delta: number) => reorder(moveInOrder(ready, id, delta));
  const modeOf = (id: string, fallbackId?: string): SwitchMode => modes[id] ?? (fallbackId ? modes[fallbackId] : undefined) ?? "auto";
  /** Switch one provider or account between "switch automatically" and "ask first" (the person's own setting; the order stays). */
  const setMode = (id: string, mode: SwitchMode) => {
    if (modeOf(id) === mode) return;
    const was = modes;
    const wasFb = fb;
    const next = { ...fb, modes: { ...(fb.modes ?? {}), [id]: mode } };
    const what = mode === "auto" ? tr("Switches automatically") : tr("Asks first");
    setModes({ ...modes, [id]: mode });
    setFb(next);
    record(what, () => (setModes(was), setFb(wasFb), api.saveSettings({ fallback: { modes: wasFb.modes ?? {} } }).then(load)));
    api.saveSettings({ fallback: { modes: next.modes } }).then(
      () => (onSaved(`${what}.`), load(), void refreshModels()),
      (e) => (setModes(was), setFb(wasFb), onError(e)),
    );
  };
  const toggle = () => ready.length > 1 && pick(fb.by === "order" ? "room" : "order");
  const auto = fb.by === "room";
  const shown = auto ? byRoom(ready, roomFor) : ready;
  return { fb, auto, ready, shown, pick, reorder, reorderFlat, move, toggle, roomFor, modeOf, setMode };
}

/** "Your order" / "Most room left": which subscription Automatic takes next. */
export function OrderChoice({ value, onChange }: { value: Fallback["by"]; onChange: (by: Fallback["by"]) => void }) {
  const tr = useT();
  return (
    <Segmented
      as="span"
      label={tr("Which provider goes next")}
      value={value}
      onChange={onChange}
      options={(Object.keys(FALLBACK_INFO) as Fallback["by"][]).map((by) => ({ value: by, label: tr(FALLBACK_INFO[by].label), tip: tr(FALLBACK_INFO[by].tip) }))}
    />
  );
}

/** ⇧A (one computer): the subscriptions as a group of rows, each with Move up / Move down. */
export const SubscriptionOrder = forwardRef<OrderHandle, OrderArgs & { /** Its own section label above the box, like the dialog's other sections. */ section?: boolean }>(function SubscriptionOrder(
  { section, ...args },
  ref,
) {
  const tr = useT();
  const { fb, ready, pick, move, toggle, modeOf, setMode } = useSubscriptionOrder(args);
  const providers = args.providers;
  useImperativeHandle(ref, () => ({ toggle }));
  if (ready.length < 2) return null;
  return (
    <>
      {section && <div className="pcards-title">{tr("Your providers")}</div>}
      <div className="mgroup">
        {!section && <div className="mgroup-head">{tr("Your providers")}</div>}
        <div className="mrow">
          <div className="mrow-main mrow-mode">
            <span className="mrow-name muted">{tr("Next one")}</span>
            <span className="mrow-fill" />
            <Segmented
              as="span"
              label={tr("Which provider goes next")}
              value={fb.by}
              onChange={pick}
              options={(Object.keys(FALLBACK_INFO) as Fallback["by"][]).map((by) => ({ value: by, label: tr(FALLBACK_INFO[by].label), tip: tr(FALLBACK_INFO[by].tip) }))}
            />
          </div>
        </div>
        {ready.map((id, i) => {
          const p = providers.find((x) => x.id === id);
          const name = id === "claude" ? "Claude" : (p?.name ?? id);
          return (
            <div key={id} className="mrow">
              <div className="mrow-main">
                <span className="muted">{i + 1}</span>
                <Logo kind={p ? logoKey(p) : "claude"} size={16} />
                <span className="mrow-name">{name}</span>
                {modeOf(id) === "ask" && <span className="muted">{tr("asks first")}</span>}
                <span className="mrow-fill" />
                <RowMenu
                  label={name}
                  items={[
                    {
                      label: tr("Move up"),
                      icon: "↑",
                      disabled: i === 0,
                      run: () => move(id, -1),
                    },
                    {
                      label: tr("Move down"),
                      icon: "↓",
                      disabled: i === ready.length - 1,
                      run: () => move(id, 1),
                    },
                    modeOf(id) === "auto"
                      ? { label: tr("Ask first before using it"), icon: "✋", run: () => setMode(id, "ask") }
                      : { label: tr("Switch to it automatically"), icon: "↻", run: () => setMode(id, "auto") },
                  ]}
                />
              </div>
            </div>
          );
        })}
        <p className="mgroup-note">
          {fb.by === "room"
            ? tr("Subscriptions and API keys are equals. Automatic walks down this list, and when one runs out the next one that switches automatically takes over: the one with the most usage left (your order breaks ties). It stops at one that asks first; after you approve it, it goes on in this order.")
            : tr("Subscriptions and API keys are equals. Automatic walks down this list, and when one runs out the next one that switches automatically takes over. It stops at one that asks first; after you approve it, it goes on in this order. Subscriptions switch automatically by default, API keys ask first.")}
        </p>
      </div>
    </>
  );
});

/** A label of the AI providers page's top box with its ⓘ: the explanation shows on hover and is read out by screen readers. */
export function TopLabel({ label, info }: { label: string; info: string }) {
  return (
    <span className="mtop-label">
      {label}
      <span className="mtop-info" data-tip={info} aria-label={info} role="img">
        <I.info />
      </span>
    </span>
  );
}
