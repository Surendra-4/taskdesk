// Settings › Chats › New tasks: the default folder of new tasks (server/folderpick.ts `defaultFolderOf`). A task with
// the Automatic folder whose prompt names no project starts there; a project the prompt names still wins.
import { useEffect, useState } from "react";
import { api } from "./api.ts";
import { AUTO_FOLDER, FolderPicker } from "./NewSession.tsx";
import { folderName } from "./md.tsx";
import { useT } from "./i18n.ts";
import { Button } from "./ui.tsx";
import { Popover, PopoverContent, PopoverTrigger } from "./components/ui/popover.tsx";
import { SetRow } from "./Settings.tsx";

export function DefaultFolderRow({ value, onSaved, flash }: { value: string | null; onSaved: (v: string | null) => void; flash: (text: string) => void }) {
  const tr = useT();
  const [open, setOpen] = useState(false);
  const [folders, setFolders] = useState<{ path: string; recent: boolean }[]>([]);
  useEffect(() => {
    if (open) api.folders().then(setFolders, () => {});
  }, [open]);
  const pick = (p: string) => {
    setOpen(false);
    const next = p === AUTO_FOLDER ? null : p;
    api.saveSettings({ defaultFolder: next }).then(
      (s) => onSaved(s.defaultFolder ?? null),
      (e: unknown) => flash(e instanceof Error ? e.message : tr("Could not save the default folder")),
    );
  };
  return (
    <SetRow label={tr("Default folder")} tip={tr("New chats with the Automatic folder start here when your message names no project; a project you name still wins. None: your Source folder")}>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button variant="ghost" size="sm" className={`pill${open ? " on" : ""}`} tip={tr("Default folder")}>
            <span className="pill-text">{value ? folderName(value) : tr("No default folder")}</span>
            <span className="caret" />
          </Button>
        </PopoverTrigger>
        <PopoverContent className="pick-pop" aria-label={tr("Choose a folder")} onOpenAutoFocus={(e) => e.preventDefault()}>
          <FolderPicker folders={folders} current={value ?? AUTO_FOLDER} onClose={() => setOpen(false)} onPick={pick} />
        </PopoverContent>
      </Popover>
    </SetRow>
  );
}
