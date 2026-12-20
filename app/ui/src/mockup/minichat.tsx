// The minichat at the canvas's bottom centre: a pill that grows into a card while designers work.
import { useEffect, useRef, useState, type ReactNode } from "react";

import type { Board, BoardAgent, BoardEl, BoardLevel, BoardPart as Part, BoardPin } from "../../../shared/mockup";
import { Badge } from "../components/badge";
import { Button } from "../components/button";
import { ComposerPill } from "../components/composer/composer";
import { cx } from "../components/cx";
import { TooltipIconButton } from "../components/icon-button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger, MenuRow } from "../components/menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip";
import { ArrowUp, Check, ChevronDown, Spinner } from "../icons";
import { Stop } from "../icons/thread";
import { act } from "./acts";
import { agentOf, boardOf, directions, frameName, pickEl, setView, useBoard, useSession, useView, viewOf } from "./board";
import { flyTo } from "./engine";
import { ChipView, Field, type FieldHandle } from "./field";
import { pinPoint, worldRect } from "./motion";

export const EXPERIMENT = ["Stay in my design", "Mix in new ideas", "Surprise me"] as const;
const LEVEL_DETAIL = ["Only your components", "Your components plus new pieces in your style", "A new look"] as const;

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

const designers = (board: Board) => board.agents.filter((a) => a.role === "designer");
const busy = (board: Board) => designers(board).filter((a) => a.state === "working").length;
/** Stopped all: nobody draws, and what was being drawn stays half done. */
export const stoppedAll = (board: Board) => board.phase === "designing" && !busy(board) && directions(board).some((f) => f.state === "stopped");

/** The phase in words, with a muted count beside it. */
export function header(board: Board): [string, string] {
  const all = directions(board);
  const ready = all.filter((f) => f.state === "ready").length;
  const failed = all.filter((f) => f.state === "failed").length;
  const of = `${ready} of ${all.length} ready${failed ? `, ${failed} failed` : ""}`;
  const findings = board.pins.filter((p) => p.kind === "finding");
  switch (board.phase) {
    case "designing":
      return stoppedAll(board) ? ["Stopped", of] : [`Designing ${all.length} directions`, of];
    case "designed":
      return [`${all.length} directions ready`, busy(board) ? `${busy(board)} working` : ""];
    case "building":
      return [`Building ${board.picked ? frameName(board, board.picked) : ""}`, ""];
    default: {
      const n = findings.length;
      const open = findings.filter((d) => d.state === "open" || d.state === "working").length;
      if (!n) return ["Review", "Comparing with the mockup"];
      const word = n === 1 ? "difference" : "differences";
      return ["Review", board.phase === "reviewing" ? `${n} ${word} so far` : open ? `${n} ${word}, ${open} open` : `${n} ${word}, all settled`];
    }
  }
}

/** One agent: the whole row lights its frame on hover and flies there on click. */
function AgentRow({ agent }: { agent: BoardAgent }) {
  const session = useSession();
  const working = agent.state === "working";
  const failed = agent.state === "failed";
  const stopped = agent.state === "stopped";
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
          // Room below for this card, so the whole frame shows above it.
          const r = worldRect(session, { frame: agent.frame, selector: "" });
          if (r) flyTo({ ...r, h: r.h * 1.45 }, 0.6);
        }}
      >
        <Dot color={agent.color} />
        <span className="w-24 shrink-0 truncate font-medium">{agent.name}</span>
        <span key={agent.line} className={cx("status-line min-w-0 flex-1 truncate", failed ? "text-destructive" : working ? "shimmer" : "text-muted-foreground")}>
          {agent.line}
        </span>
      </button>
      <span className="flex h-8 shrink-0 items-center justify-end gap-1.5 text-xs text-muted-foreground">
        {working ? (
          <Spinner className="size-3.5" />
        ) : failed ? (
          <>
            <span className="text-destructive">Failed</span>
            <Button size="xs" variant="secondary" onClick={() => act(session, { verb: "retry", frame: agent.frame })}>
              Retry
            </Button>
          </>
        ) : stopped ? (
          "Stopped"
        ) : agent.role === "builder" ? (
          "Built"
        ) : agent.role === "reviewer" ? (
          "Done"
        ) : (
          "Ready"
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
            {d.state === "working" && (
              <span className="flex items-center gap-1.5 text-muted-foreground">
                <Spinner className="size-3" />
                Fixing
              </span>
            )}
            {d.state === "done" && <span className="text-success">Fixed</span>}
            {d.state === "kept" && <span className="text-faint-foreground">Kept</span>}
          </span>
        </div>
      ))}
    </Section>
  );
}

function Comments({ board }: { board: Board }) {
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
          <span className="shrink-0 text-xs text-muted-foreground">{p.state === "done" ? "Done" : p.state === "working" ? "Working" : "Sent"}</span>
        </button>
      ))}
    </Section>
  );
}

