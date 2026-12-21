// The board outside its tab: the tab's working mark, the thread's live and review cards, and its row over the composer.
import { useContext, useEffect, useState, type ReactNode } from "react";

import { agentOf, agentState, BOARD_NAME, BOARD_ROW, boardBuilt as built, boardLines, boardWorking as working, cardTitle, directions, featureId, FRAME_STATE, pinState, REVIEW_TITLE, reviewLine, roleOf, statusWords, titled } from "../../../shared/board";
import { boardStatus, readyCount, statusWaits, statusWorks, type Board, type BoardPin } from "../../../shared/mockup";
import type { Item } from "../../../shared/thread";
import type { Worker } from "../../../shared/workers";
import { SessionOfThread } from "../accounts/limit";
import { AgentCursor } from "../browser/tab-icon";
import { Button } from "../components/button";
import { cx } from "../components/cx";
import { Check, SidebarClock } from "../icons";
import { openTab } from "../shell/tab-store";
import { ROW_SLOT, SidebarMark } from "../sidebar/row";
import { WorkersPanel } from "../workers/chip";
import { act } from "./acts";
import { boardOf, canvasOf, setView, showFeatureOf, useBoardOf, useFeaturesOf, useViewOf } from "./board";
import { flyOn } from "./engine";
import { pinPoint } from "./motion";

/** The board's tab, brought to the front. */
export const openBoard = (session: string) => void openTab(session, "mockups");

/** On the Mockups tab, the session tabs' own marks: a spinner while it draws or builds, an agent's cursor while the build
 *  is reviewed, a usage limit's grey clock while it waits on one, the blue dot once it waits on the user and the tab hasn't been looked at since, else nothing. */
export function BoardTabMark({ session, selected }: { session: string; selected: boolean }) {
  const unseen = useViewOf(session, (view) => view.unseen);
  const unread = unseen && !selected;
  // Of several features: one that came to wait on the user, else one at work, else one held at a limit.
  const most = (all: Board[]) => {
    const states = all.map(boardStatus);
    return (unread && states.find(statusWaits)) || (states.find(statusWorks) ?? states.find((each) => each.phase === "waiting") ?? states.at(-1));
  };
  const phase = useFeaturesOf(session, (all) => most(all)?.phase);
  const words = useFeaturesOf(session, (all) => (all.length ? statusWords(most(all)!) : ""));
  useEffect(() => {
    if (selected && unseen) setView(session, { unseen: false });
  }, [selected, unseen, session]);
  if (phase === "reviewing") return <AgentCursor />;
  if (phase === "drawing" || phase === "building") return <SidebarMark mark="working" label={words} />;
  if (phase === "waiting")
    return (
      <span role="img" aria-label={words} className={ROW_SLOT}>
        <SidebarClock className="size-icon-md text-muted-foreground" />
      </span>
    );
  return unread ? <SidebarMark mark="unread" label={words} /> : null;
}

/** A small picture of the board: each frame's last picture as it arrives, the quiet making look while it has none. */
function Thumb({ board }: { board: Board }) {
  const shown = board.picked ? board.frames.filter((f) => f.id === board.picked || f.kind === "built") : board.frames;
  return (
    <span className="flex h-14 w-32 shrink-0 items-center gap-1 rounded-control bg-mockup-stage p-1.5">
      {shown.map((f) => (
        <span key={f.id} data-group-color={agentOf(board, f.id)?.color} data-drawing={f.state === "drawing" || undefined} className="board-thumb-frame relative h-full min-w-0 flex-1 overflow-hidden bg-background">
          {f.shot ? <img src={f.shot} alt="" className="size-full object-cover object-top" /> : <span className="absolute inset-0 image-making" />}
        </span>
      ))}
    </span>
  );
}

/** A direction or the build as its dot, its name and a word for its state; `retry`: it failed or stopped and can go on, `again` its button's word. */
function Who({ color, name, word, failed, retry, again = "Retry" }: { color?: string; name: string; word: string; failed?: boolean; retry?: () => void; again?: string }) {
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <span data-group-color={color} className="board-dot size-1.5 shrink-0 rounded-full" />
      <span className="truncate text-foreground">{name}</span>
      <span className={cx("shrink-0", failed ? "text-destructive" : "text-faint-foreground")}>{word}</span>
      {retry && (
        <Button size="xs" variant="secondary" onClick={(e) => (e.stopPropagation(), retry())}>
          {again}
        </Button>
      )}
    </span>
  );
}

