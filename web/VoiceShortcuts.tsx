// Settings › Voice › Shortcuts: the keys of voice input in one box, each a row with its keys and a click to change
// them. Hold to talk and Hands-free are this computer's dictation keys (the desktop app, electron/dictation.cjs; the
// menu View › Dictation shows the same).
import { useEffect, useState } from "react";
import { useT } from "./i18n.ts";
import { recordingKeys } from "./keymap.ts";
import { SetGroup, SetRow } from "./Settings.tsx";
import { Button, IconButton, Kbd } from "./ui.tsx";
import { I } from "./icons.tsx";
import { record } from "./undo.ts";
import { accelKeys, accelOf } from "./accel.ts";

type Hold = { fn: boolean; key: string | null; label: string | null };
type DictKeys = { hold: Hold | null; toggle: string; taken: boolean };
type DesktopKeys = {
  dictShortcuts?: () => Promise<DictKeys | null>;
  setDictShortcuts?: (patch: { fn?: boolean; key?: string; toggle?: string }) => Promise<boolean>;
  learnDictKey?: () => Promise<string | null>;
};
/** Read when used: the desktop app puts its calls on the window before the page runs. */
const app = () => (window as Window & { taskdeskApp?: DesktopKeys }).taskdeskApp;

const TOGGLE_DEFAULT = "Control+Alt+D";
const isMac = () => /Mac|iPhone|iPad/.test(navigator.platform);
const isWindows = () => /^Win/.test(navigator.platform);
/** An accelerator as one text: "⌃⌥D" on the Mac, "Ctrl+Alt+D" (Super as Win or Super) elsewhere. */
const accelLabel = (acc: string) => accelKeys(acc, isMac(), isWindows()).join(isMac() ? "" : "+");

/** One key field: its keys as key caps, a click records new ones. */
function KeyField({ keys, recording, onClick, label, mine, onReset, resetTip }: { keys: string[]; recording: string | null; onClick: () => void; label: string; mine?: boolean; onReset?: () => void; resetTip?: string }) {
  const tr = useT();
  return (
    <span className="kb-cell">
      {mine && onReset && (
        <IconButton size="sm" label={resetTip ?? ""} tip={resetTip} onClick={onReset}>
          <I.rewind />
        </IconButton>
      )}
      <Button size="sm" variant="outline" className={`kb-key${recording ? " kb-rec" : ""}${mine ? " kb-mine" : ""}`} tip={recording ? undefined : tr("Change the key")} onClick={onClick}>
        {recording ??
          (keys.length ? (
            <span className="keys-part">
              {keys.map((k, j) => (
                <Kbd key={j}>{k}</Kbd>
              ))}
            </span>
          ) : (
            <span className="muted">{tr("No key")}</span>
          ))}
        <span className="sr-only">{tr("Change the key for {name}", { name: label })}</span>
      </Button>
    </span>
  );
}

