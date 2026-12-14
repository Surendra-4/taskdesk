// shadcn's ContextMenu on Taskdesk's tokens: a right-click menu at the pointer, the same look and keys as
// DropdownMenu (./dropdown-menu.tsx).
import type { ComponentProps } from "react";
import { ContextMenu as MenuPrimitive } from "radix-ui";
import { cn } from "../../lib/utils.ts";
import { I } from "../../icons.tsx";
import { menuContent, menuItem, menuLabel, menuSeparator } from "./dropdown-menu.tsx";

// Not modal by default, for the same reason as DropdownMenu (./dropdown-menu.tsx): a modal menu makes the browser
// restyle the whole page on open and on close, which froze the window on long chats.
export const ContextMenu = ({ modal = false, ...props }: ComponentProps<typeof MenuPrimitive.Root>) => <MenuPrimitive.Root data-slot="context-menu" modal={modal} {...props} />;
export const ContextMenuTrigger = (props: ComponentProps<typeof MenuPrimitive.Trigger>) => <MenuPrimitive.Trigger data-slot="context-menu-trigger" {...props} />;
export const ContextMenuGroup = (props: ComponentProps<typeof MenuPrimitive.Group>) => <MenuPrimitive.Group data-slot="context-menu-group" {...props} />;
export const ContextMenuSub = (props: ComponentProps<typeof MenuPrimitive.Sub>) => <MenuPrimitive.Sub data-slot="context-menu-sub" {...props} />;

export function ContextMenuContent({ className, collisionPadding = 8, ...props }: ComponentProps<typeof MenuPrimitive.Content>) {
  return (
    <MenuPrimitive.Portal>
      <MenuPrimitive.Content data-slot="context-menu-content" collisionPadding={collisionPadding} className={cn(menuContent, "max-h-(--radix-context-menu-content-available-height)", className)} {...props} />
    </MenuPrimitive.Portal>
  );
}
export function ContextMenuItem({ className, variant, ...props }: ComponentProps<typeof MenuPrimitive.Item> & { variant?: "default" | "destructive" }) {
  return <MenuPrimitive.Item data-slot="context-menu-item" data-variant={variant} className={cn(menuItem, className)} {...props} />;
}
export const ContextMenuLabel = ({ className, ...props }: ComponentProps<typeof MenuPrimitive.Label>) => <MenuPrimitive.Label data-slot="context-menu-label" className={cn(menuLabel, className)} {...props} />;
export const ContextMenuSeparator = ({ className, ...props }: ComponentProps<typeof MenuPrimitive.Separator>) => <MenuPrimitive.Separator data-slot="context-menu-separator" className={cn(menuSeparator, className)} {...props} />;
export function ContextMenuSubTrigger({ className, children, ...props }: ComponentProps<typeof MenuPrimitive.SubTrigger>) {
  return (
    <MenuPrimitive.SubTrigger data-slot="context-menu-sub-trigger" className={cn(menuItem, className)} {...props}>
      {children}
      <span className="ml-auto grid place-items-center text-ink-faint">
        <I.chevron />
      </span>
    </MenuPrimitive.SubTrigger>
  );
}
export function ContextMenuSubContent({ className, collisionPadding = 8, ...props }: ComponentProps<typeof MenuPrimitive.SubContent>) {
  return (
    <MenuPrimitive.Portal>
      <MenuPrimitive.SubContent data-slot="context-menu-sub-content" collisionPadding={collisionPadding} className={cn(menuContent, "min-w-[160px]", className)} {...props} />
    </MenuPrimitive.Portal>
  );
}
