import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { store } from "../onboarding/api";
import { useDragEnd } from "./drop";
import { grab, layer, SPRINGS, spring } from "./motion";

/*
 * What a drag in the sidebar holds follows the pointer as the browser's own picture of it, the row or tile at its size,
 * held where it was taken; its own place stays as it is. A chat, a live folder or a favorite is drawn here instead, and
 * turns into a tile over the favorites and into a row off them. Over a space's dot a chip above it says what letting go
 * does. Where each is and its shape go on it as data, which theme.css (sidebar-held-*) draws.
 */

/** Set by what's under the pointer: what letting go does there. */
export const heldLabel = store<string | null>(null);

/** Over the favorites what's held is a tile, off them a row (pins.tsx says); null, as it was taken. */
export const heldAs = store<"tile" | "row" | null>(null);

// The browser's own picture, none: `follow` draws it.
const BLANK = Object.assign(new Image(), { src: "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7" });

/** A favorite's row, from its tile's picture and name, for when it's held off the grid. */
function rowOf(tile: HTMLElement): HTMLElement {
  const row = document.createElement("div");
  row.className = "flex items-center gap-2 ps-2 pe-1.5 text-sm text-foreground svg:shrink-0 svg:size-icon-md";
  const icon = tile.firstElementChild?.cloneNode(true);
  if (icon) row.append(icon);
  row.append(Object.assign(document.createElement("span"), { className: "min-w-0 flex-1 truncate", textContent: tile.getAttribute("aria-label") }));
  return row;
}

/**
 * Draws what `event` lifts when it's a chat's row, a live folder's or a favorite's tile: at the pointer, held where it
 * was taken, as a row or a tile as `heldAs` says, springing between them. Gone as the drag ends.
 */
function follow(event: DragEvent, el: HTMLElement) {
  const tile = el.matches(".sidebar-tiles > [data-tile-slot]") ? (el.firstElementChild as HTMLElement | null) : null;
  const row = el.matches("li[data-row-id]") || (el.matches("[data-folder-head]") && el.closest("li[data-live]")) ? el.querySelector<HTMLElement>("[data-nav-row]") : null;
  const taken = tile ?? row;
  const over = taken && event.dataTransfer && layer();
  if (!taken || !over) return;
  event.dataTransfer!.setDragImage(BLANK, 0, 0);
  const at = taken.getBoundingClientRect();
  // Where it's held, as a part of it, so a tile and a row are held at the same place.
  const fx = (event.clientX - at.x) / at.width;
  const fy = (event.clientY - at.y) / at.height;
  const anyRow = document.querySelector<HTMLElement>('[data-sidebar="sidebar"] [data-space-active] [data-nav-row]');
  // The row's own fill, unless it's as clear as the layer's: then theme.css's, a hovered row's.
  const fill = grab.fill === getComputedStyle(over).backgroundColor ? "" : grab.fill;
  const box = document.createElement("div");
  box.className = "sidebar-held-picture absolute overflow-hidden";
  over.classList.replace("inset-auto", "sidebar-held-at");
  over.append(box);
  const faces: Record<"tile" | "row", HTMLElement | null> = { tile: null, row: null };
  const face = (as: "tile" | "row", from: Element | null | undefined) => {
    if (faces[as] || !from) return;
    const made = as === "row" && tile ? rowOf(tile) : (from.cloneNode(true) as HTMLElement);
    made.removeAttribute("aria-current");
    if (as === "row") made.dataset.fill = fill;
    box.append((faces[as] = made));
  };
  face(tile ? "tile" : "row", taken);
  const shape = (as: "tile" | "row") => {
    const lifted = as === "tile" ? document.querySelector(".sidebar-tiles > [data-lifted] > *") : null;
    if (as === "tile") face("tile", lifted);
    const size = as === "tile" ? (lifted?.getBoundingClientRect() ?? (tile ? at : null)) : row ? at : { width: el.parentElement!.getBoundingClientRect().width, height: anyRow?.offsetHeight || 30 };
    if (as === "row") face("row", taken);
    if (!size || !faces[as]) return null;
    const radius = as === "tile" ? "10px" : anyRow ? getComputedStyle(anyRow).borderRadius : "10px";
    return { width: `${size.width}px`, height: `${size.height}px`, left: `${-fx * size.width}px`, top: `${-fy * size.height}px`, borderRadius: radius };
  };
  let moves: Animation[] = [];
  const turn = (as: "tile" | "row", now: boolean) => {
    const to = shape(as);
    if (!to) return;
    const look = getComputedStyle(box);
    const was = { width: look.width, height: look.height, left: look.left, top: look.top, borderRadius: look.borderRadius };
    const fades = (["tile", "row"] as const).map((each) => [faces[each], getComputedStyle(faces[each] ?? box).opacity, each === as ? "1" : "0"] as const);
    for (const each of moves) each.cancel();
    Object.assign(box.dataset, to);
    Object.assign(grab, { x: fx * parseFloat(to.width), y: fy * parseFloat(to.height) });
    for (const [el, , opacity] of fades) if (el) el.dataset.opacity = opacity;
    if (now) return;
    const motion = spring(SPRINGS.morph);
    moves = [box.animate([was, to], motion), ...fades.flatMap(([el, from, opacity]) => (el ? [el.animate([{ opacity: from }, { opacity }], motion)] : []))];
  };
  const taking = tile ? "tile" : "row";
  turn(taking, true);
  grab.shaped = true;
  const move = (event: DragEvent) => ((over.dataset.translate = `${event.clientX}px ${event.clientY}px`), over.toggleAttribute("data-out", false));
  // Out of the window, none: the browser draws nothing there either.
  const leave = ({ relatedTarget, clientX: x, clientY: y }: DragEvent) => !relatedTarget && (x <= 0 || y <= 0 || x >= innerWidth || y >= innerHeight) && over.toggleAttribute("data-out", true);
  const unheard = heldAs.subscribe(() => turn(heldAs.get() ?? taking, false));
  // A drag's end, or any mouse move after it, should its end not come.
  const ends = ["drop", "dragend", "mousemove"] as const;
  const done = (event: Event) => {
    removeEventListener("dragover", move, true);
    removeEventListener("dragenter", move, true);
    removeEventListener("dragleave", leave);
    for (const each of ends) removeEventListener(each, done, true);
    unheard();
    grab.shaped = false;
    // Let go, it's there one more frame, till its landing (motion.ts land) draws it.
    if (event.type === "drop") requestAnimationFrame(() => over.remove());
    else over.remove();
  };
  move(event);
  // Before any list takes the event for itself, so it follows over them too.
  addEventListener("dragover", move, true);
  addEventListener("dragenter", move, true);
  addEventListener("dragleave", leave);
  for (const each of ends) addEventListener(each, done, true);
}

