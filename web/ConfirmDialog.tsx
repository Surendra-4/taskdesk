// The app's one way to ask before a step that cannot be undone (remove, delete, disconnect, sign out): a small
// shadcn AlertDialog with Cancel and the red action. Replaces the old "Click again to remove" two-click buttons.
// Use: `const [confirmUi, ask] = useConfirm();` render `{confirmUi}`, then `if (await ask({...})) doIt()`.
import { useCallback, useRef, useState, type ReactNode } from "react";
import { useT } from "./i18n.ts";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "./components/ui/alert-dialog.tsx";

export type Ask = {
  /** The question, e.g. "Remove Work account?" */
  title: string;
  /** What happens, one short sentence; leave it out when the title says it all. */
  body?: string;
  /** The red button's text, e.g. "Remove". */
  action: string;
  /** false: a plain (not red) action. */
  danger?: boolean;
};

export function ConfirmDialog({ ask, onAnswer }: { ask: Ask | null; onAnswer: (yes: boolean) => void }) {
  const tr = useT();
  return (
    <AlertDialog open={!!ask} onOpenChange={(o) => o || onAnswer(false)}>
      {ask && (
        <AlertDialogContent
          // Keys typed in the dialog stay there: the app's and the page's own key handlers never see them.
          onKeyDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>{ask.title}</AlertDialogTitle>
            {/* Radix wants a description; an empty one keeps screen readers quiet when there is no body. */}
            <AlertDialogDescription className={ask.body ? undefined : "sr-only"}>{ask.body ?? ask.title}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => onAnswer(false)}>{tr("Cancel")}</AlertDialogCancel>
            <AlertDialogAction variant={ask.danger === false ? "default" : "destructive"} onClick={() => onAnswer(true)}>
              {ask.action}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      )}
    </AlertDialog>
  );
}

/** A confirm dialog of the component's own: render the element, call `ask` to open it; it resolves true on the action. */
export function useConfirm(): [ReactNode, (a: Ask) => Promise<boolean>] {
  const [ask, setAsk] = useState<Ask | null>(null);
  const done = useRef<((yes: boolean) => void) | null>(null);
  const open = useCallback(
    (a: Ask) =>
      new Promise<boolean>((resolve) => {
        done.current?.(false);
        done.current = resolve;
        setAsk(a);
      }),
    [],
  );
  const answer = (yes: boolean) => {
    const d = done.current;
    done.current = null;
    setAsk(null);
    d?.(yes);
  };
  return [<ConfirmDialog key="confirm" ask={ask} onAnswer={answer} />, open];
}
