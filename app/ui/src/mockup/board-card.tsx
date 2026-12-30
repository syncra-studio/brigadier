// The board outside its tab: the tab's working mark, and its cards in the thread.
import { useContext, useState } from "react";

import { featureId, statusWords } from "../../../shared/board";
import { boardStatus } from "../../../shared/mockup";
import type { Item } from "../../../shared/thread";
import { SessionOfThread } from "../accounts/limit";
import { cx } from "../components/cx";
import { ThreadLine } from "../components/thread/line";
import { SidebarClock, SidebarError } from "../icons";
import { openTab } from "../shell/tab-store";
import { ROW_SLOT, SidebarMark } from "../sidebar/row";
import { useBoardOf, useFeaturesOf } from "./board";
import { RoundCards } from "./round-cards";

/** Opens an app area's Mockups tab, or the front area's when `feature` is omitted. */
export const openBoard = (session: string, feature?: number) => void openTab(session, "mockups", feature !== undefined ? String(feature) : undefined);

/** On a Mockups tab, the session tabs' own marks for what that app area is doing: a spinner while it draws or builds,
 *  a usage limit's grey clock while it waits on one, and once that ended, till the tab is looked at, a failure's red mark or the blue dot. */
export function BoardTabMark({ session, feature, selected }: { session: string; feature?: number; selected: boolean }) {
  const unseen = useBoardOf(session, (board) => !!board?.unseen, feature);
  const unread = unseen && !selected;
  const phase = useBoardOf(session, (board) => (board ? boardStatus(board).phase : undefined), feature);
  const words = useBoardOf(session, (board) => (board ? statusWords(boardStatus(board)) : ""), feature);
  const failed = useBoardOf(session, (board) => {
    const status = board && boardStatus(board);
    return status?.phase === "stopped" && status.failed;
  }, feature);
  return phase === "drawing" || phase === "building" ? (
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
}

/** What one of the board's agents said as it finished: a quiet line, one row until it's opened. With no agent, the user's own press. */
export function BoardLineRow({ item }: { item: Extract<Item, { kind: "board_line" }> }) {
  const [open, setOpen] = useState(false);
  if (!item.name) return <ThreadLine>{item.text}</ThreadLine>;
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

/** A round's designs in the thread, by the session the thread is; none once that feature's board is gone. */
export function BoardRow({ item }: { item: Extract<Item, { kind: "board" }> }) {
  const session = useContext(SessionOfThread)?.id ?? "";
  const board = useFeaturesOf(session, (all) => all.find((each) => featureId(each) === (item.feature ?? 0)));
  return board && item.card === "round" ? <RoundCards session={session} board={board} round={item.round} /> : null;
}
