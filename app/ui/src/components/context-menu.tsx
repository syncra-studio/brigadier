import { ContextMenu as BaseContextMenu } from "@base-ui/react/context-menu";

import { matches } from "../shortcuts";
import { cx } from "./cx";
import { menuSurface, type MenuContentProps } from "./menu";

// Its rows are the dropdown menu's: the same parts and looks.
export {
  DropdownMenuItem as ContextMenuItem,
  DropdownMenuSeparator as ContextMenuSeparator,
} from "./menu";

/** A menu opened by a right-click (or the context-menu key) on its trigger, styled like the others. */
export const ContextMenu = BaseContextMenu.Root;
export const ContextMenuTrigger = BaseContextMenu.Trigger;

// ⇧⌘. opens the menu of what has the keyboard, under it, as a right-click on it. ⇧F10 is Chromium's own to open, off macOS.
addEventListener("keydown", (event) => {
  const on = document.activeElement;
  if (!matches(event, "open-menu") || event.key === "F10" || !on || on.closest("[role=menu]")) return;
  event.preventDefault();
  const { left, bottom } = on.getBoundingClientRect();
  on.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX: left, clientY: bottom }));
});

export function ContextMenuContent({
  className,
  container,
  side,
  align,
  sideOffset,
  alignOffset,
  collisionAvoidance,
  anchor,
  children,
  ...props
}: MenuContentProps) {
  return (
    <BaseContextMenu.Portal container={container}>
      <BaseContextMenu.Positioner
        className="z-popup outline-none"
        side={side}
        align={align}
        sideOffset={sideOffset}
        alignOffset={alignOffset}
        collisionAvoidance={collisionAvoidance}
        anchor={anchor}
      >
        <BaseContextMenu.Popup
          data-slot="context-menu-content"
          className={cx(menuSurface, "max-h-available overflow-x-hidden overflow-y-auto", className)}
          {...props}
        >
          {children}
        </BaseContextMenu.Popup>
      </BaseContextMenu.Positioner>
    </BaseContextMenu.Portal>
  );
}
