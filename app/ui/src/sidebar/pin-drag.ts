import { type DragEvent, type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";

import { type Pin, type Place, findPin, newPinId } from "../../../shared/pins";
import { useDaemon } from "../daemon";
import { FOLDER_DRAG, heldFolder, heldProject, PROJECT_DRAG, useDragEnd } from "./drop";
import { fadeAway, land, tileMove } from "./motion";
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
 * Each tile moves from where it shows to its slot and size when pins move, come or go; one that's gone fades where it
 * was. A width change (the sidebar's edge dragged) just follows. The slot holds the layout box; its tile moves.
 */
function useTileMotion(nav: RefObject<HTMLElement | null>): void {
  const last = useRef(new Map<string, { slot: HTMLElement; at: DOMRect }>());
  const moving = useRef(new WeakMap<Element, Animation>());
  const settle = (resized: boolean) => {
    const list = nav.current;
    if (!list) return;
    const box = list.getBoundingClientRect();
    if (!box.width) return;
    const now = new Map<string, { slot: HTMLElement; at: DOMRect }>();
    for (const slot of [...list.children] as HTMLElement[]) {
      if (slot.hidden) continue;
      const r = slot.getBoundingClientRect();
      now.set(slot.dataset.pinSlot!, { slot, at: new DOMRect(r.x - box.x, r.y - box.y, r.width, r.height) });
    }
    const was = last.current;
    last.current = now;
    const motion = tileMove();
    // Under the Library, a page's nav or Create Space, a fading copy would show over them.
    if (was.size === 0 || resized || !motion.duration || list.closest("[inert]")) return;
    for (const [key, { slot, at }] of was) {
      const tile = slot.firstElementChild as HTMLElement | null;
      // One being dragged is the pointer's, off the grid or not.
      if (now.has(key) || !tile || slot.isConnected || slot.dataset.lifted !== undefined) continue;
      fadeAway(tile, new DOMRect(box.x + at.x, box.y + at.y, at.width, at.height), motion);
    }
    for (const [key, { slot, at }] of now) {
      const tile = slot.firstElementChild as HTMLElement | null;
      const then = was.get(key)?.at;
      if (!tile) continue;
      if (then && Math.abs(then.x - at.x) < 0.5 && Math.abs(then.y - at.y) < 0.5 && Math.abs(then.width - at.width) < 0.5) continue;
      // From where it shows, maybe mid-move: its old slot plus how far the move still has it off its slot.
      const shown = tile.getBoundingClientRect();
      moving.current.get(tile)?.cancel();
      const frames: Keyframe[] = then
        ? [
            { translate: `${then.x + shown.x - box.x - 2 * at.x}px ${then.y + shown.y - box.y - 2 * at.y}px`, width: `${then.width + shown.width - at.width}px` },
            { translate: "0px 0px", width: "100%" },
          ]
        : [{ opacity: 0 }, { opacity: 1 }];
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
    // Each takes the half of the 8px gap beside it.
    const over = slots.findIndex((slot) => {
      const box = slot.getBoundingClientRect();
      return event.clientX >= box.left - 4 && event.clientX < box.right + 4 && event.clientY >= box.top - 4 && event.clientY < box.bottom + 4;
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
    if (lift) land(() => nav.current?.querySelector<HTMLElement>(`[data-pin-slot="${CSS.escape(lift.id)}"] > *`), event, !dragging.current);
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
