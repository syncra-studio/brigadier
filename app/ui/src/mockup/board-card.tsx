// The board outside its tab: the tab's working mark, and its card in the thread.
import { useContext, useEffect, useState } from "react";

import { featureId, statusWords } from "../../../shared/board";
import { boardStatus, type Board } from "../../../shared/mockup";
import type { Item } from "../../../shared/thread";
import { SessionOfThread } from "../accounts/limit";
import { cx } from "../components/cx";
import { SidebarClock } from "../icons";
import { openTab } from "../shell/tab-store";
import { ROW_SLOT, SidebarMark } from "../sidebar/row";
import { setView, useBoardOf, useFeaturesOf, useViewOf } from "./board";
import { BoardCard } from "./card";

/** Opens an app area's Mockups tab, or the front area's when `feature` is omitted. */
export const openBoard = (session: string, feature?: number) => void openTab(session, "mockups", feature !== undefined ? String(feature) : undefined);

/** On a Mockups tab, the session tabs' own marks for that app area: a spinner while it draws or builds,
 *  a usage limit's grey clock while it waits on one, the blue dot once it waits on the user and the tab hasn't been looked at since, else nothing. */
export function BoardTabMark({ session, feature, selected }: { session: string; feature?: number; selected: boolean }) {
  const fid = useBoardOf(session, (board) => (board ? featureId(board) : (feature ?? 0)), feature);
  const unseen = useViewOf(session, (view) => !!view.unseen[fid]);
  const unread = unseen && !selected;
  const phase = useBoardOf(session, (board) => (board ? boardStatus(board).phase : undefined), feature);
  const words = useBoardOf(session, (board) => (board ? statusWords(boardStatus(board)) : ""), feature);
  useEffect(() => {
    if (selected && unseen) setView(session, (view) => ({ unseen: { ...view.unseen, [fid]: false } }));
  }, [selected, unseen, session, fid]);
  if (phase === "drawing" || phase === "building") return <SidebarMark mark="working" label={words} />;
  if (phase === "waiting")
    return (
      <span role="img" aria-label={words} className={ROW_SLOT}>
        <SidebarClock className="size-icon-md text-muted-foreground" />
      </span>
    );
  return unread ? <SidebarMark mark="unread" label={words} /> : null;
}

/** What one of the board's agents said as it finished: a quiet line, one row until it's opened. */
export function BoardLineRow({ item }: { item: Extract<Item, { kind: "board_line" }> }) {
  const [open, setOpen] = useState(false);
  return (
    <button aria-expanded={open} className="flex w-full min-w-0 cursor-pointer items-start gap-2 rounded-control text-start text-sm focus-visible:focus-ring" onClick={() => setOpen(!open)}>
      <span className="flex h-5 shrink-0 items-center">
        <span data-group-color={item.color} className="board-dot size-1.5 rounded-full" />
      </span>
      <span className="shrink-0 text-row-foreground">{item.name}</span>
      <span className={cx("min-w-0 flex-1 text-muted-foreground", open ? "break-words whitespace-pre-wrap" : "truncate")}>{item.text}</span>
    </button>
  );
}

/** Whether several areas sit together in the same turn, so each shows its area heading above its pictures. */
function isMultiArea(board: Board, all: Board[]): boolean {
  if (all.length < 2) return false;
  const id = featureId(board);
  return all.some((other) => {
    if (featureId(other) === id) return false;
    if (board.n !== undefined && other.n !== undefined) return Math.abs(board.n - other.n) <= 3;
    return Math.abs(board.startedAt - other.startedAt) < 120_000;
  });
}

/** A feature's card in its thread, by the session the thread is; none once that feature's board is gone. */
export function BoardRow({ item }: { item: Extract<Item, { kind: "board" }> }) {
  const thread = useContext(SessionOfThread);
  const session = thread?.id ?? "";
  const fid = item.feature ?? 0;
  const board = useFeaturesOf(session, (all) => all.find((each) => featureId(each) === fid));
  const multiArea = useFeaturesOf(session, (all) => {
    const found = all.find((each) => featureId(each) === fid);
    return found ? isMultiArea(found, all) : false;
  });
  if (!board) return null;
  return <BoardCard session={session} board={board} multiArea={multiArea} offline={thread?.offline} onOpen={(feature) => openBoard(session, feature)} />;
}
