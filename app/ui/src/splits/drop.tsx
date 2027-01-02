import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { cx } from "../components/cx";
import { view } from "../daemon";
import { useDragEnd } from "../sidebar/drop";
import { heldLabel } from "../sidebar/held";
import { held, PIN_DRAG, ROW_DRAG } from "../sidebar/row";
import { splitsNow, useSpaces } from "../sidebar/spaces";
import { chatOf, chatsOf, isGroup, panesOf, type Split, SPLIT_FULL } from "../../../shared/splits";
import { aim, type Area, around, blockRect, canSplit, filled, hasRoom, land, making, rectOf, type Spot, spotAt, tabHeld, within } from "./layout";

/** `room`: the split's, for a part, whose block may grow past where it was. */
type Over = Area & { id: string; whole: boolean; title: string; space: string; beside: string; room?: DOMRect | undefined };

/** The room what's taken up can land in, before the panes there make way: for a session the main area, a split's or what one
 *  would have, from the window's top; for a part its own session's, under its bar. */
function areaFor(split: Split | undefined, open: string, moving: { id: string; whole: boolean; title: string }, space: string): Over | null {
  const seen = (slot: string) => [...document.querySelectorAll(slot)].map((each) => each.getBoundingClientRect()).filter((each) => each.width > 0);
  const { id, whole, title } = moving;
  const chat = chatOf(id);
  const beside = panesOf(split?.layout ?? open).find((each) => (whole ? chatOf(each) !== chat : chatOf(each) === chat && each !== id));
  const cards = seen("[data-slot=page-surface]");
  const parts = `[data-slot=split-block][data-chat="${CSS.escape(chat)}"] [data-slot=split-parts]`;
  const box = split ? seen(whole ? "[data-slot=split-panes]" : parts)[0] : cards[0];
  if (!beside || !box || !cards.length) return null;
  const at = { id, whole, title, space, beside, left: box.left, width: box.width };
  return whole ? { ...at, top: 0, height: box.bottom, strip: Math.min(...cards.map((each) => each.top)) } : { ...at, top: box.top, height: box.height, strip: 0, room: split && seen("[data-slot=split-panes]")[0] };
}

/**
 * Where a chat dragged from the sidebar, a tab out of its strip, or a part or session by its grip lands: over the main area, on top of a web page's hole
 * too, so it's outside the app. The panes there make room, and the page it will be shows in it, still empty.
 */
export function SplitDrop({ id, split }: { id: string; split: Split | undefined }) {
  const [area, setArea] = useState<Over | null>(null);
  const to = aim.use();
  const tab = tabHeld.use();
  const fills = filled.use();
  const { ofRow } = useSpaces();
  const latest = useRef({ id, split, ofRow });
  latest.current = { id, split, ofRow };
  useEffect(() => {
    const start = (event: DragEvent) => {
      if (!event.dataTransfer?.types.some((type) => type === ROW_DRAG || type === PIN_DRAG)) return;
      const { id, split, ofRow } = latest.current;
      const [row, beside] = [held.id, id].map((each) => view.rows?.find((row) => row.id === each));
      if (!canSplit(row) || !canSplit(beside) || ofRow(row) !== ofRow(beside) || (row.id === id && !(split && isGroup(split)))) return;
      const area = areaFor(split, id, { id: row.id, whole: true, title: row.title || "Untitled" }, ofRow(row));
      // Once the drag has begun: a page changed under it as it starts ends it.
      if (area) setTimeout(() => setArea(area));
    };
    addEventListener("dragstart", start);
    return () => {
      removeEventListener("dragstart", start);
      aim.set(null);
    };
  }, []);
  const end = () => {
    aim.set(null);
    setArea(null);
  };
  useDragEnd(area !== null && !tab, end);
  // A tab comes with the pointer (shell/tab-drag.tsx), not in a drag of the browser's.
  useLayoutEffect(() => {
    if (!tab) return;
    const chat = view.rows?.find((row) => row.id === chatOf(tab.id));
    if (canSplit(chat) && (split ? chatsOf(split) : [id]).includes(chat.id)) setArea(areaFor(split, id, tab, ofRow(chat)));
    return end;
  }, [tab?.id]);

  const layout = split?.layout ?? id;
  const full = area !== null && !hasRoom(splitsNow(), area.id, area.beside);
  const show = (area: Over, spot: Spot | null) => {
    const now = aim.get()?.spot;
    if (now?.beside === spot?.beside && now?.side === spot?.side) return;
    aim.set(spot && { id: area.id, whole: area.whole, space: area.space, beside: area.beside, spot });
    if (spot) window.brigadier?.haptic("generic");
  };
  const over = Boolean(tab?.out && area && tab.x >= area.left && tab.x <= area.left + area.width && tab.y >= area.top && tab.y <= area.top + area.height);
  useLayoutEffect(() => {
    if (tab && area) show(area, over && !full ? spotAt(around(layout, area), area, tab.x, tab.y) : null);
  }, [tab, area]);
  if (!area) return null;
  const next = to && making(layout, area, to.spot);
  const block = next && blockRect(next, chatOf(area.id));
  const at = block && (area.whole ? block : within(rectOf(next, area.id), block));
  const place = at && (
    <div data-x={at.x} data-y={at.y} data-w={at.w} data-h={at.h} data-whole={area.whole || undefined} className="split-place split-slot pointer-events-none flex">
      <span className="min-w-0 flex-1 truncate rounded-content-card px-4 py-3 text-label font-medium text-foreground">{area.title}</span>
    </div>
  );
  // Its block fills the main area all along if it did.
  const its = block && fills?.split === split?.id && !fills?.part ? { x: 0, y: 0, w: 1, h: 1 } : block;
  const box = area.room ?? area;
  return createPortal(
    <div
      className={cx("split-drop fixed z-60!", !area.whole && !area.room && "split-parts", tab && "pointer-events-none")}
      data-left={box.left}
      data-top={box.top}
      data-width={box.width}
      data-height={box.height}
      onDragOver={(event) => {
        if (full) return heldLabel.set(SPLIT_FULL);
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        show(area, spotAt(around(layout, area), area, event.clientX, event.clientY));
      }}
      onDragLeave={() => (heldLabel.set(null), show(area, null))}
      onDrop={(event) => {
        event.preventDefault();
        land();
        end();
      }}
    >
      {area.room && its ? (
        // As its block stands in panes.tsx: the parts under their bar.
        <div data-x={its.x} data-y={its.y} data-w={its.w} data-h={its.h} className="split-place flex flex-col">
          <div className="-mb-1 h-tab-bar shrink-0" />
          <div className="split-parts relative min-h-0 flex-1">{place}</div>
        </div>
      ) : (
        place
      )}
      {tab && over && full && (
        <span data-x={`${tab.x}px`} data-y={`${tab.y}px`} className="sidebar-held pointer-events-none fixed z-popup flex max-w-64 items-center rounded-control bg-popover px-2 py-1 text-xs shadow-overlay">
          <span className="truncate">{SPLIT_FULL}</span>
        </span>
      )}
    </div>,
    document.body,
  );
}
