// The minichat's rows: the agents, the chat, the comments and the review, and the phase in words.
import { useEffect, useRef, type ReactNode } from "react";

import type { Board, BoardAgent, BoardEl, BoardPart as Part, BoardPin } from "../../../shared/mockup";
import { Badge } from "../components/badge";
import { Button } from "../components/button";
import { cx } from "../components/cx";
import { Check } from "../icons";
import { act } from "./acts";
import { agentOf, agentState, pinState } from "../../../shared/board";
import { boardOf, pickEl, setView, useSession, useView, viewOf } from "./board";
import { flyTo } from "./engine";
import { ChipView } from "./field";
import { pinPoint, worldRect } from "./motion";

/** An element named in a reply: hover lights it on the canvas, click flies there and picks it. */
function ElLink({ el }: { el: BoardEl }) {
  const session = useSession();
  return (
    <button
      className="board-link text-link underline underline-offset-2"
      onMouseEnter={() => setView(session, { hover: el })}
      onMouseLeave={() => setView(session, { hover: null })}
      onClick={() => {
        if (viewOf(session).play) return;
        setView(session, { hover: null });
        pickEl(session, el, "replace");
        const rect = worldRect(session, el);
        if (rect) flyTo(rect);
      }}
    >
      {el.name}
    </button>
  );
}
const Parts = ({ parts }: { parts: Part[] }) => <>{parts.map((p, i) => (typeof p === "string" ? <span key={i}>{p}</span> : <ElLink key={i} el={p} />))}</>;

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

/** A section's quiet heading: its name and a count. */
function Section({ label, count, children }: { label: string; count?: ReactNode; children: ReactNode }) {
  return (
    <section className="flex flex-col">
      <div className="flex h-6 items-end px-2 pb-1 text-xs font-medium text-muted-foreground">
        {label}
        {count !== undefined && <span className="tabular-nums text-faint-foreground">&nbsp;·&nbsp;{count}</span>}
      </div>
      {children}
    </section>
  );
}

const WORKING: Record<BoardAgent["role"], string> = { designer: "Drawing", builder: "Building", reviewer: "Reviewing" };

/** One agent: the whole row lights its frame on hover and flies there on click. */
export function AgentRow({ agent }: { agent: BoardAgent }) {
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

export function Review({ board }: { board: Board }) {
  const session = useSession();
  const compare = useView((view) => view.compare);
  const findings = board.pins.filter((p) => p.kind === "finding");
  if (!findings.length) return null;
  return (
    <Section label="Review" count={`${findings.length} ${findings.length === 1 ? "difference" : "differences"}`}>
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
    </Section>
  );
}

export function Comments({ board }: { board: Board }) {
  const pins = board.pins.filter((p) => p.kind === "comment");
  if (!pins.length) return null;
  return (
    <Section label="Comments" count={pins.length}>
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
    </Section>
  );
}

/** The chat, kept at its newest line; a line cut at the top fades out. */
export function Chat({ board, tall }: { board: Board; tall: boolean }) {
  const log = useRef<HTMLDivElement>(null);
  const shown = useRef(false);
  const chat = board.chat;
  useEffect(() => {
    const el = log.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: shown.current ? "smooth" : "instant" });
    shown.current = true;
  }, [chat.length, tall]);
  if (!chat.length) return null;
  return (
    <Section label="Chat">
      <div
        ref={log}
        data-scrolls
        onScroll={(e) => e.currentTarget.toggleAttribute("data-cut", e.currentTarget.scrollTop > 1)}
        className={cx("minichat-log flex flex-col gap-1 overflow-y-auto", tall ? "minichat-log-tall" : "max-h-44")}
      >
        {chat.map((line) => {
          if (line.who === "you")
            return (
              <div key={line.id} className="msg-in flex flex-wrap items-center justify-end gap-1 px-2 py-1 text-sm">
                <span className="minichat-bubble rounded-overlay bg-fill px-2.5 py-0.5 break-words whitespace-pre-wrap">
                  {line.parts.map((p, i) => (typeof p === "string" ? <span key={i}>{p}</span> : <ChipView key={i} chip={p} fly />))}
                </span>
                {line.queued && <Badge variant="outline">Queued</Badge>}
              </div>
            );
          const agent = board.agents.find((a) => a.id === line.who);
          return (
            <div key={line.id} className="msg-in flex items-start gap-2 px-2 py-1 text-sm">
              <span className={cx(LEAD, "h-5")}>
                <span data-group-color={agent?.color} className="board-dot size-2 rounded-full" />
              </span>
              <span className="min-w-0 flex-1 text-muted-foreground">
                <span className="font-medium text-foreground">{agent?.name}</span> <Parts parts={line.parts} />
              </span>
            </div>
          );
        })}
      </div>
    </Section>
  );
}

/** A direction's latest designer; once one is picked, only the build and the review are worth a row. */
export const rowsOf = (board: Board) => board.agents.filter((a) => a.role !== "designer" || (!board.picked && agentOf(board, a.frame) === a));