/** Opens a finding's comparison on the board and puts its pin high in the middle: the page on its left, the comparison on its right. */
export function showFinding(session: string, pin: BoardPin) {
  openBoard(session);
  setView(session, { play: null, compare: pin.n });
  showFeatureOf(session, pin.frame);
  const board = boardOf(session);
  const at = board && pinPoint(board, pin);
  if (at) flyOn(canvasOf(session), { x: at.x - 480, y: at.y - 160, w: 960, h: 560 }, 1);
}

/** A finding of the review: a click opens it on the board; open, Fix or Keep as built; then how it ended. */
function Finding({ session, pin }: { session: string; pin: BoardPin }) {
  const open = useViewOf(session, (view) => view.compare === pin.n);
  return (
    <span className={cx("flex basis-full min-w-0 items-center gap-2 rounded-control", open && "bg-fill-subtle")}>
      <button className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-start focus-visible:focus-ring" onClick={(e) => (e.stopPropagation(), showFinding(session, pin))}>
        <span className={cx("flex size-4 shrink-0 items-center justify-center rounded-full text-xs font-semibold tabular-nums", pin.state === "kept" ? "pin-kept" : cx("text-white", pin.state === "done" ? "pin-done" : "review-pin"))}>
          {pin.state === "done" ? <Check className="size-3" /> : pin.n}
        </span>
        <span className={cx("min-w-0 flex-1 truncate", pin.state === "kept" ? "text-faint-foreground" : "text-foreground")}>{pin.text}</span>
      </button>
      {pin.state === "open" && (
        <>
          <Button size="xs" variant="secondary" onClick={(e) => (e.stopPropagation(), act(session, { verb: "fix", n: pin.n }))}>
            Fix
          </Button>
          <Button size="xs" variant="ghost" onClick={(e) => (e.stopPropagation(), act(session, { verb: "keep", n: pin.n }))}>
            Keep as built
          </Button>
        </>
      )}
      <span className={cx("shrink-0", pin.state === "working" ? "shimmer" : pin.state === "done" ? "text-success" : "text-faint-foreground")}>{pinState(pin)}</span>
    </span>
  );
}

/** The card's frame: one calm row the whole of which opens the board at its feature. */
function Card({ session, board, title: words, count, children, end }: { session: string; board: Board; title: string; count: string; children: ReactNode; end?: ReactNode }) {
  const title = titled(board, words);
  const open = () => (setView(session, { feature: featureId(board) }), openBoard(session));
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={open}
      onKeyDown={(e) => e.target === e.currentTarget && (e.key === "Enter" || e.key === " ") && (e.preventDefault(), open())}
      className="msg-in flex cursor-pointer items-center gap-3 rounded-thread border border-code-card-edge bg-code-card p-2 pe-3 transition-colors hover:bg-fill-subtle focus-visible:focus-ring"
    >
      <Thumb board={board} />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex min-w-0 items-baseline gap-2">
          <span className="truncate text-sm font-medium" title={title}>
            {title}
          </span>
          <span className="shrink-0 text-xs text-faint-foreground">{count}</span>
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 text-xs">{children}</div>
      </div>
      {end}
      <Button size="xs" variant="ghost" onClick={(e) => (e.stopPropagation(), open())}>
        Open
      </Button>
    </div>
  );
}

/** The thread's card for the board: its directions drawing, then the build. */
function LiveCard({ session, board }: { session: string; board: Board }) {
  const dirs = directions(board);
  if (board.picked) {
    const chosen = board.frames.find((f) => f.id === board.picked);
    const make = board.frames.find((f) => f.kind === "built");
    const builder = roleOf(board, "builder");
    const done = built(board);
    const stopped = make?.state === "stopped";
    return (
      <Card session={session} board={board} title={cardTitle(board)} count={board.phase === "shipped" ? "Finished" : done ? "Ready to review" : stopped ? "Stopped" : builder?.line || "Starting"}>
        {chosen && <Who color={agentOf(board, chosen.id)?.color} name={chosen.name} word="Chosen" />}
        <Who
          color={builder?.color ?? (make && agentOf(board, make.id)?.color)}
          name="Build"
          word={done || make?.state === "ready" ? "Ready" : make?.state === "failed" ? "Failed" : stopped ? "Stopped" : "Building"}
          failed={make?.state === "failed"}
          retry={make && stopped ? () => act(session, { verb: "continue", frame: make.id }) : undefined}
          again="Continue"
        />
      </Card>
    );
  }
  return (
    <Card session={session} board={board} title={cardTitle(board)} count={readyCount(dirs)}>
      {dirs.map((f) => (
        <Who
          key={f.id}
          color={agentOf(board, f.id)?.color}
          name={f.name}
          word={FRAME_STATE[f.state]}
          failed={f.state === "failed"}
          retry={f.state === "failed" || f.state === "stopped" ? () => act(session, { verb: f.state === "failed" ? "retry" : "continue", frame: f.id }) : undefined}
          again={f.state === "stopped" ? "Continue" : "Retry"}
        />
      ))}
    </Card>
  );
}