function Chat({ board }: { board: Board }) {
  const log = useRef<HTMLDivElement>(null);
  const chat = board.chat;
  useEffect(() => {
    log.current?.scrollTo({ top: log.current.scrollHeight, behavior: "smooth" });
  }, [chat.length]);
  if (!chat.length) return null;
  return (
    <Section label="Chat">
      <div ref={log} data-scrolls className="flex max-h-44 flex-col gap-1 overflow-y-auto">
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

/** How far the designers may stray: a quiet pill in the input row that opens the app's menu. */
function ExperimentMenu({ level }: { level: BoardLevel }) {
  const session = useSession();
  return (
    <DropdownMenu modal={false}>
      <Tooltip>
        <TooltipTrigger
          delay={300}
          render={
            <DropdownMenuTrigger render={<ComposerPill aria-label={`Experiment: ${EXPERIMENT[level]}`} />}>
              <span className="truncate">{EXPERIMENT[level]}</span>
              <ChevronDown />
            </DropdownMenuTrigger>
          }
        />
        <TooltipContent>How far the designers stray from your design</TooltipContent>
      </Tooltip>
      <DropdownMenuContent side="top" align="end" className="w-80 p-1.5">
        <DropdownMenuLabel variant="heading" className="pt-1 pb-1 text-xs! font-medium text-placeholder">
          How far the designers stray
        </DropdownMenuLabel>
        <DropdownMenuRadioGroup value={String(level)} onValueChange={(v) => act(session, { verb: "level", level: Number(v) as BoardLevel })}>
          {EXPERIMENT.map((label, i) => (
            <DropdownMenuRadioItem key={label} value={String(i)} indicator={<Check className="size-icon-sm" />}>
              <MenuRow twoLine title={label} detail={LEVEL_DETAIL[i]} />
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** A direction's latest designer; once one is picked, only the build and the review are worth a row. */
const rowsOf = (board: Board) => board.agents.filter((a) => a.role !== "designer" || (!board.picked && agentOf(board, a.frame) === a));

export function Minichat() {
  const session = useSession();
  const board = useBoard((b) => b);
  const open = useView((view) => view.minichatOpen);
  const tool = useView((view) => view.tool);
  const playing = useView((view) => view.play !== null);
  const [parts, setParts] = useState<Part[]>([]);
  const input = useRef<FieldHandle>(null);
  if (!board) return null;
  const rows = rowsOf(board);
  const anyBusy = board.agents.some((a) => a.state === "working");
  const [title, count] = header(board);
  // In play the page needs the room: the card only grows while an agent acts.
  const card = (playing ? anyBusy : open) && (rows.length > 0 || board.chat.length > 0);
  const empty = parts.length === 0;
  const hasChip = parts.some((p) => typeof p !== "string");
  const stops = anyBusy && empty;
  const submit = () => {
    const now = input.current?.parts() ?? [];
    if (!now.length) return;
    act(session, { verb: "say", parts: now });
    input.current?.clear();
  };
  const phase = board.phase;
  const shipped = phase === "shipped";
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-3 z-30 flex justify-center">
      <div className={cx("minichat-card pointer-events-auto glass flex flex-col", card ? "rounded-overlay" : "rounded-capsule")} onPointerDown={(e) => e.stopPropagation()}>
        <div className="minichat-fold" data-open={card || undefined}>
          <div className="min-h-0 overflow-hidden">
            <div className="flex flex-col gap-2 px-1.5 pt-1.5">
              <div className="flex flex-col">
                <div className="flex h-8 items-center gap-2 ps-2 pe-0.5">
                  <span className="truncate text-sm font-medium">{title}</span>
                  {count && <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground tabular-nums">{count}</span>}
                  <TooltipIconButton tooltip="Fold" side="top" size="icon-sm" className="ms-auto text-muted-foreground" onClick={() => setView(session, { minichatOpen: false })}>
                    <ChevronDown />
                  </TooltipIconButton>
                </div>
                {rows.map((agent) => (
                  <AgentRow key={agent.id} agent={agent} />
                ))}
              </div>
              <Chat board={board} />
              <Comments board={board} />
              <Review board={board} />
            </div>
          </div>
        </div>
        {/* The place to type: the composer's own field, as it shows on glass. */}
        <div className="m-1.5 flex min-h-10 cursor-text items-end gap-1.5 rounded-composer bg-fill p-1 ps-3 shadow-composer" onMouseDown={(e) => e.target === e.currentTarget && (e.preventDefault(), input.current?.focus())}>
          {!open && rows.length > 0 && (
            <Tooltip>
              <TooltipTrigger
                delay={300}
                render={
                  <button className="flex shrink-0 items-center gap-1" onClick={() => setView(session, { minichatOpen: true })} aria-label="Show designers">
                    {rows.map((agent) => (
                      <span key={agent.id} data-group-color={agent.color} className={cx("board-dot size-2 rounded-full", anyBusy && "board-breathe")} />
                    ))}
                  </button>
                }
              />
              <TooltipContent>Show designers</TooltipContent>
            </Tooltip>
          )}
          <Field
            ref={input}
            onChange={setParts}
            onSubmit={submit}
            placeholder={tool === "comment" ? "Click a frame to leave a comment" : hasChip ? "What should change?" : anyBusy ? "Ask while they work…" : "Ask the designers…"}
          />
          {(phase === "designing" || phase === "designed") && <ExperimentMenu level={board.level} />}
          {(phase === "reviewing" || phase === "reviewed" || shipped) && (
            <Button size="sm" variant={shipped ? "ghost" : "default"} onClick={() => act(session, { verb: "ship" })} disabled={shipped}>
              {shipped ? (
                <>
                  <Check />
                  Shipped
                </>
              ) : (
                "Ship"
              )}
            </Button>
          )}
          <Tooltip>
            <TooltipTrigger
              delay={0}
              render={
                <Button size="icon-round" aria-label={stops ? "Stop all" : "Send"} data-state={stops ? "stop" : "send"} disabled={!stops && empty} onClick={stops ? () => act(session, { verb: "stop" }) : submit}>
                  {stops ? <Stop className="size-icon-sm" /> : <ArrowUp />}
                </Button>
              }
            />
            <TooltipContent>{stops ? "Stop all" : anyBusy ? "Queue" : "Send"}</TooltipContent>
          </Tooltip>
        </div>
      </div>
    </div>
  );
}
