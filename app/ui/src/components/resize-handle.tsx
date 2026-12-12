import { type PointerEvent as ReactPointerEvent, useRef } from "react";

import { cx } from "./cx";

/** A theme length (rem) in CSS pixels. */
export const px = (name: string) => {
  const root = getComputedStyle(document.documentElement);
  return Number.parseFloat(root.getPropertyValue(name)) * Number.parseFloat(root.fontSize);
};

/**
 * The grab area straddling a column's edge (the old SidebarResizeHandle): Files' start edge, or with `end` the left
 * sidebar's: 8 wide just past its edge, top to bottom over the titlebar row too, with no line [D21 D188]. The
 * width goes on `holder`'s data-width while dragged. Dragged under `hideBelow` it closes; with `onOpen` the drag goes on,
 * and coming back over it opens again, a tap on the trackpad each way (no closer than half a second apart). Slowed near
 * `rest`, it holds there with a tap [Arc's numbers].
 */

/** Under this speed (px a ms) a drag near the default holds there. */
const SNAP_SPEED = 0.05;
/** The least time (ms) between two taps as the drag closes and opens it. */
const TAP_REST = 500;
export function ResizeHandle({ label, resizing, setResizing, onWidth, onClose, onOpen, onReset, hideBelow, rest, end = false, min = "--spacing-sidebar-min", max = "--spacing-sidebar-max", holder = (handle) => handle.parentElement }: {
  label: string;
  end?: boolean;
  /** The width it closes under, a theme length; half its least by default. */
  hideBelow?: string;
  /** Its default width, a theme length: dragged within `--spacing-left-sidebar-snap` of it, it holds there. */
  rest?: string;
  /** A double-click: back to the default width. */
  onReset?: () => void;
  onOpen?: () => void;
  /** The width's range, theme lengths. */
  min?: string;
  max?: string;
  holder?: (handle: HTMLElement) => Element | null;
  resizing: boolean;
  setResizing: (resizing: boolean) => void;
  onWidth: (width: number) => void;
  onClose: () => void;
}) {
  const start = useRef<{ x: number; width: number; closed: boolean; at: number; time: number; snapped: boolean; tapped: number } | null>(null);
  const latest = useRef<number | null>(null);

  const stop = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!start.current) return;
    start.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    setResizing(false);
    if (latest.current !== null) onWidth(latest.current);
  };

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      data-resizing={resizing || undefined}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        const panel = event.currentTarget.previousElementSibling;
        if (!panel) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        start.current = { x: event.clientX, width: panel.getBoundingClientRect().width, closed: false, at: event.clientX, time: event.timeStamp, snapped: false, tapped: -Infinity };
        latest.current = null;
        setResizing(true);
      }}
      onPointerMove={(event) => {
        if (!start.current) return;
        // A release that never reached the handle still ends the drag, so the width is kept app-wide [D1033].
        if (!(event.buttons & 1)) return stop(event);
        const rtl = getComputedStyle(event.currentTarget).direction === "rtl";
        const wanted = start.current.width + (event.clientX - start.current.x) * (rtl !== end ? 1 : -1);
        const least = px(min);
        const drag = start.current;
        const speed = Math.abs(event.clientX - drag.at) / Math.max(event.timeStamp - drag.time, 1);
        drag.at = event.clientX;
        drag.time = event.timeStamp;
        const tap = () => {
          if (event.timeStamp - drag.tapped < TAP_REST) return;
          drag.tapped = event.timeStamp;
          window.brigadier?.haptic("generic");
        };
        if (wanted < (hideBelow ? px(hideBelow) : least / 2)) {
          if (start.current.closed) return;
          // Closed by the drag, it keeps the width it had when the drag began, for when it opens again.
          latest.current = Math.round(start.current.width);
          holder(event.currentTarget)?.setAttribute("data-width", String(latest.current));
          start.current.closed = true;
          tap();
          if (!onOpen) stop(event);
          onClose();
          return;
        }
        if (start.current.closed) {
          start.current.closed = false;
          tap();
          onOpen?.();
        }
        const near = Boolean(rest) && Math.abs(wanted - px(rest!)) <= px("--spacing-left-sidebar-snap");
        const snapped = near && (drag.snapped || speed < SNAP_SPEED);
        if (snapped && !drag.snapped) window.brigadier?.haptic("generic");
        drag.snapped = snapped;
        const held = snapped ? px(rest!) : wanted;
        latest.current = Math.round(Math.min(Math.max(held, least), px(max)));
        // Follows the pointer without a render; the width is kept when the drag ends.
        holder(event.currentTarget)?.setAttribute("data-width", String(latest.current));
      }}
      onDoubleClick={onReset}
      onPointerUp={stop}
      onPointerCancel={stop}
      onLostPointerCapture={stop}
      className={cx(
        "group/resize absolute bottom-0 z-10 flex cursor-col-resize",
        end ? "app-no-drag end-0 top-0 w-2 translate-x-full rtl:-translate-x-full" : "start-0 top-0 w-resize-handle -translate-x-1/2 justify-center rtl:translate-x-1/2",
      )}
    >
      {/* The left sidebar's shows no line, as Arc's: the cursor alone says it resizes. */}
      {!end && <span className="w-px bg-resize-line opacity-0 group-hover/resize:opacity-100 group-data-resizing/resize:opacity-100" />}
    </div>
  );
}
