// The canvas under the Mockups tab's designs: how they stand on it, and what moves it.
import { type PointerEvent as ReactPointerEvent, useEffectEvent, useLayoutEffect, useRef, useState } from "react";

import { atHome, attach, detach, dragBy, fitTo, hold, letGo, panBy, zoomBy } from "./engine";

/** Pointer travel before a press becomes a drag, ignoring click jitter. */
const DRAG_PX = 5;
/** Room over the designs for their headers. */
const HEAD = 56;

/** Between two designs, and between two rows of them: the theme's. */
const GAP = 120, ROW = 300;
/** As many beside each other as shows them largest in a pane of `w` by `h`. */
function columnsFor(count: number, size: { w: number; h: number }, w: number, h: number): number {
  const zoom = (cols: number) => Math.min(w / (cols * (size.w + GAP)), h / (Math.ceil(count / cols) * (size.h + ROW)));
  return Array.from({ length: count }, (_, at) => at + 1).reduce((best, cols) => (zoom(cols) > zoom(best) * 1.02 ? cols : best), 1);
}

/** The canvas under the designs: the engine's stage and world, and what moves them. `what` is what's on it: `count` places of a size. */
export function useCanvas(on: boolean, canvas: string, what: string, count: number, size: { w: number; h: number }, tool: "hand" | "comment" | null) {
  const pane = useRef<HTMLDivElement>(null);
  const world = useRef<HTMLDivElement>(null);
  const [space, setSpace] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [cols, setCols] = useState(1);
  const drag = useRef<{ id: number; x: number; y: number; moved: boolean } | null>(null);
  // Used since the last fit: a design that grows from a click in it stays where it is.
  const used = useRef(false);
  const held = space || tool === "hand";

  const fit = (dur?: number) => {
    used.current = false;
    const { offsetWidth: w, offsetHeight: h } = world.current!;
    const rounds = pane.current!.parentElement!.querySelector<HTMLElement>("[data-rounds]");
    fitTo({ x: 0, y: -HEAD, w, h: h + HEAD }, dur, rounds ? rounds.offsetLeft + rounds.offsetWidth : 0);
  };
  const refit = useEffectEvent(() => atHome() && fit(0));
  const lay = useEffectEvent(() => {
    const el = pane.current!;
    if (el.clientWidth && el.clientHeight) setCols(columnsFor(count, size, el.clientWidth - 80, el.clientHeight - 240));
  });

  // Only the shown area's canvas has the camera.
  useLayoutEffect(() => {
    const el = pane.current;
    if (!on || !el || !world.current) return;
    attach(canvas, el, world.current);
    lay();
    refit();
    const sizes = new ResizeObserver((entries) => {
      if (used.current && entries.every((entry) => entry.target !== el)) return;
      lay();
      refit();
    });
    sizes.observe(el);
    sizes.observe(world.current);
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const unit = event.deltaMode === 1 ? 16 : 1;
      const { left, top } = el.getBoundingClientRect();
      // A pinch, as the browser tells it.
      if (event.ctrlKey || event.metaKey) zoomBy(Math.exp((-event.deltaY * unit) / 100), event.clientX - left, event.clientY - top);
      else panBy(-event.deltaX * unit, -event.deltaY * unit);
    };
    const release = (event: KeyboardEvent) => event.code === "Space" && setSpace(false);
    const blur = () => setSpace(false);
    el.addEventListener("wheel", wheel, { passive: false });
    addEventListener("keyup", release);
    addEventListener("blur", blur);
    return () => {
      sizes.disconnect();
      el.removeEventListener("wheel", wheel);
      removeEventListener("keyup", release);
      removeEventListener("blur", blur);
      blur();
      detach(canvas);
    };
  }, [on, canvas]);
  // Another set, or a build beside it, fits too while the user hasn't moved.
  useLayoutEffect(() => void (on && lay()), [on, what]);
  useLayoutEffect(() => void (on && refit()), [on, what, cols]);

  const end = (thrown: boolean) => {
    if (thrown && drag.current?.moved) letGo();
    drag.current = null;
    setDragging(false);
  };
  return {
    pane, world, cols, fit: () => fit(), used, setSpace, held, dragging,
    onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => {
      const at = event.target as Element;
      if (event.button > 1) return;
      hold();
      drag.current = null;
      // A press on a design to comment on it is its own.
      if (event.button === 0 && !held && at.closest(tool === "comment" ? "button, .design-box" : "button, .design-beside")) return;
      drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, moved: false };
    },
    onPointerMove: (event: ReactPointerEvent<HTMLDivElement>) => {
      const from = drag.current;
      if (from?.id !== event.pointerId) return;
      if (!event.buttons || !on) return end(false);
      const dx = event.clientX - from.x, dy = event.clientY - from.y;
      if (!from.moved && Math.hypot(dx, dy) < DRAG_PX) return;
      // Only now, or a click would be the canvas's and not what's under it.
      if (!from.moved) event.currentTarget.setPointerCapture(event.pointerId);
      drag.current = { id: from.id, x: event.clientX, y: event.clientY, moved: true };
      setDragging(true);
      dragBy(dx, dy);
    },
    onLostPointerCapture: () => end(true),
  };
}
