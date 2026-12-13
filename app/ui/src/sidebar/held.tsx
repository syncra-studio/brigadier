import { type CSSProperties, useEffect, useState } from "react";
import { createPortal } from "react-dom";

import { store } from "../onboarding/api";

/*
 * What a drag in the sidebar holds (a chat, a project), drawn small, up and right of the pointer, so it never covers
 * the row, line or foot icon it would land on; over a space's icon it says what letting go there does.
 */

/** Set by what's under the pointer: what letting go does there. */
export const heldLabel = store<string | null>(null);

// The browser's own drag image, a copy of the row under the pointer, is swapped for nothing.
const BLANK = new Image();
BLANK.src = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

export function HeldChip() {
  const [held, setHeld] = useState<{ title: string; x: number; y: number } | null>(null);
  const label = heldLabel.use();
  useEffect(() => {
    let frame = 0;
    const start = (event: DragEvent) => {
      const from = (event.target as Element).closest?.('[data-sidebar="sidebar"] :is([data-row-id], [data-group-id] > div, [data-folder-head])');
      if (!from) return;
      event.dataTransfer?.setDragImage(BLANK, 0, 0);
      const title = from.querySelector(".truncate")?.textContent ?? "";
      setHeld({ title, x: event.clientX, y: event.clientY });
    };
    const over = (event: DragEvent) => {
      const { clientX: x, clientY: y } = event;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => setHeld((was) => was && { ...was, x, y }));
    };
    const end = () => {
      cancelAnimationFrame(frame);
      setHeld(null);
      heldLabel.set(null);
    };
    addEventListener("dragstart", start);
    addEventListener("dragover", over);
    addEventListener("dragend", end);
    addEventListener("drop", end);
    return () => {
      removeEventListener("dragstart", start);
      removeEventListener("dragover", over);
      removeEventListener("dragend", end);
      removeEventListener("drop", end);
    };
  }, []);
  if (!held) return null;
  const at = { "--held-x": `${held.x}px`, "--held-y": `${held.y}px` } as CSSProperties;
  return createPortal(
    <span className="sidebar-held pointer-events-none fixed z-popup flex max-w-48 items-center rounded-control bg-popover px-2 py-1 text-xs shadow-overlay" {...{ style: at }}>
      <span className="truncate">{label ?? held.title}</span>
    </span>,
    document.body,
  );
}
