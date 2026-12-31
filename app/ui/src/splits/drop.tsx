import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { cx } from "../components/cx";
import { view } from "../daemon";
import { useDragEnd } from "../sidebar/drop";
import { heldLabel } from "../sidebar/held";
import { held, ROW_DRAG } from "../sidebar/row";
import { splitsNow, useSpaces } from "../sidebar/spaces";
import { chatOf, chatsOf, keepIn, type Split } from "../../../shared/splits";
import { aim, canSplit, isFull, join, making, rectOf, SLOT, type Spot, spotAt, tabHeld } from "./layout";

type Area = { id: string; title: string; space: string; left: number; top: number; width: number; height: number };
const FULL = "A split holds four sessions";

/** The main area as `id` is taken up, before the panes make room. */
function areaFor(split: Split | undefined, id: string, title: string, space: string): Area | null {
  const box = [...document.querySelectorAll(split ? "[data-slot=split-panes]" : "[data-slot=page-surface]")].map((each) => each.getBoundingClientRect()).find((each) => each.width > 0);
  return box ? { id, title, space, left: box.left, top: box.top, width: box.width, height: box.height } : null;
}

/**
 * Where a chat dragged from the sidebar, or a tab out of its strip, lands: over the main area, on top of a web page's hole
 * too, so it's outside the app. The panes there make room, and the page it will be shows in it, still empty.
 */
export function SplitDrop({ id, split }: { id: string; split: Split | undefined }) {
  const [area, setArea] = useState<Area | null>(null);
  const to = aim.use();
  const tab = tabHeld.use();
  const { ofRow } = useSpaces();
  const latest = useRef({ id, split, ofRow });
  latest.current = { id, split, ofRow };
  useEffect(() => {
    const start = (event: DragEvent) => {
      if (!event.dataTransfer?.types.includes(ROW_DRAG)) return;
      const { id, split, ofRow } = latest.current;
      const [row, beside] = [held.id, id].map((each) => view.rows?.find((row) => row.id === each));
      if (!canSplit(row) || !canSplit(beside) || ofRow(row) !== ofRow(beside) || (row.id === id && !split)) return;
      const area = areaFor(split, row.id, row.title || "Untitled", ofRow(row));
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
    if (canSplit(chat) && (split ? chatsOf(split) : [id]).includes(chat.id)) setArea(areaFor(split, tab.id, tab.title, ofRow(chat)));
    return end;
  }, [tab?.id]);

  // Without the one dragged, if it's here already: it moves.
  const cols = split ? keepIn(split.cols, (each) => each !== area?.id) : [[id]];
  const full = isFull(split) && cols.flat().length === split!.cols.flat().length;
  const show = (area: Area, spot: Spot | null) => {
    const now = aim.get()?.spot;
    if (now?.col === spot?.col && now?.row === spot?.row) return;
    aim.set(spot && { id: area.id, space: area.space, spot });
    if (spot) window.brigadier?.haptic("generic");
  };
  const spotIn = ({ left, top, width, height }: Area, x: number, y: number) => spotAt(cols, cols.length === split?.cols.length ? split.share : 500, (x - left) / width, (y - top) / height);
  const over = Boolean(tab?.out && area && tab.x >= area.left && tab.x <= area.left + area.width && tab.y >= area.top && tab.y <= area.top + area.height);
  useLayoutEffect(() => {
    if (tab && area) show(area, over && !full ? spotIn(area, tab.x, tab.y) : null);
  }, [tab, area]);
  if (!area) return null;
  const alone: Split = { id: "", name: null, space: area.space, cols: [[id]], share: 500, tops: [null, null] };
  const at = to && rectOf(making(split ?? alone, area.id, to.spot), SLOT);
  return createPortal(
    <div
      className={cx("split-drop fixed z-60!", tab && "pointer-events-none")}
      data-left={area.left}
      data-top={area.top}
      data-width={area.width}
      data-height={area.height}
      onDragOver={(event) => {
        if (full) return heldLabel.set(FULL);
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        show(area, spotIn(area, event.clientX, event.clientY));
      }}
      onDragLeave={() => (heldLabel.set(null), show(area, null))}
      onDrop={(event) => {
        event.preventDefault();
        const spot = aim.get()?.spot;
        end();
        if (!spot) return;
        const beside = area.id === id ? cols.flat()[0]! : id;
        join(splitsNow(), area.space, area.id, beside, spot);
      }}
    >
      {at && (
        <div data-x={at.x} data-y={at.y} data-w={at.w} data-h={at.h} data-strip={split ? "" : undefined} className="split-place split-slot pointer-events-none flex">
          <span className="min-w-0 flex-1 truncate rounded-content-card px-4 py-3 text-label font-medium text-foreground">{area.title}</span>
        </div>
      )}
      {tab && over && full && (
        <span data-x={`${tab.x}px`} data-y={`${tab.y}px`} className="sidebar-held pointer-events-none fixed z-popup flex max-w-48 items-center rounded-control bg-popover px-2 py-1 text-xs shadow-overlay">
          <span className="truncate">{FULL}</span>
        </span>
      )}
    </div>,
    document.body,
  );
}
