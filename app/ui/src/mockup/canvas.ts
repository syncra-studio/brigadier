// The canvas under the Mockups tab's designs: how they stand on it, and what moves it.
import { type PointerEvent as ReactPointerEvent, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { gridOf, HEAD, ROW } from "../../../shared/canvas";
import { atHome, attach, detach, dragBy, fitTo, hold, letGo, panBy, roomIn, type Size, zoomBy } from "./engine";

/** Pointer travel before a press becomes a drag, ignoring click jitter. */
const DRAG_PX = 5;

/** How each canvas was last laid out, and the pane that was for: one left moved comes back as it was. */
const grids = new Map<string, { at: string; cols: number; row: number }>();

/** The canvas under the designs: the engine's stage and world, and what moves them. `what` is what's on it: `count` places, their first screens of a size, some still `coming`. */
export function useCanvas(on: boolean, canvas: string, what: string, count: number, size: Size, coming: boolean, commenting: boolean) {
  const pane = useRef<HTMLDivElement>(null);
  const world = useRef<HTMLDivElement>(null);
  const [held, setSpace] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [cols, setCols] = useState(0);
  const [row, setRow] = useState(ROW);
  /** The canvas last laid out here. */
  const laid = useRef("");
  /** One was still to come since it was opened or last fitted by the user: its row stays at the top as the last one lands. */
  const top = useRef(false);
  const drag = useRef<{ id: number; x: number; y: number; moved: boolean } | null>(null);
  // Used since the last fit: a design that grows from a click in it stays where it is.
  const used = useRef(false);

  const fit = (dur?: number, across = cols) => {
    used.current = false;
    const { offsetWidth: w, offsetHeight: h } = world.current!;
    const rounds = pane.current!.parentElement!.querySelector<HTMLElement>("[data-rounds]");
    const one = !across || across >= count;
    fitTo({ x: 0, y: -HEAD, w, h: one && top.current ? Infinity : h + HEAD }, dur, rounds ? rounds.offsetLeft + rounds.offsetWidth : 0, one ? Math.min(h, size.h) + HEAD : undefined);
  };
  const refit = useEffectEvent(() => atHome() && fit(0));
  const grid = () => gridOf(count, size, Math.max(size.h, ...Array.from(world.current!.children, (el) => (el as HTMLElement).offsetHeight)), roomIn(pane.current!));
  const lay = useEffectEvent(() => {
    const { clientWidth: w, clientHeight: h } = pane.current!;
    if (!w || !h) return;
    if (laid.current !== canvas) used.current = top.current = false;
    laid.current = canvas;
    top.current ||= coming;
    const at = `${w} ${h}`, was = grids.get(canvas);
    // Once the user has moved, only another size of the pane lays it out again.
    const stays = was?.at === at && (used.current || !atHome());
    const next = stays ? was : { at, ...grid() };
    grids.set(canvas, next);
    if (next.cols === cols && next.row === row) return void (stays || refit());
    setCols(next.cols);
    setRow(next.row);
  });

  // Only the shown area's canvas has the camera.
  useLayoutEffect(() => {
    const el = pane.current;
    if (!on || !el || !world.current) return;
    attach(canvas, el, world.current);
    lay();
    const sizes = new ResizeObserver(() => lay());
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
  // Another set fits too while the user hasn't moved.
  useLayoutEffect(() => void (on && lay()), [on, what]);
  useLayoutEffect(() => void (on && refit()), [cols, row]);
  // The user's own Fit lays out what came since they moved, too.
  const fitAll = () => {
    const next = grid(), { clientWidth: w, clientHeight: h } = pane.current!;
    grids.set(canvas, { at: `${w} ${h}`, ...next });
    top.current = coming;
    flushSync(() => (setCols(next.cols), setRow(next.row)));
    fit(undefined, next.cols);
  };

  const end = (thrown: boolean) => {
    if (thrown && drag.current?.moved) letGo();
    drag.current = null;
    setDragging(false);
  };
  return {
    pane, world, cols: cols || count, row, fit: fitAll, used, setSpace, held, dragging,
    onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => {
      const at = event.target as Element;
      if (event.button > 1) return;
      hold();
      drag.current = null;
      // A press on a design to comment on it is its own.
      if (event.button === 0 && !held && at.closest(commenting ? "button, .design-box" : "button, .design-beside")) return;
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
