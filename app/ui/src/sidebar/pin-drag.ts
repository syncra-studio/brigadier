import { type DragEvent, type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";

import { type Pin, type Place, findPin, newPinId } from "../../../shared/pins";
import { useDaemon } from "../daemon";
import { FOLDER_DRAG, heldFolder, heldProject, PROJECT_DRAG, useDragEnd } from "./drop";
import { SPRINGS, spring } from "./motion";
import { orderPins, pinPlace, unpin } from "./pin-store";
import { held, ROW_DRAG } from "./row";
import { useSpaces } from "./spaces";

// The favorites grid's drags (pins.tsx's tiles): a tile moved, a chat, project or folder brought in, one taken out.

const PIN_DRAG = "application/x-brigadier-pin";
// The tiles that stand for something in a space, which a drag out of the grid onto its list stops being favorites.
const OUT = new Set<Pin["kind"]>(["session", "project", "folder"]);
/** The tile held while it can be dragged out: its pin's id, else "". */
const heldPin = { id: "" };

/** A space's list's part in a tile's drag out: a chat, project or folder tile let go there stops being a favorite. */
export const pinOut = {
  onDragOver: (event: DragEvent) => {
    if (!heldPin.id || !event.dataTransfer.types.includes(PIN_DRAG)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
  },
  onDrop: (event: DragEvent) => {
    if (!heldPin.id || !event.dataTransfer.types.includes(PIN_DRAG)) return;
    event.preventDefault();
    unpin(heldPin.id);
    heldPin.id = "";
  },
};

/**
 * Each tile springs from where it shows to its slot when pins move, come or go, or a row takes more or fewer. A
 * width change alone (the sidebar's edge dragged) just follows. The slot holds the layout box; its tile moves.
 */
function useTileMotion(nav: RefObject<HTMLElement | null>): void {
  const last = useRef<{ at: Map<string, DOMRect>; across: number }>({ at: new Map(), across: 0 });
  const moving = useRef(new WeakMap<Element, Animation>());
  const settle = (resized: boolean) => {
    const list = nav.current;
    if (!list) return;
    const box = list.getBoundingClientRect();
    if (!box.width) return;
    const slots = ([...list.children] as HTMLElement[]).filter((slot) => !slot.hidden);
    const at = new Map<string, DOMRect>();
    for (const slot of slots) {
      const r = slot.getBoundingClientRect();
      at.set(slot.dataset.pinSlot!, new DOMRect(r.x - box.x, r.y - box.y, r.width, r.height));
    }
    const top = [...at.values()][0]?.y ?? 0;
    const across = [...at.values()].filter((each) => Math.abs(each.y - top) < 1).length;
    const was = last.current;
    last.current = { at, across };
    if (was.at.size === 0 || (resized && across === was.across)) return;
    const reflow = [...at].some(([key, now]) => Math.abs((was.at.get(key)?.width ?? now.width) - now.width) > 0.5);
    const motion = spring(reflow ? SPRINGS.tileReflow : SPRINGS.tileMove);
    if (!motion.duration) return;
    for (const slot of slots) {
      const tile = slot.firstElementChild as HTMLElement | null;
      const now = at.get(slot.dataset.pinSlot!)!;
      const then = was.at.get(slot.dataset.pinSlot!);
      if (!tile) continue;
      if (then && Math.abs(then.x - now.x) < 0.5 && Math.abs(then.y - now.y) < 0.5 && Math.abs(then.width - now.width) < 0.5) continue;
      // From where it shows, maybe mid-spring: its old slot plus how far the spring still has it off its slot.
      const shown = tile.getBoundingClientRect();
      const x = then ? then.x + shown.x - box.x - 2 * now.x : 0;
      const y = then ? then.y + shown.y - box.y - 2 * now.y : 0;
      const width = then ? then.width + shown.width - now.width : 0;
      moving.current.get(tile)?.cancel();
      const frames: Keyframe[] = then
        ? [
            { translate: `${x}px ${y}px`, width: `${width}px` },
            { translate: "0px 0px", width: "100%" },
          ]
        : [
            { opacity: 0, scale: 0.8 },
            { opacity: 1, scale: 1 },
          ];
      moving.current.set(tile, tile.animate(frames, motion));
    }
  };
  useLayoutEffect(() => settle(false));
  useEffect(() => {
    const list = nav.current;
    if (!list) return;
    const watch = new ResizeObserver(() => settle(true));
    watch.observe(list);
    return () => watch.disconnect();
  }, []);
}

/**
 * A dragged tile lifts out; the rest make room where it would land as the pointer moves, and a drop puts it there.
 * A chat, project or folder held over the grid comes in the same way, a new tile (`pin`) or its own lifted; one of the
 * grid's own of those held off the grid leaves its slot (`at` -1).
 */
export function usePinDrag(pins: Pin[]) {
  const every = useDaemon();
  const spaces = useSpaces();
  const nav = useRef<HTMLElement>(null);
  const dragging = useRef<string | null>(null);
  const [lift, setLift] = useState<{ id: string; at: number; pin?: Pin } | null>(null);
  const from = lift ? pins.findIndex((each) => each.id === lift.id) : -1;
  const moving = lift?.pin ?? pins[from];
  const rest = from < 0 ? pins : pins.toSpliced(from, 1);
  const laid = moving && lift!.at >= 0 ? rest.toSpliced(lift!.at, 0, moving) : rest;
  const out = lift && lift.at < 0 ? pins[from] : undefined;
  useTileMotion(nav);
  const drop = () => ((dragging.current = null), (heldPin.id = ""), setLift(null));
  useDragEnd(lift !== null, drop);

  const liftTo = (next: { id: string; at: number; pin?: Pin }) => {
    if (lift && next.id === lift.id && next.at === lift.at) return;
    if (next.at >= 0) window.brigadier?.haptic("generic");
    setLift(next);
  };

  // What's held, as a place a tile could stand for.
  const heldPlace = (types: readonly string[]): Place | null => {
    if (types.includes(ROW_DRAG)) {
      const row = every.rows?.find((each) => each.id === held.id);
      return row ? { kind: "session", session: row.id, label: row.title } : null;
    }
    if (types.includes(PROJECT_DRAG)) return heldProject.id ? { kind: "project", project: heldProject.id, label: heldProject.name } : null;
    const folder = types.includes(FOLDER_DRAG) ? spaces.folders.find((each) => each.id === heldFolder.id) : undefined;
    return folder ? { kind: "folder", folder: folder.id, label: folder.name } : null;
  };

  const onDragOver = (event: DragEvent<HTMLElement>) => {
    let next = lift;
    if (!next && !event.dataTransfer.types.includes(PIN_DRAG)) {
      const place = heldPlace(event.dataTransfer.types);
      const own = place && findPin(pins, place);
      const id = newPinId();
      next = own ? { id: own.id, at: pins.indexOf(own) } : place ? { id, at: pins.length, pin: { ...place, id } as Pin } : null;
    }
    if (!next) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    const slots = [...event.currentTarget.children];
    const over = slots.findIndex((slot) => {
      const box = slot.getBoundingClientRect();
      return event.clientX >= box.left && event.clientX < box.right && event.clientY >= box.top && event.clientY < box.bottom;
    });
    // The slot under the pointer, the + one being the end; off them all, where it was, or the end once back from off.
    const most = next.pin ? pins.length : pins.length - 1;
    const at = over >= 0 ? Math.min(over, most) : next.at >= 0 ? next.at : most;
    liftTo({ ...next, at });
  };

  const onDragLeave = (event: DragEvent<HTMLElement>) => {
    if (!lift || event.currentTarget.contains(event.relatedTarget as Node)) return;
    // Its own tile, off the grid: a chat, project or folder's leaves its slot, any other goes back to its own.
    if (dragging.current === lift.id && pins[from]) liftTo({ id: lift.id, at: OUT.has(pins[from].kind) ? -1 : from });
    else setLift(null);
  };

  const onDrop = (event: DragEvent) => {
    event.preventDefault();
    const next = laid.map((each) => each.id);
    if (lift?.pin) {
      const { id: _, ...place } = lift.pin;
      pinPlace(place as Place, lift.id);
      orderPins(next);
    } else if (lift && next.some((each, at) => each !== pins[at]?.id)) orderPins(next);
    drop();
  };

  const tileDrag = (pin: Pin, index: number) => ({
    onDragStart: (event: DragEvent) => {
      dragging.current = pin.id;
      heldPin.id = OUT.has(pin.kind) ? pin.id : "";
      event.dataTransfer.setData(PIN_DRAG, pin.id);
      event.dataTransfer.effectAllowed = "move";
      // Emptied once the drag has its picture of the tile.
      requestAnimationFrame(() => dragging.current === pin.id && setLift({ id: pin.id, at: index }));
    },
    onDragEnd: drop,
  });

  return { nav, lift, laid, out, onDragOver, onDragLeave, onDrop, tileDrag };
}
