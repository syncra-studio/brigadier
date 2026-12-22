// An element's chip: in the minichat's field, and in a sent message wherever its thread shows.
import { useContext } from "react";

import { SessionOfThread } from "../accounts/limit";
import { cx } from "../components/cx";
import { Cursor, X } from "../icons";
import { canvasOf, featureOfFrame, setView, useFeaturesOf, useSession, type Chip } from "./board";
import { openBoard } from "./board-card";
import { flyOn } from "./engine";
import { worldRect } from "./motion";

/** Hover lights its element; in a sent message a click flies there, the area's tab brought to the front first. */
export function ChipView({ chip, onRemove, fly }: { chip: Chip; onRemove?: () => void; fly?: boolean }) {
  const board = useSession();
  const thread = useContext(SessionOfThread)?.id;
  const session = board || thread || "";
  const frame = useFeaturesOf(session, (all) => all.flatMap((each) => each.frames).find((one) => one.id === chip.frame)?.name ?? "");
  return (
    <span
      data-slot="el-chip"
      className={cx("inline-flex h-5 max-w-40 shrink-0 items-center gap-1 rounded-badge bg-fill px-1.5 align-middle text-xs text-foreground", fly && "cursor-pointer")}
      title={chip.selector ? `${frame} · ${chip.name}` : frame}
      onMouseEnter={() => setView(session, { hover: chip })}
      onMouseLeave={() => setView(session, { hover: null })}
      onClick={
        fly
          ? () => {
              const fid = featureOfFrame(session, chip.frame);
              openBoard(session, fid);
              setView(session, (view) => ({
                hover: null,
                ...(fid !== undefined ? { full: { ...view.full, [fid]: null } } : {}),
              }));
              const rect = worldRect(session, chip, fid) ?? worldRect(session, { frame: chip.frame, selector: "" }, fid);
              if (rect) flyOn(canvasOf(session, fid), rect);
            }
          : undefined
      }
    >
      <Cursor className="size-3 shrink-0 text-ring" />
      <span className="truncate">{chip.selector ? chip.name : frame || chip.name}</span>
      {onRemove && (
        <button aria-label="Remove" className="text-faint-foreground hover:text-foreground" onClick={() => (setView(session, { hover: null }), onRemove())}>
          <X className="size-2.5" />
        </button>
      )}
    </span>
  );
}
