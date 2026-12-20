// The board's lines over the minichat's input: its agents, its comments and its review, each opening to its rows.
import { useState, type ReactNode } from "react";

import type { Board, BoardAgent, BoardPin } from "../../../shared/mockup";
import { Button } from "../components/button";
import { cx } from "../components/cx";
import { Check, ChevronRight } from "../icons";
import { act } from "./acts";
import { agentOf, agentState, agentsLine, pinState } from "../../../shared/board";
import { boardOf, setView, useSession, useView, viewOf } from "./board";
import { flyTo } from "./engine";
import { pinPoint, worldRect } from "./motion";

/** The lead column every row shares, so dots and numbers line up down the card. */
const LEAD = "flex w-5 shrink-0 items-center justify-center";
const ROW = "flex min-h-8 items-center gap-2 rounded-control px-2 text-sm";

const Dot = ({ color }: { color?: string }) => (
  <span className={LEAD}>
    <span data-group-color={color} className="board-dot size-2 rounded-full" />
  </span>
);
function Num({ n, tone, done }: { n: number; tone: "pin" | "review" | "done" | "kept"; done?: boolean }) {
  return (
    <span className={LEAD}>
      <span
        className={cx(
          "flex size-5 items-center justify-center rounded-full text-xs font-semibold tabular-nums",
          tone === "pin" && "bg-mockup-pin text-white",
          tone === "review" && "review-pin text-white",
          tone === "done" && "bg-success text-background",
          tone === "kept" && "bg-fill text-faint-foreground",
        )}
      >
        {done ? <Check className="size-3" /> : n}
      </span>
    </span>
  );
}

/** One of the board's lines over the input, as the Workers strip's: its name and how it stands, its rows under it once opened. */
function Strip({ label, state, children }: { label: string; state: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="flex flex-col">
      <button
        aria-expanded={open}
        className="group/toggle flex min-w-0 cursor-pointer items-center gap-1.5 rounded-control px-2 py-1 text-start text-sm text-row-foreground hover:text-foreground focus-visible:focus-ring"
        onClick={() => setOpen(!open)}
      >
        <span className="flex size-icon-button-sm shrink-0 items-center justify-center">
          <ChevronRight className="size-icon-sm text-row-chevron chevron-motion group-hover/toggle:text-foreground group-aria-expanded/toggle:rotate-90" />
        </span>
        <span className="truncate">{`${label} · ${state}`}</span>
      </button>
      {open && <div className="flex max-h-queue-max flex-col overflow-y-auto">{children}</div>}
    </div>
  );
}

const WORKING: Record<BoardAgent["role"], string> = { designer: "Drawing", builder: "Building", reviewer: "Reviewing" };

/** One agent: the whole row lights its frame on hover and flies there on click. */
function AgentRow({ agent }: { agent: BoardAgent }) {
  const session = useSession();
  const working = agent.state === "working";
  const failed = agent.state === "failed";
  const stopped = agent.state === "stopped";
  const word = agentState(agent) ?? WORKING[agent.role];
  const line = agent.line !== word && agent.line;
  return (
    <div className={cx(ROW, "group hover:bg-fill-subtle")}>
      <button
        className="flex min-w-0 flex-1 items-center gap-2 self-stretch text-start focus-visible:focus-ring"
        aria-label={`Show ${agent.name} on the canvas`}
        onMouseEnter={() => setView(session, { hover: { frame: agent.frame, name: "", selector: "" } })}
        onMouseLeave={() => setView(session, { hover: null })}
        onClick={() => {
          if (viewOf(session).play) return;
          setView(session, { hover: null });
          const r = worldRect(session, { frame: agent.frame, selector: "" });
          if (r) flyTo(r, 0.6);
        }}
      >
        <Dot color={agent.color} />
        <span className={cx("truncate font-medium", line ? "w-24 shrink-0" : "min-w-0 flex-1")}>{agent.name}</span>
        {line && (
          <span key={line} className={cx("status-line min-w-0 flex-1 truncate", failed ? "text-destructive" : working ? "shimmer" : "text-muted-foreground")}>
            {line}
          </span>
        )}
      </button>
      <span className="flex h-8 shrink-0 items-center justify-end gap-1.5 text-xs text-muted-foreground">
        {failed ? (
          <>
            <span className="text-destructive">Failed</span>
            <Button size="xs" variant="secondary" onClick={() => act(session, { verb: "retry", frame: agent.frame })}>
              Retry
            </Button>
          </>
        ) : (
          word
        )}
      </span>
    </div>
  );
}