/** The thread's card for the review: where it stands, and Finish review once it's over, which ends the live previews. */
function ReviewCard({ session, board }: { session: string; board: Board }) {
  const finished = board.phase === "shipped";
  const reviewer = roleOf(board, "reviewer");
  const open = board.pins.some((p) => p.kind === "finding" && (p.state === "open" || p.state === "working"));
  const waiting = board.agents.some((a) => a.state === "waiting");
  const over = board.phase === "reviewed" && !working(board) && !waiting && !open;
  const finish = (
    <Button size="xs" variant="secondary" onClick={(e) => (e.stopPropagation(), act(session, { verb: "ship", feature: featureId(board) }))}>
      Finish review
    </Button>
  );
  return (
    <Card session={session} board={board} title={REVIEW_TITLE} count="" end={finished ? <span className="shrink-0 text-xs text-faint-foreground">Finished</span> : over && finish}>
      {reviewer && (
        <Who
          color={reviewer.color}
          name="Review"
          word={agentState(reviewer) ?? "Comparing"}
          failed={reviewer.state === "failed"}
          retry={reviewer.state === "stopped" && !finished ? () => act(session, { verb: "continue", frame: reviewer.frame }) : undefined}
          again="Continue"
        />
      )}
      <span className="text-faint-foreground">{reviewLine(board)}</span>
      {board.pins.map((pin) => pin.kind === "finding" && <Finding key={pin.n} session={session} pin={pin} />)}
      {(over || finished) && <span className="basis-full text-faint-foreground">{finished ? "Live previews ended. Their pictures stay on the board." : "Finish review ends the live previews. Their pictures stay on the board."}</span>}
    </Card>
  );
}

/** The id of the board's row over the composer: its Stop is the board's. */
export { BOARD_ROW };
/** Over the composer from the first drawing till the review is finished: the board as one row, its status in words,
 *  standing for its designers, builder and reviewer. */
export function boardRow(board: Board | null): Worker | null {
  const status = board && boardStatus(board);
  if (!board || !status || !(statusWorks(status) || statusWaits(status) || status.phase === "waiting")) return null;
  const word = statusWords(status);
  return { id: BOARD_ROW, name: BOARD_NAME, kind: statusWorks(status) ? "working" : status.phase === "waiting" ? "limit" : "needsYou", word, now: word, startedAt: board.startedAt };
}

/** The board's row opened: its directions, or the build and its review, each with its state. One held at a usage limit
 *  opens its agent, whose card the user answers, as a held worker's row does. */
export function BoardRowLines({ session }: { session: string }) {
  const board = useBoardOf(session, (b) => b);
  const { open } = useContext(WorkersPanel);
  if (!board) return null;
  return (
    <ul className="flex flex-col pb-1 ps-7.5 pe-2 text-sm">
      {boardLines(board).map((line) => (
        <li key={line.id} className="flex min-h-7 min-w-0 items-center">
          {line.held ? (
            <button type="button" className="flex min-w-0 cursor-pointer rounded-control focus-visible:focus-ring" onClick={() => open(line.held!)}>
              <Who color={line.color} name={line.name} word={line.word} failed={line.failed} />
            </button>
          ) : (
            <Who color={line.color} name={line.name} word={line.word} failed={line.failed} />
          )}
        </li>
      ))}
    </ul>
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

/** A feature's card in its thread, by the session the thread is; none once that feature's board is gone. */
export function BoardRow({ item }: { item: Extract<Item, { kind: "board" }> }) {
  const session = useContext(SessionOfThread)?.id ?? "";
  const board = useFeaturesOf(session, (all) => all.find((each) => featureId(each) === (item.feature ?? 0)));
  if (!board) return null;
  return item.card === "live" ? <LiveCard session={session} board={board} /> : <ReviewCard session={session} board={board} />;
}
