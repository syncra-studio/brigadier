import { type RefObject, useLayoutEffect } from "react";

import { landing } from "../projects/adding";
import { spring, SPRINGS } from "./motion";

/**
 * Lands a project added from anywhere (the Add project sheet, ⌘K, Open Folder) as a group in the space showing: once
 * Rust puts it there it scrolls into view and its header pops; with `from`, its name flies from there to the header.
 * Called after useSpaceSwipe, so the strip is back on its space first.
 */
export function useLanding(space: string, viewport: RefObject<HTMLElement | null>, track: RefObject<HTMLElement | null>) {
  const landed = landing.use();
  useLayoutEffect(() => {
    const group = landed && viewport.current?.querySelector<HTMLElement>(`[data-space-id="${CSS.escape(space)}"] [data-group-id="${CSS.escape(landed.id)}"]`);
    // Till Rust puts it here, nothing to land on.
    if (!landed || !group) return;
    landing.set(null);
    const header = group.firstElementChild as HTMLElement;
    const how = spring(SPRINGS.space);
    group.scrollIntoView({ block: "nearest" });
    if (landed.from) {
      // The strip jumps there, as the name is what moves.
      for (const each of track.current?.getAnimations() ?? []) each.finish();
      const to = header.getBoundingClientRect();
      header.animate([{ translate: `${landed.from.left - to.left}px ${landed.from.top - to.top}px` }, { translate: "0" }], how);
      for (const each of group.querySelectorAll(":scope > :not(:first-child)"))
        each.animate([{ opacity: 0, translate: "0 10px" }, { opacity: 0, translate: "0 10px", offset: 0.35 }, { opacity: 1, translate: "0" }], how);
    } else header.animate([{ scale: 0.96, opacity: 0 }, { scale: 1, opacity: 1 }], how);
  });
}
