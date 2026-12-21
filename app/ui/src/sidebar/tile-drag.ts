import { type DragEvent, type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";

import { useDragEnd } from "./drop";
import { fadeAway, grab, land, tileMove } from "./motion";

// Tiles that move by drag, the rest sliding to make room: the favorites (pin-drag.ts) and the spaces (space.tsx). Each is
// its list's child of `data-tile-slot`, holding the tile that moves.

/**
 * Each tile moves from where it shows to its slot and size when tiles move, come or go; one that's gone fades where it
 * was. A width change (the sidebar's edge dragged) just follows. The slot holds the layout box; its tile moves.
 */
function useTileMotion(nav: RefObject<HTMLElement | null>): void {
  const last = useRef(new Map<string, { slot: HTMLElement; at: DOMRect }>());
  const moving = useRef(new WeakMap<Element, Animation>());
  const settle = (resized: boolean) => {
    const list = nav.current;
    if (!list) return;
    const shows = list.getBoundingClientRect();
    if (!shows.width) return;
    // Where its content starts, so a list scrolled sideways under its tiles moves none.
    const box = { x: shows.x - list.scrollLeft, y: shows.y };
    const now = new Map<string, { slot: HTMLElement; at: DOMRect }>();
    for (const slot of [...list.children] as HTMLElement[]) {
      if (slot.hidden) continue;
      const r = slot.getBoundingClientRect();
      now.set(slot.dataset.tileSlot!, { slot, at: new DOMRect(r.x - box.x, r.y - box.y, r.width, r.height) });
    }
    const was = last.current;
    last.current = now;
    const motion = tileMove();
    // Under a page's nav or Create Space, a fading copy would show over them.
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

/** What's held over the tiles: one of them, or one brought in (`item`), and its place among them; -1 off them. */
type Lift<T> = { id: string; at: number; item?: T };

/**
 * A dragged tile lifts out; the rest make room where it would land as the pointer moves, and a drop puts it there.
 * `type` is what its drag carries; `order` takes the new order, when it's new, with what was brought in. `bring` says
 * what else held comes in as a tile, `leaves` which leave their slot (`at` -1) off the tiles, `hold` hears what's
 * dragged and, at the end, null; `lead` children before the tiles stay put.
 */
export function useTileDrag<T extends { id: string }>(
  items: T[],
  type: string,
  order: (ids: string[], brought?: T) => void,
  { bring, leaves, hold, lead = 0 }: { bring?: (types: readonly string[]) => Lift<T> | null; leaves?: (item: T) => boolean; hold?: (item: T | null) => void; lead?: number } = {},
) {
  const nav = useRef<HTMLDivElement>(null);
  const dragging = useRef<string | null>(null);
  // Taken by a handle inside its tile: how far the tile's centre is from the pointer, which picks the slot it's over.
  const aim = useRef({ x: 0, y: 0 });
  const gone = useRef(false);
  const [lift, setLift] = useState<Lift<T> | null>(null);
  // The slots' boxes and gap, read once per layout: a render, a resize or a scroll moves them, a dragover doesn't.
  const boxes = useRef<{ all: DOMRect[]; half: number } | null>(null);
  useLayoutEffect(() => void (boxes.current = null));
  useEffect(() => {
    const moved = () => void (boxes.current = null);
    addEventListener("resize", moved);
    // The strip's own scroll or the list's round the tiles: scrolls don't bubble, so caught on the way down.
    addEventListener("scroll", moved, { capture: true, passive: true });
    return () => {
      removeEventListener("resize", moved);
      removeEventListener("scroll", moved, { capture: true });
    };
  }, []);
  const from = lift ? items.findIndex((each) => each.id === lift.id) : -1;
  const moving = lift?.item ?? items[from];
  const rest = from < 0 ? items : items.toSpliced(from, 1);
  const laid = moving && lift!.at >= 0 ? rest.toSpliced(lift!.at, 0, moving) : rest;
  const out = lift && lift.at < 0 ? items[from] : undefined;
  useTileMotion(nav);
  const drop = () => ((dragging.current = null), (aim.current = { x: 0, y: 0 }), hold?.(null), setLift(null));
  useDragEnd(lift !== null, drop);

  const liftTo = (next: Lift<T>) => {
    if (lift && next.id === lift.id && next.at === lift.at) return;
    if (next.at >= 0) window.brigadier?.haptic("generic");
    setLift(next);
  };

  const onDragOver = (event: DragEvent<HTMLElement>) => {
    gone.current = false;
    const next = lift ?? (event.dataTransfer.types.includes(type) ? null : (bring?.(event.dataTransfer.types) ?? null));
    if (!next || !nav.current) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    // Each takes the half of the gap beside it; one a filter emptied, none.
    boxes.current ??= { all: [...nav.current.children].map((slot) => slot.getBoundingClientRect()), half: parseFloat(getComputedStyle(nav.current).columnGap) / 2 || 4 };
    const { all, half } = boxes.current;
    // Past the tiles' edges, the list's padding or a zone larger than it, its nearest.
    const shown = all.filter((box) => box.height > 0);
    const x = Math.min(Math.max(event.clientX + aim.current.x, Math.min(...shown.map((box) => box.left))), Math.max(...shown.map((box) => box.right)) - 1);
    const y = Math.min(Math.max(event.clientY + aim.current.y, Math.min(...shown.map((box) => box.top))), Math.max(...shown.map((box) => box.bottom)) - 1);
    const over = all.findIndex((box) => box.height > 0 && x >= box.left - half && x < box.right + half && y >= box.top - half && y < box.bottom + half);
    // The slot under the pointer, one after the tiles being the end; off them all, where it was, or the end once back from off.
    const most = next.item ? items.length : items.length - 1;
    const at = over >= 0 ? Math.min(Math.max(over - lead, 0), most) : next.at >= 0 ? next.at : most;
    liftTo({ ...next, at });
  };

  const onDragLeave = (event: DragEvent<HTMLElement>) => {
    if (event.currentTarget.contains(event.relatedTarget as Node)) return;
    // Off the grid before its own tile lifted: it lifts already off.
    if (!lift) return void (gone.current = dragging.current !== null);
    // Its own tile, off the list: one that leaves goes from its slot, any other back to its own.
    if (dragging.current === lift.id && items[from]) liftTo({ id: lift.id, at: leaves?.(items[from]) ? -1 : from });
    else setLift(null);
  };

  const onDrop = (event: DragEvent) => {
    event.preventDefault();
    const next = laid.map((each) => each.id);
    if (lift) {
      land(() => nav.current?.querySelector<HTMLElement>(`[data-tile-slot="${CSS.escape(lift.id)}"] > *`), event, !dragging.current && !grab.shaped);
      if (lift.item || next.some((each, at) => each !== items[at]?.id)) order(next, lift.item);
    }
    drop();
  };

  /** On a tile's slot, or on a handle inside its tile, which then drags the whole tile, its centre picking the slot. */
  const tileDrag = (item: T) => ({
    draggable: true,
    onDragStart: (event: DragEvent) => {
      dragging.current = item.id;
      gone.current = false;
      hold?.(item);
      event.dataTransfer.setData(type, item.id);
      event.dataTransfer.effectAllowed = "move";
      const handle = event.currentTarget as HTMLElement;
      const tile = handle.dataset.tileSlot === undefined ? handle.closest<HTMLElement>("[data-tile-slot] > *") : null;
      const box = tile?.getBoundingClientRect();
      const held = box && { x: event.clientX - box.x, y: event.clientY - box.y };
      if (tile && box && held) {
        event.dataTransfer.setDragImage(tile, held.x, held.y);
        aim.current = { x: box.width / 2 - held.x, y: box.height / 2 - held.y };
      }
      // Emptied once the drag has its picture of the tile; a handle's tile lands from where it's held.
      requestAnimationFrame(() => {
        if (dragging.current !== item.id) return;
        if (tile && held) Object.assign(grab, { el: tile, ...held });
        setLift({ id: item.id, at: gone.current && leaves?.(item) ? -1 : items.indexOf(item) });
      });
    },
    onDragEnd: drop,
  });

  // Entering counts as over: a tile slid under the pointer would refuse a drop till the next dragover.
  return { nav, lift, laid, out, zone: { onDragEnter: onDragOver, onDragOver, onDragLeave, onDrop }, tileDrag };
}
