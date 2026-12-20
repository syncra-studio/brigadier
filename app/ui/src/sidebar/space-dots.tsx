import { type DragEvent, useEffect, useLayoutEffect, useRef, useState, type WheelEvent } from "react";

import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "../components/context-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip";
import { heldProject, PROJECT_DRAG } from "./drop";
import { heldLabel } from "./held";
import { held, ROW_DRAG } from "./row";
import { nameOf, type Space, useSpaceDrag } from "./space";
import { SpaceMenuItems } from "./space-menu";
import { attentionOf } from "../../../shared/rows";

export type FootProps = {
  /** The user's spaces, and a new one at the end while it shows. */
  spaces: Space[];
  current: string;
  /** A new space's id while it shows, not kept yet. */
  draft: string | null;
  active: string | null;
  onSpace: (id: string) => void;
  /** A chat let go on a space (`to`); with none, only asks where it is and whether it may move alone. */
  onChat: (session: string, to: string | null) => { at: string; loose: boolean } | undefined;
  onProject: (project: string, to: string) => void;
};

/** A dot's slot: as wide as the dot's hit, the strip a whole number of them. At most five show; the rest scroll. */
const SLOT = 16;
const MOST = 5;
/** Floating, the strip's centre this far above the row's top. */
const LIFT = -9;

/**
 * Each space as a dot, the showing one lit, a blue one where something needs you, a full one where an agent works. In the
 * row it sits centred in the room between Usage and +; while an update pill takes that room it glides up and floats just
 * above. Five at most; with more the strip scrolls a dot at a time, keeping the showing space in view, and fades at the
 * edge with more. Each takes a click, right-click menu, drag to reorder, a chat or project dropped on one.
 */
