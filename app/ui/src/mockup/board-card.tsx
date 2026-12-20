// The board outside its tab: the tab's working mark, the thread's live and review cards, and its row over the composer.
import { useContext, useEffect, useState } from "react";

import type { Board, BoardAgent } from "../../../shared/mockup";
import type { Worker } from "../../../shared/workers";
import { SessionOfThread } from "../accounts/limit";
import { Button } from "../components/button";
import { cx } from "../components/cx";
import { Check, Spinner, Warning } from "../icons";
import { Grid } from "../icons/tab";
import { openTab } from "../shell/tab-store";
import { act } from "./acts";
import { directions, frameName, useBoardOf } from "./board";

/** The board's tab, brought to the front. */
export const openBoard = (session: string) => void openTab(session, "mockups");
// A build the lead does itself has no agent of its own: its frame drawing is its work.
const working = (board: Board | null) => Boolean(board?.agents.some((a) => a.state === "working") || board?.frames.some((f) => f.kind === "built" && f.state === "drawing"));
const roleOf = (board: Board, role: BoardAgent["role"]) => board.agents.find((a) => a.role === role);
const built = (board: Board) => board.phase === "reviewing" || board.phase === "reviewed" || board.phase === "shipped";

/** On the Mockups tab: a breathing dot while the board works. */
export function BoardWorking({ session }: { session: string }) {
  const on = useBoardOf(session, working);
  return on ? <span className="board-working board-breathe ms-0.5 size-1.5 shrink-0 rounded-full" /> : null;
}

