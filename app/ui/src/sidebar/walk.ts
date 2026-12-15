import { type KeyboardEvent as KeyPress, useCallback, useRef } from "react";

import { useSidebar } from "../components/sidebar";
import { matches } from "../shortcuts";

/** The sidebar's rows the keyboard walks, top to bottom: the space's showing, or a page's nav in its place. */
const navRows = () => [...document.querySelectorAll<HTMLElement>("[data-sidebar=sidebar] [data-nav-row]:not([aria-haspopup])")].filter((each) => !each.closest("[inert]"));
const HOLDS_ROWS = "[data-folder-id], [data-group-id]";

/** The sidebar by keyboard. `picking`: Esc is the picked rows' own. */
export function useWalk(picking: boolean) {
  // ⇧⌘B: the keyboard on the open chat's row, else the first; again, or Esc, back where it was.
  const { setOpen, setLibrary } = useSidebar();
  const cameFrom = useRef<HTMLElement>(null);
  const giveBack = () => {
    const to = cameFrom.current;
    cameFrom.current = null;
    // Gone with the chat it was in: the one open now's composer.
    (to?.isConnected && to !== document.body ? to : document.querySelector<HTMLElement>("[data-slot=composer-card] [contenteditable=true]"))?.focus();
    return Boolean(to);
  };
  const focusRows = useCallback(() => {
    if (document.activeElement?.closest("[data-sidebar=sidebar]") && giveBack()) return;
    cameFrom.current = document.activeElement as HTMLElement;
    setLibrary(false);
    setOpen(true);
    // A frame on, it's shown and takes focus.
    requestAnimationFrame(() => {
      const all = navRows();
      (all.find((each) => each.ariaCurrent === "page") ?? all[0])?.focus();
    });
  }, [setOpen, setLibrary]);
  // Up and Down go row to row; Left folds a folder or group, else goes to the one it's in; Right opens it, else goes in.
  const walk = (event: KeyPress<HTMLElement>) => {
    const all = navRows();
    const at = all.indexOf(event.target as HTMLElement);
    if (at < 0 || event.defaultPrevented) return;
    const row = all[at]!;
    const is = (id: string) => matches(event.nativeEvent, id);
    if (is("walk-sidebar")) all[at + (event.key === "ArrowDown" ? 1 : -1)]?.focus();
    else if (is("fold")) {
      const open = row.ariaExpanded === "true";
      const left = event.key === "ArrowLeft";
      if (row.ariaExpanded && open === left) row.click();
      else if (left) {
        const headOf = (box?: Element | null) => box?.querySelector<HTMLElement>("[data-nav-row]");
        const box = row.closest(HOLDS_ROWS);
        (headOf(box) === row ? headOf(box!.parentElement!.closest(HOLDS_ROWS)) : headOf(box))?.focus();
      } else if (open) all[at + 1]?.focus();
    } else if (!(event.key === "Escape" && !picking && giveBack())) return;
    event.preventDefault();
  };
  return { focusRows, walk };
}