export function HeldChip() {
  // Moved by the pointer straight on the chip; React hears only that it has a place.
  const at = useRef<{ x: number; y: number } | null>(null);
  const chip = useRef<HTMLSpanElement | null>(null);
  const [placed, setPlaced] = useState(false);
  const put = () => {
    if (!chip.current || !at.current) return;
    Object.assign(chip.current.dataset, { x: `${at.current.x}px`, y: `${at.current.y}px` });
  };
  const label = heldLabel.use();
  useEffect(() => {
    const start = (event: DragEvent) => {
      const el = event.target;
      if (!(el instanceof HTMLElement)) return;
      const box = el.getBoundingClientRect();
      const row = el.matches("[data-nav-row]") ? el : el.querySelector("[data-nav-row]");
      Object.assign(grab, { el, x: event.clientX - box.x, y: event.clientY - box.y, fill: row ? getComputedStyle(row).backgroundColor : "" });
      follow(event, el);
    };
    addEventListener("dragstart", start);
    return () => removeEventListener("dragstart", start);
  }, []);
  const on = label !== null;
  useEffect(() => {
    if (!on) return;
    const over = (event: DragEvent) => {
      at.current = { x: event.clientX, y: event.clientY - grab.y };
      put();
      setPlaced(true);
    };
    addEventListener("dragover", over, true);
    return () => {
      removeEventListener("dragover", over, true);
      at.current = null;
      setPlaced(false);
    };
  }, [on]);
  useDragEnd(on, () => heldLabel.set(null));
  if (!on || !placed) return null;
  return createPortal(
    <span ref={(el) => void ((chip.current = el), put())} className="sidebar-held pointer-events-none fixed z-popup flex max-w-48 items-center rounded-control bg-popover px-2 py-1 text-xs shadow-overlay">
      <span className="truncate">{label}</span>
    </span>,
    document.body,
  );
}
