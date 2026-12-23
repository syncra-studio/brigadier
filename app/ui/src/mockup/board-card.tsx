// The board outside its tab: the tab's working mark, and its card in the thread.
import { useContext, useEffect, useState } from "react";

import { featureId, PAST_CARD, statusWords, tabWords, titled } from "../../../shared/board";
import { boardStatus, type Board } from "../../../shared/mockup";
import type { Item } from "../../../shared/thread";
import { SessionOfThread } from "../accounts/limit";
import { cx } from "../components/cx";
import { SidebarClock, SidebarError } from "../icons";
import { Grid } from "../icons/tab";
import { openTab } from "../shell/tab-store";
import { ROW_SLOT, SidebarMark } from "../sidebar/row";
import { seeBoard } from "./acts";
import { useBoardOf, useFeaturesOf } from "./board";
import { BoardCard } from "./card";

/** Opens an app area's Mockups tab, or the front area's when `feature` is omitted. */
export const openBoard = (session: string, feature?: number) => void openTab(session, "mockups", feature !== undefined ? String(feature) : undefined);

/** On a Mockups tab, in short words what that app area is doing, then the session tabs' own marks for it: a spinner while it draws or builds,
 *  a usage limit's grey clock while it waits on one, and once that ended, till the tab is looked at, a failure's red mark or the blue dot. */
export function BoardTabMark({ session, feature, selected }: { session: string; feature?: number; selected: boolean }) {
  const fid = useBoardOf(session, (board) => (board ? featureId(board) : (feature ?? 0)), feature);
  const unseen = useBoardOf(session, (board) => !!board?.unseen, feature);
  const unread = unseen && !selected;
  const phase = useBoardOf(session, (board) => (board ? boardStatus(board).phase : undefined), feature);
  const words = useBoardOf(session, (board) => (board ? statusWords(boardStatus(board)) : ""), feature);
  const failed = useBoardOf(session, (board) => {
    const status = board && boardStatus(board);
    return status?.phase === "stopped" && status.failed;
  }, feature);
  const short = useBoardOf(session, (board) => (board ? tabWords(boardStatus(board), unread) : ""), feature);
  useEffect(() => {
    if (selected && unseen) seeBoard(session, fid);
  }, [selected, unseen, session, fid]);
  const mark =
    phase === "drawing" || phase === "building" ? (
      <SidebarMark mark="working" label={words} />
    ) : phase === "waiting" ? (
      <span role="img" aria-label={words} className={ROW_SLOT}>
        <SidebarClock className="size-icon-md text-muted-foreground" />
      </span>
    ) : unread && failed ? (
      <span role="img" aria-label={words} className={ROW_SLOT}>
        <SidebarError className="size-icon-md rotate-180 text-destructive" />
      </span>
    ) : (
      unread && <SidebarMark mark="unread" label={words} />
    );
  return (
    <>
      {short && (
        <span data-slot="mockup-doing" data-long={short.length > 8 || undefined} className="shrink-0 whitespace-nowrap text-xs text-muted-foreground">
          {short}
        </span>
      )}
      {mark}
    </>
  );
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
  // Changed again further down: its card is there now, and this says where it was.
  if (item.card === "past")
    return (
      <button className="flex min-w-0 cursor-pointer items-center gap-2 rounded-control text-start text-sm text-muted-foreground hover:text-foreground focus-visible:focus-ring" onClick={() => openBoard(session, fid)}>
        <Grid className="size-icon-sm shrink-0" />
        <span className="truncate">{titled(board, PAST_CARD)}</span>
      </button>
    );
  return <BoardCard session={session} board={board} multiArea={multiArea} offline={thread?.offline} onOpen={(feature) => openBoard(session, feature)} />;
}
