import { type DragEvent, useEffect, useRef, useState, type WheelEvent } from "react";

import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "../components/context-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip";
import { SidebarWorking } from "../icons";
import { SpacesIcon } from "../icons/sidebar";
import { heldProject, PROJECT_DRAG } from "./drop";
import { heldLabel } from "./held";
import { held, ROW_DRAG } from "./row";
import { nameOf, type Space, useSpaceDrag } from "./space";
import { SpaceMark } from "./space-mark";
import { SpaceMenuItems } from "./space-menu";
import { attentionOf } from "../../../shared/rows";
import { ALL_SPACES } from "../../../shared/spaces";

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

/** An icon and the gap after it, and the fade at an edge with more (theme.css's sidebar-spaces). */
const STEP = 24;
const FADE = 12;

/**
 * Each space as its own icon, the showing one lit, the rest dimmed; a blue dot where something needs you, a small
 * turning mark where an agent works. With more than fit the strip scrolls, fading at the edge with more, the showing
 * space and a neighbour kept in view. All spaces stays put before them, its four dots bare, a thin rule between. Each
 * takes a click, right-click menu, drag to reorder, a chat or project dropped on one.
 */
export function FootSpaces({ spaces, current, draft, active, onSpace, onChat, onProject }: FootProps) {
  const all = spaces.find((each) => each.id === ALL_SPACES);
  const drag = useSpaceDrag(spaces.filter((each) => each !== all));
  const count = drag.shown.length;
  const at = drag.shown.findIndex((each) => each.id === current);

  const moved = useRef(false);
  useEffect(() => {
    const strip = drag.nav.current;
    if (!strip) return;
    const keep = (behavior: ScrollBehavior) => {
      const slot = strip.children[at];
      if (!slot) return;
      const [box, one] = [strip.getBoundingClientRect(), slot.getBoundingClientRect()];
      const [before, after] = [one.left - STEP - FADE - box.left, one.right + STEP + FADE - box.right];
      if (before < 0) strip.scrollBy({ left: before, behavior });
      else if (after > 0) strip.scrollBy({ left: after, behavior });
    };
    keep(moved.current && !matchMedia("(prefers-reduced-motion: reduce)").matches ? "smooth" : "instant");
    moved.current = true;
    // The sidebar made narrower: still in view.
    let width = strip.clientWidth;
    const watch = new ResizeObserver(() => {
      if (strip.clientWidth !== width) keep("instant");
      width = strip.clientWidth;
    });
    watch.observe(strip);
    return () => watch.disconnect();
  }, [at, count]);

  const onWheel = (event: WheelEvent) => {
    if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) drag.nav.current?.scrollBy({ left: event.deltaY });
  };
  // Held at a faded edge while dragging, it steps that way, so a space out of view can still be reached.
  const stepped = useRef(0);
  const onDragOverCapture = (event: DragEvent) => {
    const strip = drag.nav.current;
    if (!strip || Date.now() - stepped.current < 350) return;
    const box = strip.getBoundingClientRect();
    const by = event.clientX < box.left + STEP / 2 ? -1 : event.clientX > box.right - STEP / 2 ? 1 : 0;
    if (!by) return;
    stepped.current = Date.now();
    strip.scrollBy({ left: by * STEP, behavior: "smooth" });
  };

  // What's held over a space: a loose chat or a project joins that space; a chat in a project is refused, its tip says why.
  const [drop, setDrop] = useState<{ id: string; as: "join" | "refused" } | null>(null);
  const [tip, setTip] = useState<string | null>(null);
  const over = (each: Space) => (event: DragEvent<HTMLElement>) => {
    // Nothing is kept in All spaces, so nothing moves there.
    if (each.id === ALL_SPACES) return;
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

  const tile = (each: Space) => {
    const pressed = each.id === current;
    const needs = !pressed && attentionOf(each.rows, active);
    const works = !pressed && !needs && each.rows.some((row) => row.id !== active && row.mark === "working");
    return (
      <ContextMenu key={each.id} disabled={each.id === draft} onOpenChange={(open) => open && setTip(null)}>
        <ContextMenuTrigger render={<div className="w-5.5 shrink-0 data-lifted:*:invisible" onDragStartCapture={() => setTip(null)} {...drag.own(each)} />}>
          <Tooltip open={!drop && tip === each.id} onOpenChange={(open) => setTip((was) => (open ? each.id : was === each.id ? null : was))}>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  aria-label={spaceTip(each, active)}
                  aria-pressed={pressed}
                  data-drop={drop?.id === each.id && drop.as === "join" ? "join" : undefined}
                  className="sidebar-space focus-visible:focus-ring"
                  onClick={() => onSpace(each.id)}
                  onDragOver={over(each)}
                  onDragLeave={leave}
                  onDrop={dropped(each)}
                />
              }
            >
              {each.space?.icon === "glyph:Spaces" ? <SpacesIcon data-all /> : each.space && <SpaceMark space={each.space} size="size-3.5" />}
              {needs && <span aria-hidden className="sidebar-space-needs" />}
              {works && (
                <span aria-hidden className="sidebar-space-works">
                  <span className="inline-flex motion-safe:animate-row-spin">
                    <SidebarWorking className="size-2" />
                  </span>
                </span>
              )}
            </TooltipTrigger>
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
  };

  return (
    <div className="mx-auto flex h-11.5 min-w-0 items-center px-1" onDragOverCapture={onDragOverCapture} {...drag.zone}>
      {all && (
        <>
          {tile(all)}
          <span aria-hidden className="mx-1.5 h-3.5 w-px shrink-0 bg-divider" />
        </>
      )}
      <div ref={drag.nav} onWheel={onWheel} className="sidebar-spaces hide-scrollbar scroll-edge-fade-x">
        {drag.shown.map(tile)}
      </div>
    </div>
  );
}

/** A space's tip and name read aloud: "Side work · 1 needs you · 2 working". */
function spaceTip(space: Space, active: string | null) {
  const others = space.rows.filter((row) => row.id !== active);
  const needs = others.filter((row) => row.mark === "needs" || row.mark === "amber").length;
  const fresh = others.filter((row) => row.mark === "unread").length;
  const working = others.filter((row) => row.mark === "working").length;
  return [nameOf(space), needs && `${needs} ${needs === 1 ? "needs" : "need"} you`, fresh && `${fresh} new`, working && `${working} working`].filter(Boolean).join(" · ");
}
