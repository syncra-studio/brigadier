import { ContextMenu as BaseContextMenu } from "@base-ui/react/context-menu";

import { cx } from "./cx";
import { menuSurface, type MenuContentProps, useSystemMenu } from "./menu";

// Its rows are the dropdown menu's: the same parts and looks.
export {
  DropdownMenuItem as ContextMenuItem,
  DropdownMenuSeparator as ContextMenuSeparator,
} from "./menu";

/** A menu opened by a right-click (or the context-menu key) on its trigger, styled like the others. */
export const ContextMenu = BaseContextMenu.Root;
export type ContextMenuActions = BaseContextMenu.Root.Actions;
export const ContextMenuTrigger = BaseContextMenu.Trigger;

export function ContextMenuContent({
  className,
  container,
  side,
  align,
  sideOffset,
  alignOffset,
  collisionAvoidance,
  anchor,
  native,
  children,
  ...props
}: MenuContentProps) {
  const system = useSystemMenu(native);
  return (
    <BaseContextMenu.Portal container={container}>
      <BaseContextMenu.Positioner
        className={cx("z-popup outline-none", system.unseen && "invisible")}
        side={side}
        align={align}
        sideOffset={sideOffset}
        alignOffset={alignOffset}
        collisionAvoidance={collisionAvoidance}
        anchor={anchor}
      >
        <BaseContextMenu.Popup
          ref={system.ref}
          data-slot="context-menu-content"
          className={cx(menuSurface, "max-h-available overflow-x-hidden overflow-y-auto", className)}
          {...props}
        >
          <system.Around value={system.unseen}>{children}</system.Around>
        </BaseContextMenu.Popup>
      </BaseContextMenu.Positioner>
    </BaseContextMenu.Portal>
  );
}