export function SpaceDots({ spaces, current, draft, active, onSpace, onChat, onProject, float }: FootProps & { float: boolean }) {
  const drag = useSpaceDrag(spaces);
  const [place, setPlace] = useState<{ x: number; y: number; n: number } | null>(null);
  const [moved, setMoved] = useState(false);
  const count = drag.shown.length;
  const at = drag.shown.findIndex((each) => each.id === current);

  // Where it sits: measured off the row's own buttons, again whenever one of them changes width.
  useLayoutEffect(() => {
    const el = drag.nav.current?.closest<HTMLElement>(".sidebar-foot");
    if (!el) return;
    // In the foot's own layout pixels (it is the buttons' offset parent).
    const measure = () => {
      const usage = el.querySelector<HTMLElement>("[data-usage]");
      const plus = el.querySelector<HTMLElement>(".sidebar-plus-btn");
      if (!usage || !plus) return;
      const most = Math.min(MOST, count);
      if (float) return setPlace({ x: el.offsetWidth / 2, y: LIFT, n: most });
      const start = usage.offsetLeft + usage.offsetWidth;
      const room = plus.offsetLeft - start - 8;
      setPlace({ x: (start + plus.offsetLeft) / 2, y: el.offsetHeight / 2, n: Math.max(1, Math.min(most, Math.floor(room / SLOT))) });
    };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    el.querySelectorAll(".sidebar-foot-button").forEach((each) => watch.observe(each));
    return () => watch.disconnect();
  }, [float, count]);
  // Placed once without motion, then every move glides.
  useEffect(() => {
    if (place && !moved) requestAnimationFrame(() => setMoved(true));
  }, [place, moved]);

  // The showing space kept in view with one neighbour either side where there is one, never under a faded edge: the
  // strip moves only as far as it must.
  const n = place?.n ?? MOST;
  useEffect(() => {
    const nav = drag.nav.current;
    if (!nav || at < 0) return;
    const first = Math.round(nav.scrollLeft / SLOT);
    const pad = n >= 3 ? 1 : 0;
    const want = Math.max(0, Math.min(count - n, Math.max(first, at + 1 + pad - n), at - pad));
    if (want !== first) nav.scrollTo({ left: want * SLOT, behavior: moved ? "smooth" : "instant" });
  }, [at, n, count]);

  // A mouse wheel steps one dot; a trackpad's sideways scroll snaps to one.
  const wheel = useRef(0);
  const onWheel = (event: WheelEvent) => {
    if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
    wheel.current += event.deltaY;
    if (Math.abs(wheel.current) < 24) return;
    drag.nav.current?.scrollBy({ left: Math.sign(wheel.current) * SLOT, behavior: "smooth" });
    wheel.current = 0;
  };
  // Held at a faded edge while dragging, it steps that way, so a space out of view can still be reached.
  const stepped = useRef(0);
  const onDragOverCapture = (event: DragEvent) => {
    const nav = drag.nav.current;
    if (!nav || Date.now() - stepped.current < 350) return;
    const box = nav.getBoundingClientRect();
    const by = event.clientX < box.left + SLOT / 2 ? -1 : event.clientX > box.right - SLOT / 2 ? 1 : 0;
    if (!by) return;
    stepped.current = Date.now();
    nav.scrollBy({ left: by * SLOT, behavior: "smooth" });
  };

  // What's held over a dot: a loose chat or a project joins that space; a chat in a project is refused, its tip says why.
  const [drop, setDrop] = useState<{ id: string; as: "join" | "refused" } | null>(null);
  const [tip, setTip] = useState<string | null>(null);
  const over = (each: Space) => (event: DragEvent<HTMLElement>) => {
    const types = event.dataTransfer.types;
    let as: "join" | "refused";
    let label: string;
    if (types.includes(PROJECT_DRAG) && heldProject.id) {
      if (heldProject.space === each.id) return;
      as = "join";
      label = `Move ${heldProject.name} to ${nameOf(each)}`;
    } else if (types.includes(ROW_DRAG)) {
      const row = onChat(held.id, null);
      if (!row || row.at === each.id) return;
      as = row.loose ? "join" : "refused";
      label = row.loose ? `Move to ${nameOf(each)}` : "It goes with its project";
    } else return;
    if (as !== "refused") event.preventDefault();
    heldLabel.set(label);
    if (drop?.id !== each.id || drop.as !== as) {
      if (as !== "refused") window.brigadier?.haptic("generic");
      setDrop({ id: each.id, as });
    }
  };
  const leave = () => {
    setDrop(null);
    heldLabel.set(null);
  };
  const dropped = (each: Space) => (event: DragEvent) => {
    leave();
    const project = event.dataTransfer.getData(PROJECT_DRAG);
    if (project) onProject(project, each.id);
    const session = event.dataTransfer.getData(ROW_DRAG);
    if (session) onChat(session, each.id);
  };

  return (
    <div
      className="sidebar-dots"
      data-float={float || undefined}
      hidden={!place}
      data-x={place?.x}
      data-y={place?.y}
      data-shows={n}
      data-moved={moved || undefined}
      onDragOverCapture={onDragOverCapture}
      {...drag.zone}
    >
      <div ref={drag.nav} onWheel={onWheel} className="sidebar-dots-track hide-scrollbar scroll-edge-fade-x">
        {drag.shown.map((each) => {
          const pressed = each.id === current;
          const needs = !pressed && attentionOf(each.rows, active);
          const runs = !pressed && each.rows.some((row) => row.id !== active && row.mark === "working");
          return (
            <ContextMenu key={each.id} disabled={each.id === draft} onOpenChange={(open) => open && setTip(null)}>
              <ContextMenuTrigger render={<div className="sidebar-dot-slot data-lifted:*:invisible" onDragStartCapture={() => setTip(null)} {...drag.own(each)} />}>
                <Tooltip open={!drop && tip === each.id} onOpenChange={(open) => setTip((was) => (open ? each.id : was === each.id ? null : was))}>
                  <TooltipTrigger
                    render={
                      <button
                        type="button"
                        aria-label={nameOf(each)}
                        aria-pressed={pressed}
                        data-needs={needs || undefined}
                        data-runs={runs || undefined}
                        data-drop={drop?.id === each.id && drop.as === "join" ? "join" : undefined}
                        className="sidebar-dot focus-visible:focus-ring"
                        onClick={() => onSpace(each.id)}
                        onDragOver={over(each)}
                        onDragLeave={leave}
                        onDrop={dropped(each)}
                      />
                    }
                  />
                  <TooltipContent side="top">{spaceTip(each, active)}</TooltipContent>
                </Tooltip>
              </ContextMenuTrigger>
              {each.space && (
                <ContextMenuContent side="top">
                  <SpaceMenuItems space={each.space} only={spaces.length === 1} />
                </ContextMenuContent>
              )}
            </ContextMenu>
          );
        })}
      </div>
    </div>
  );
}

/** The dot's tip: "Side work · 1 needs you · 2 working". */
function spaceTip(space: Space, active: string | null) {
  const others = space.rows.filter((row) => row.id !== active);
  const needs = others.filter((row) => row.mark === "needs" || row.mark === "amber").length;
  const fresh = others.filter((row) => row.mark === "unread").length;
  const working = others.filter((row) => row.mark === "working").length;
  return [nameOf(space), needs && `${needs} ${needs === 1 ? "needs" : "need"} you`, fresh && `${fresh} new`, working && `${working} working`].filter(Boolean).join(" · ");
}
