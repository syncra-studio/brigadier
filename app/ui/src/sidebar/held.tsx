import { type CSSProperties, useEffect, useState } from "react";
import { createPortal } from "react-dom";

import { store } from "../onboarding/api";
import { useDragEnd } from "./drop";
import { grab } from "./motion";

/*
 * What a drag in the sidebar holds follows the pointer as the browser's own picture of it, the row or tile at its size,
 * held where it was taken; its own place stays as it is. Over a space's foot icon a chip above it says what letting go does.
 */

/** Set by what's under the pointer: what letting go does there. */
export const heldLabel = store<string | null>(null);

export function HeldChip() {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const label = heldLabel.use();
  useEffect(() => {
    const start = (event: DragEvent) => {
      const el = event.target;
      if (!(el instanceof HTMLElement)) return;
      const box = el.getBoundingClientRect();
      const row = el.matches("[data-nav-row]") ? el : el.querySelector("[data-nav-row]");
      Object.assign(grab, { el, x: event.clientX - box.x, y: event.clientY - box.y, fill: row ? getComputedStyle(row).backgroundColor : "" });
    };
    addEventListener("dragstart", start);
    return () => removeEventListener("dragstart", start);
  }, []);
  const on = label !== null;
  useEffect(() => {
    if (!on) return;
    const over = (event: DragEvent) => setAt({ x: event.clientX, y: event.clientY - grab.y });
    addEventListener("dragover", over);
    return () => {
      removeEventListener("dragover", over);
      setAt(null);
    };
  }, [on]);
  useDragEnd(on, () => heldLabel.set(null));
  if (!on || !at) return null;
  const spot = { "--held-x": `${at.x}px`, "--held-y": `${at.y}px` } as CSSProperties;
  return createPortal(
    <span className="sidebar-held pointer-events-none fixed z-popup flex max-w-48 items-center rounded-control bg-popover px-2 py-1 text-xs shadow-overlay" {...{ style: spot }}>
      <span className="truncate">{label}</span>
    </span>,
    document.body,
  );
}
