// shadcn's AlertDialog (ui.shadcn.com/docs/components/alert-dialog) on Taskdesk's tokens: a small modal that asks
// before a step that cannot be undone. Focus starts on Cancel; Esc cancels; a click on the scrim does nothing.
import type { ComponentProps } from "react";
import { AlertDialog as AlertDialogPrimitive } from "radix-ui";
import { cn } from "../../lib/utils.ts";
import { buttonVariants } from "./button.tsx";

export const AlertDialog = (props: ComponentProps<typeof AlertDialogPrimitive.Root>) => <AlertDialogPrimitive.Root data-slot="alert-dialog" {...props} />;
export const AlertDialogPortal = (props: ComponentProps<typeof AlertDialogPrimitive.Portal>) => <AlertDialogPrimitive.Portal data-slot="alert-dialog-portal" {...props} />;

export function AlertDialogOverlay({ className, ...props }: ComponentProps<typeof AlertDialogPrimitive.Overlay>) {
  return <AlertDialogPrimitive.Overlay data-slot="alert-dialog-overlay" className={cn("fixed inset-0 z-overlay bg-(--scrim) data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=closed]:animate-out data-[state=closed]:fade-out-0", className)} {...props} />;
}

export function AlertDialogContent({ className, ...props }: ComponentProps<typeof AlertDialogPrimitive.Content>) {
  return (
    <AlertDialogPortal>
      <AlertDialogOverlay />
      <AlertDialogPrimitive.Content
        data-slot="alert-dialog-content"
        className={cn("fixed top-1/2 left-1/2 z-dialog flex w-[min(420px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 flex-col gap-4 rounded-md border border-border bg-surface p-5 text-foreground shadow-lg outline-none data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-[0.98]", className)}
        {...props}
      />
    </AlertDialogPortal>
  );
}

export const AlertDialogHeader = ({ className, ...props }: ComponentProps<"div">) => <div data-slot="alert-dialog-header" className={cn("flex flex-col gap-1.5", className)} {...props} />;
export const AlertDialogFooter = ({ className, ...props }: ComponentProps<"div">) => <div data-slot="alert-dialog-footer" className={cn("flex items-center justify-end gap-2", className)} {...props} />;
export const AlertDialogTitle = ({ className, ...props }: ComponentProps<typeof AlertDialogPrimitive.Title>) => <AlertDialogPrimitive.Title data-slot="alert-dialog-title" className={cn("m-0 text-base font-semibold", className)} {...props} />;
export const AlertDialogDescription = ({ className, ...props }: ComponentProps<typeof AlertDialogPrimitive.Description>) => <AlertDialogPrimitive.Description data-slot="alert-dialog-description" className={cn("m-0 text-13 text-ink-muted", className)} {...props} />;

export function AlertDialogAction({ className, variant = "default", ...props }: ComponentProps<typeof AlertDialogPrimitive.Action> & { variant?: "default" | "destructive" }) {
  return <AlertDialogPrimitive.Action data-slot="alert-dialog-action" className={cn(buttonVariants({ variant, size: "sm" }), className)} {...props} />;
}

export function AlertDialogCancel({ className, ...props }: ComponentProps<typeof AlertDialogPrimitive.Cancel>) {
  return <AlertDialogPrimitive.Cancel data-slot="alert-dialog-cancel" className={cn(buttonVariants({ variant: "outline", size: "sm" }), className)} {...props} />;
}
