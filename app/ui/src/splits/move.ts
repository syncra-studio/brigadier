import type { PointerEvent } from "react";

import { grab } from "../components/grab";
import { land, tabHeld } from "./layout";

/**
 * A press on what stands in a split, a joined tab in its bar or a part's grip: 5 from it, so a click stays one, it's held
 * and shown where it would land (splits/drop.tsx); out of `bar`, that is. Escape, or the window losing the pointer, puts it back.
 */
export function lift({ button, isPrimary, ctrlKey, currentTarget: from, pointerId, clientX, clientY }: PointerEvent, moving: { id: string; whole: boolean; title: string }, bar?: DOMRect): void {
  if (button !== 0 || !isPrimary || ctrlKey) return;
  const listening = new AbortController();
  const { signal } = listening;
  const end = (dropped: boolean) => {
    listening.abort();
    if (!tabHeld.get()) return;
    if (dropped) land();
    tabHeld.set(null);
    grab(false);
  };
  addEventListener("pointermove", ({ pointerId: its, clientX: x, clientY: y }) => {
    if (its !== pointerId || (!tabHeld.get() && Math.hypot(x - clientX, y - clientY) < 5)) return;
    if (!tabHeld.get()) {
      // The release is no click then.
      from.setPointerCapture(pointerId);
      grab(true);
    }
    tabHeld.set({ ...moving, x, y, out: !bar || y < bar.top || y > bar.bottom });
  }, { signal });
  addEventListener("pointerup", (up) => up.pointerId === pointerId && end(true), { signal });
  addEventListener("pointercancel", (gone) => gone.pointerId === pointerId && end(false), { signal });
  addEventListener("blur", () => end(false), { signal });
  addEventListener("keydown", (key) => {
    if (key.key !== "Escape" || !tabHeld.get()) return;
    key.preventDefault();
    key.stopPropagation();
    end(false);
  }, { signal, capture: true });
}