/** Opens a finding's comparison and puts its pin high in the middle: the page on its left, the comparison on its right. */
export function showFinding(session: string, pin: BoardPin) {
  setView(session, { compare: pin.n });
  const board = boardOf(session);
  const at = board && pinPoint(board, pin);
  if (at) flyTo({ x: at.x - 480, y: at.y - 160, w: 960, h: 560 }, 1);
}

function Review({ board }: { board: Board }) {
  const session = useSession();
  const compare = useView((view) => view.compare);
  const findings = board.pins.filter((p) => p.kind === "finding");
  if (!findings.length) return null;
  return (
    <Strip label="Review" state={`${findings.length} ${findings.length === 1 ? "difference" : "differences"}`}>
      {findings.map((d) => (
        <div
          key={d.n}
          className={cx(ROW, "hover:bg-fill-subtle", compare === d.n && "bg-fill-subtle")}
          onMouseEnter={() => d.el && setView(session, { hover: d.el })}
          onMouseLeave={() => setView(session, { hover: null })}
        >
          <button className="flex min-w-0 flex-1 items-center gap-2 self-stretch text-start" onClick={() => showFinding(session, d)}>
            <Num n={d.n} tone={d.state === "kept" ? "kept" : d.state === "done" ? "done" : "review"} done={d.state === "done"} />
            <span className={cx("min-w-0 flex-1 truncate", d.state === "kept" && "text-faint-foreground")}>{d.text}</span>
          </button>
          <span className="flex shrink-0 items-center gap-1 text-xs">
            {d.state === "open" && (
              <>
                <Button size="xs" variant="secondary" onClick={() => act(session, { verb: "fix", n: d.n })}>
                  Fix
                </Button>
                <Button size="xs" variant="ghost" onClick={() => act(session, { verb: "keep", n: d.n })}>
                  Keep as built
                </Button>
              </>
            )}
            <span className={d.state === "working" ? "shimmer" : d.state === "done" ? "text-success" : "text-faint-foreground"}>{pinState(d)}</span>
          </span>
        </div>
      ))}
    </Strip>
  );
}

function Comments({ board }: { board: Board }) {
  const pins = board.pins.filter((p) => p.kind === "comment");
  if (!pins.length) return null;
  return (
    <Strip label="Comments" state={String(pins.length)}>
      {pins.map((p) => (
        <button
          key={p.n}
          className={cx(ROW, "text-start hover:bg-fill-subtle")}
          onClick={() => {
            const at = pinPoint(board, p);
            if (at) flyTo({ x: at.x - 200, y: at.y - 150, w: 400, h: 300 }, 1);
          }}
        >
          <Num n={p.n} tone={p.state === "done" ? "done" : "pin"} done={p.state === "done"} />
          <span className="min-w-0 flex-1 truncate">{p.text}</span>
          <span className="shrink-0 text-xs text-muted-foreground">{pinState(p)}</span>
        </button>
      ))}
    </Strip>
  );
}

/** A direction's latest designer; once one is picked, only the build and the review are worth a row. */
export const rowsOf = (board: Board) => board.agents.filter((a) => a.role !== "designer" || (!board.picked && agentOf(board, a.frame) === a));

/** The strip's agents: a builder that is a worker of the session has its own row in the Workers strip, with its controls. */
export const stripRowsOf = (board: Board) => rowsOf(board).filter((a) => a.role !== "builder" || a.id === board.session);

export function Strips({ board }: { board: Board }) {
  const rows = stripRowsOf(board);
  return (
    <div className="flex flex-col px-1 py-1 empty:hidden">
      {rows.length > 0 && (
        <Strip label={board.picked ? "Build" : "Designers"} state={agentsLine(rows)}>
          {rows.map((agent) => (
            <AgentRow key={agent.id} agent={agent} />
          ))}
        </Strip>
      )}
      <Comments board={board} />
      <Review board={board} />
    </div>
  );
}