function useClock(from: number, until: number | null | undefined) {
  const [, tick] = useState(0);
  useEffect(() => {
    if (until) return;
    const id = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(id);
  }, [until]);
  const s = Math.max(0, Math.floor(((until ?? Date.now()) - from) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** A small live picture of the canvas: each frame's sections fill in as they're drawn. */
function Thumb({ board, session }: { board: Board; session: string }) {
  return (
    <button onClick={() => openBoard(session)} aria-label="Open the canvas" className="flex h-20 w-36 shrink-0 items-center justify-center gap-1 rounded-control bg-mockup-stage p-2">
      {board.frames.map((f) => {
        const of = Math.min(7, Math.max(f.of ?? 0, f.drawn, 1));
        const agent = board.agents.find((a) => a.frame === f.id);
        return (
          <span
            key={f.id}
            data-group-color={agent?.color}
            data-drawing={f.state === "drawing" || undefined}
            className={cx("board-thumb-frame flex h-12 flex-1 flex-col gap-0.5 bg-background p-1 transition-opacity", board.picked && f.kind === "direction" && f.id !== board.picked && "opacity-35")}
          >
            {Array.from({ length: of }, (_, i) => (
              <span key={i} className={cx("h-1 rounded-full transition-opacity duration-500", i < f.drawn ? "bg-fill" : "opacity-0")} />
            ))}
          </span>
        );
      })}
    </button>
  );
}

function Row({ agent, failed, ready, wide }: { agent: BoardAgent; failed?: boolean; ready?: boolean; wide?: boolean }) {
  return (
    <div className="flex items-center gap-2 text-xs">
      <span data-group-color={agent.color} className="board-dot size-1.5 shrink-0 rounded-full" />
      {wide || <span className="w-20 shrink-0 truncate">{agent.name}</span>}
      <span className={cx("min-w-0 flex-1 truncate", failed ? "text-destructive" : "text-quiet-foreground")}>{agent.line || "Waiting"}</span>
      {agent.state === "working" ? <Spinner className="size-3 text-muted-foreground" /> : failed ? <Warning className="size-3 text-destructive" /> : ready ? <Check className="size-3 text-faint-foreground" /> : null}
    </div>
  );
}

/** The thread's card for the board: its frames drawing, then the build. */
export function LiveCard({ session }: { session: string }) {
  const board = useBoardOf(session, (b) => b);
  const clock = useClock(board?.startedAt ?? Date.now(), board && (board.endedAt ?? (built(board) ? Date.now() : null)));
  if (!board) return null;
  const dirs = directions(board);
  const n = `${dirs.length} ${dirs.length === 1 ? "direction" : "directions"}`;
  const stopped = board.phase === "designing" && !working(board) && dirs.some((f) => f.state === "stopped");
  const title = board.picked
    ? `${built(board) ? "Built" : "Building"} ${frameName(board, board.picked)}`
    : stopped
      ? `Stopped: ${n}`
      : board.phase === "designing"
        ? `Designing ${n}`
        : `Designed ${n}`;
  const builder = roleOf(board, "builder");
  return (
    <div className="msg-in rounded-surface border border-border bg-fill-subtle p-3">
      <div className="flex gap-3">
        <Thumb board={board} session={session} />
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex items-center gap-2">
            <Grid className="size-icon-sm text-muted-foreground" />
            <span className="text-sm font-medium">{title}</span>
            <span className="text-xs text-faint-foreground tabular-nums">{clock}</span>
            <span className="flex-1" />
            <Button size="xs" variant="ghost" onClick={() => openBoard(session)}>
              {working(board) ? "Watch" : "Open"}
            </Button>
          </div>
          {board.picked
            ? builder && <Row agent={builder} wide />
            : dirs.map((f) => {
                const agent = board.agents.find((a) => a.frame === f.id && a.role === "designer");
                return agent && <Row key={f.id} agent={agent} failed={f.state === "failed"} ready={f.state === "ready"} />;
              })}
        </div>
      </div>
    </div>
  );
}

/** The thread's card for the review: its count of findings, and Ship. */
export function ReviewCard({ session }: { session: string }) {
  const board = useBoardOf(session, (b) => b);
  if (!board) return null;
  const found = board.pins.filter((p) => p.kind === "finding");
  const fixed = found.filter((p) => p.state === "done").length;
  const kept = found.filter((p) => p.state === "kept").length;
  const shipped = board.phase === "shipped";
  return (
    <div className="msg-in flex items-center gap-3 rounded-surface border border-border bg-fill-subtle p-3">
      <span data-group-color={roleOf(board, "reviewer")?.color} className="board-dot size-2 rounded-full" />
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="text-sm font-medium">Review against the mockup</span>
        <span className="text-xs text-quiet-foreground">{found.length ? `${found.length} found, ${fixed} fixed, ${kept} kept` : "Comparing the built page with the mockup"}</span>
      </div>
      <Button size="xs" variant="ghost" onClick={() => openBoard(session)}>
        Open
      </Button>
      <Button size="xs" variant={shipped ? "ghost" : "secondary"} disabled={shipped || board.phase === "reviewing"} onClick={() => act(session, { verb: "ship" })}>
        {shipped ? "Shipped" : "Ship"}
      </Button>
    </div>
  );
}

/** The id of the board's row over the composer: its Open and Stop are the board's. */
export const BOARD_ROW = "board";
/** Over the composer while the board works: the designers as one row, then the build. */
export function boardRow(board: Board | null): Worker | null {
  if (!board || !working(board)) return null;
  const designers = board.agents.filter((a) => a.role === "designer" && a.state === "working");
  if (!board.picked) {
    if (board.phase !== "designing") return null;
    const now = designers.length ? `${designers.length} drawing · ${designers[0]!.line}` : "Finishing";
    return { id: BOARD_ROW, name: "Designers", kind: "working", word: "Designing", now, startedAt: board.startedAt };
  }
  const reviewer = roleOf(board, "reviewer");
  const now = reviewer?.state === "working" ? `Review: ${reviewer.line}` : roleOf(board, "builder")?.line || "Building";
  return { id: BOARD_ROW, name: `Build ${frameName(board, board.picked)}`, kind: "working", word: "Working", now, startedAt: board.startedAt };
}

/** A board's card in its thread, by the session the thread is. */
export function BoardRow({ card }: { card: "live" | "review" }) {
  const session = useContext(SessionOfThread)?.id;
  if (!session) return null;
  return card === "live" ? <LiveCard session={session} /> : <ReviewCard session={session} />;
}
