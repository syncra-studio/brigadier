// The board outside its tab: the tab's working mark, and its card in the thread.
import { useContext, useEffect, useState } from "react";

import { boardOrEmpty, featureId, PAST_CARD, statusWords, STOPPED_STAGE, tabWords, titled } from "../../../shared/board";
import { askedOf, type BoardDesign, boardStatus, drawingOf, lastRound, roundOfDesign, versionOf } from "../../../shared/mockup";
import type { Item } from "../../../shared/thread";
import { SessionOfThread } from "../accounts/limit";
import { cx } from "../components/cx";
import { SidebarClock, SidebarError } from "../icons";
import { Grid } from "../icons/tab";
import { openTab } from "../shell/tab-store";
import { ROW_SLOT, SidebarMark } from "../sidebar/row";
import { seeBoard } from "./acts";
import { useBoardOf, useFeaturesOf, useWholeBoard } from "./board";
import { look, setKey, show } from "./bridge";
import { DesignCard, DesignRow, Stage, useDrawer } from "./card";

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

/** A feature's designs in its thread, by the session the thread is; none once that feature's board is gone. */
export function BoardRow({ item }: { item: Extract<Item, { kind: "board" }> }) {
  const thread = useContext(SessionOfThread);
  const session = thread?.id ?? "";
  const fid = item.feature ?? 0;
  const board = useFeaturesOf(session, (all) => all.find((each) => featureId(each) === fid));
  const whole = useWholeBoard(session);
  const { step } = useDrawer({ worker: item.card === "stage" ? item.worker : null });
  if (item.card === "stage" || item.card === "set") {
    const drawn = item.card === "set";
    if (!drawn && item.over) return item.stopped ? <p className="text-sm text-muted-foreground">{STOPPED_STAGE}</p> : null;
    const kept = drawn ? (boardOrEmpty(whole, fid) ?? undefined) : board;
    const agent = drawn ? undefined : board?.agents.find((each) => each.id === item.worker);
    const doing = drawn ? undefined : { names: item.names, worker: item.worker, board, held: agent?.state === "waiting" ? agent.line : undefined };
    // At its own round: the one open there may have another design of that name.
    const open = (design: BoardDesign, play: boolean) => {
      const round = roundOfDesign(kept, design);
      look(session, fid, { round: round === lastRound(kept) ? undefined : round, play: play ? { round, frame: design.frame, name: design.name } : undefined });
      show(setKey(session, fid, versionOf(kept, round)), design.name);
      openBoard(session, fid);
    };
    const both = { session, title: item.title, screen: item.screen, offline: thread?.offline, onSide: (design: BoardDesign) => open(design, false), onPlay: (design: BoardDesign) => open(design, true) };
    // What the chat shows: after a change only the designs it was about, as Rust's card has them; the Mockups tab has the
    // whole set. Two or more are a row of small cards, the same from the first moment till they're built; one is a large card.
    const designs = drawn ? item.designs : askedOf(board, drawingOf(board, item.names, step));
    if (designs.length > 1) return !drawn || kept ? <DesignRow {...both} feature={fid} board={kept} designs={designs} doing={doing} /> : null;
    const only = designs[0];
    if (kept && only?.frame) return <DesignCard {...both} row={item.id} board={kept} design={only} doing={doing} />;
    return doing ? <Stage screen={item.screen} {...doing} /> : null;
  }
  if (!board) return null;
  // From before design cards: its board is in its tab, and this says where.
  return (
    <button className="flex min-w-0 cursor-pointer items-center gap-2 rounded-control text-start text-sm text-muted-foreground hover:text-foreground focus-visible:focus-ring" onClick={() => openBoard(session, fid)}>
      <Grid className="size-icon-sm shrink-0" />
      <span className="truncate">{item.card === "past" ? titled(board, PAST_CARD) : titled(board, statusWords(boardStatus(board)))}</span>
    </button>
  );
}
