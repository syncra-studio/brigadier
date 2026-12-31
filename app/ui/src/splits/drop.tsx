import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { cx } from "../components/cx";
import { view } from "../daemon";
import { useDragEnd } from "../sidebar/drop";
import { heldLabel } from "../sidebar/held";
import { held, ROW_DRAG } from "../sidebar/row";
import { splitsNow, useSpaces } from "../sidebar/spaces";
import { keepIn, type Split } from "../../../shared/splits";
import { aim, canSplit, isFull, join, making, rectOf, SLOT, type Spot, spotAt } from "./layout";

type Area = { id: string; title: string; space: string; left: number; top: number; width: number; height: number };

/**
 * Where a chat dragged from the sidebar lands: over the main area, on top of a web page's hole too, so it's outside the
 * app. The chats there make room, and the page it will be shows in it, still empty.
 */
export function SplitDrop({ id, split }: { id: string; split: Split | undefined }) {
  const [area, setArea] = useState<Area | null>(null);
  const to = aim.use();
  const { ofRow } = useSpaces();
  const latest = useRef({ id, split, ofRow });
  latest.current = { id, split, ofRow };
  useEffect(() => {
    const start = (event: DragEvent) => {
      if (!event.dataTransfer?.types.includes(ROW_DRAG)) return;
      const { id, split, ofRow } = latest.current;
      const [row, beside] = [held.id, id].map((each) => view.rows?.find((row) => row.id === each));
      if (!canSplit(row) || !canSplit(beside) || ofRow(row) !== ofRow(beside) || (row.id === id && !split)) return;
      const box = [...document.querySelectorAll(split ? "[data-slot=split-panes]" : "[data-slot=page-surface]")].map((each) => each.getBoundingClientRect()).find((each) => each.width > 0);
      if (!box) return;
      const { left, top, width, height } = box;
      // Once the drag has begun: a page changed under it as it starts ends it.
      setTimeout(() => setArea({ id: row.id, title: row.title || "Untitled", space: ofRow(row), left, top, width, height }));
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
  useDragEnd(area !== null, end);
  if (!area) return null;

  // Without the one dragged, if it's here already: it moves.
  const cols = split ? keepIn(split.cols, (each) => each !== area.id) : [[id]];
  const full = isFull(split) && cols.flat().length === split!.cols.flat().length;
  const show = (spot: Spot | null) => {
    const now = aim.get()?.spot;
    if (now?.col === spot?.col && now?.row === spot?.row) return;
    aim.set(spot && { id: area.id, spot });
    if (spot) window.brigadier?.haptic("generic");
  };
  const alone: Split = { id: "", name: null, space: area.space, cols: [[id]], share: 500, tops: [null, null] };
  const at = to && rectOf(making(split ?? alone, area.id, to.spot), SLOT);
  return createPortal(
    <div
      className="split-drop fixed z-60!"
      data-left={area.left}
      data-top={area.top}
      data-width={area.width}
      data-height={area.height}
      onDragOver={(event) => {
        if (full) return heldLabel.set("A split holds four sessions");
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        show(spotAt(cols, cols.length === split?.cols.length ? split.share : 500, (event.clientX - area.left) / area.width, (event.clientY - area.top) / area.height));
      }}
      onDragLeave={() => (heldLabel.set(null), show(null))}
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
        <div data-x={at.x} data-y={at.y} data-w={at.w} data-h={at.h} className={cx("split-place split-slot pointer-events-none flex", split && "pt-tab-bar")}>
          <span className="min-w-0 flex-1 truncate rounded-content-card px-4 py-3 text-label font-medium text-foreground">{area.title}</span>
        </div>
      )}
    </div>,
    document.body,
  );
}