export function VoiceShortcuts({ flash }: { flash: (text: string) => void }) {
  const tr = useT();
  const desktop = app();
  const [dict, setDict] = useState<DictKeys | null>(null);
  const [rec, setRec] = useState<"hold" | "toggle" | null>(null);
  const load = () => (desktop?.dictShortcuts ? desktop.dictShortcuts().then(setDict, () => setDict(null)) : Promise.resolve());
  useEffect(() => void load(), []);

  const mac = isMac();

  const setDictKeys = async (patch: { fn?: boolean; key?: string; toggle?: string }, undo: { fn?: boolean; key?: string; toggle?: string }) => {
    const ok = await desktop?.setDictShortcuts?.(patch);
    await load();
    if (ok === false && patch.toggle) flash(tr("{keys} is taken by another app. Pick another key.", { keys: accelLabel(patch.toggle) }));
    else record(tr("Changed a voice shortcut"), () => desktop?.setDictShortcuts?.(undo).then(() => load()));
  };

  // Hands-free: every key goes here while recording (keymap.ts lets no shortcut run meanwhile).
  useEffect(() => {
    if (rec !== "toggle") return;
    recordingKeys((e) => {
      if (e.key === "Escape" && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) return setRec(null);
      const acc = accelOf(e, mac);
      if (!acc) return;
      setRec(null);
      if (dict && acc !== dict.toggle) void setDictKeys({ toggle: acc }, { toggle: dict.toggle });
    });
    return () => recordingKeys(null);
  }, [rec]); // eslint-disable-line react-hooks/exhaustive-deps

  const learnHold = async () => {
    if (!desktop?.learnDictKey || !dict?.hold || rec === "hold") return;
    const before = dict.hold;
    setRec("hold");
    try {
      const spec = await desktop.learnDictKey();
      await load();
      if (spec) record(tr("Changed a voice shortcut"), () => desktop?.setDictShortcuts?.({ fn: before.fn, key: before.key ?? "fn" }).then(() => load()));
      else flash(tr("No key came in. Hold the key you want for a moment, then try again."));
    } finally {
      setRec(null);
    }
  };

  const holdKeys = (h: Hold) => [h.fn ? "fn" : "", h.label ?? ""].filter(Boolean);
  const onlyApp = <span className="muted">{tr("In the desktop app")}</span>;
  const holdDefault = (h: Hold) => h.fn && !h.key;

  return (
    <div className="voice-shortcuts">
      <SetGroup title={tr("Shortcuts")}>
        {(!dict || dict.hold) && (
          <SetRow label={tr("Hold to talk")} tip={tr("Hold the key, speak, let go: the text goes where the cursor is, in any app.")}>
            {dict?.hold ? (
              <span className="kb-cell">
                {!holdDefault(dict.hold) && (
                  <IconButton size="sm" label={tr("Back to {keys}", { keys: "fn" })} tip={tr("Back to {keys}", { keys: "fn" })} onClick={() => void setDictKeys({ fn: true, key: "fn" }, { fn: dict.hold!.fn, key: dict.hold!.key ?? "fn" })}>
                    <I.rewind />
                  </IconButton>
                )}
                <Button size="sm" variant="outline" className={`kb-key${rec === "hold" ? " kb-rec" : ""}${holdDefault(dict.hold) ? "" : " kb-mine"}`} tip={rec === "hold" ? undefined : tr("Change the key")} onClick={() => void learnHold()} aria-busy={rec === "hold"}>
                  {rec === "hold" ? tr("Hold the new key…") : holdKeys(dict.hold).map((k, i) => (
                    <span key={k} className="keys-part">
                      {i > 0 && <span className="muted"> {tr("or")} </span>}
                      <Kbd>{k}</Kbd>
                    </span>
                  ))}
                  <span className="sr-only">{tr("Change the key for {name}", { name: tr("Hold to talk") })}</span>
                </Button>
              </span>
            ) : (
              onlyApp
            )}
          </SetRow>
        )}
        <SetRow label={tr("Hands-free")} tip={tr("Press once to start dictating, again to stop.")} {...(dict?.taken ? { status: tr("Another app has this key. Pick another one.") } : {})}>
          {dict ? (
            <KeyField
              keys={accelKeys(dict.toggle, mac, isWindows())}
              label={tr("Hands-free")}
              recording={rec === "toggle" ? tr("Press keys…") : null}
              onClick={() => setRec((r) => (r === "toggle" ? null : "toggle"))}
              mine={dict.toggle !== TOGGLE_DEFAULT}
              resetTip={tr("Back to {keys}", { keys: accelLabel(TOGGLE_DEFAULT) })}
              onReset={() => void setDictKeys({ toggle: TOGGLE_DEFAULT }, { toggle: dict.toggle })}
            />
          ) : (
            onlyApp
          )}
        </SetRow>
      </SetGroup>
    </div>
  );
}
