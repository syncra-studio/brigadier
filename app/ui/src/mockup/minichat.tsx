// The minichat over the canvas: a circle, a card or a tall panel, dragged anywhere inside the canvas by its header or
// as the circle. Its size and place are kept per session; in play it starts as the circle.
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import type { Board, BoardLevel, BoardPart as Part } from "../../../shared/mockup";
import { Button } from "../components/button";
import { cx } from "../components/cx";
import { ComposerPill } from "../components/composer/composer";
import { TooltipIconButton } from "../components/icon-button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger, MenuRow } from "../components/menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip";
import { ArrowUp, Check, ChevronDown, Expand } from "../icons";
import { Stop } from "../icons/thread";
import { act } from "./acts";
import { header } from "../../../shared/board";
import { setMinichat, setView, standIn, useBoard, useSession, useView, viewOf, type MinichatSize } from "./board";
import { put } from "./engine";
import { Field, type FieldHandle } from "./field";
import { AgentRow, Chat, Comments, Review, rowsOf } from "./minichat-rows";

export const EXPERIMENT = ["Stay in my design", "Mix in new ideas", "Surprise me"] as const;
const LEVEL_DETAIL = ["Only your components", "Your components plus new pieces in your style", "A new look"] as const;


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

/** Keeps the minichat inside the canvas: the place nearest `at` where all of it shows, 8px in; a hidden canvas moves nothing. */
function inside(el: HTMLElement, at: { x: number; y: number }) {
  const r = (el.firstElementChild ?? el).getBoundingClientRect();
  const p = el.parentElement!.getBoundingClientRect();
  if (!p.width) return at;
  const now = { x: Number(el.dataset.x) || 0, y: Number(el.dataset.y) || 0 };
  const clamp = (v: number, lo: number, hi: number) => Math.round(Math.min(Math.max(v, lo), Math.max(lo, hi)));
  return {
    x: clamp(at.x, now.x - (r.left - p.left) + 8, now.x + (p.right - r.right) - 8),
    y: clamp(at.y, now.y - (r.top - p.top) + 8, now.y + (p.bottom - r.bottom) - 8),
  };
}

/** Drags the minichat from a press on its header or circle; a press that doesn't move is a click. */
function dragFrom(session: string, el: HTMLElement | null, e: React.PointerEvent, click?: () => void) {
  if (!el || e.button !== 0 || (e.target as Element).closest("button:not([data-drag]), input, [contenteditable]")) return;
  const from = { x: e.clientX, y: e.clientY, at: { x: Number(el.dataset.x) || 0, y: Number(el.dataset.y) || 0 } };
  let moved = false;
  // A played page under it would take the moves and the release: it ignores the pointer until the drag ends.
  const canvas = el.parentElement!;
  canvas.toggleAttribute("data-dragging", true);
  e.currentTarget.setPointerCapture(e.pointerId);
  const move = (m: PointerEvent) => {
    const dx = m.clientX - from.x;
    const dy = m.clientY - from.y;
    if (!moved && Math.hypot(dx, dy) < 4) return;
    moved = true;
    put(el, inside(el, { x: from.at.x + dx, y: from.at.y + dy }));
  };
  const up = (u: PointerEvent) => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    window.removeEventListener("pointercancel", up);
    canvas.toggleAttribute("data-dragging", false);
    if (moved) setMinichat(session, { x: Number(el.dataset.x) || 0, y: Number(el.dataset.y) || 0 });
    else if (u.type === "pointerup") click?.();
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
  window.addEventListener("pointercancel", up);
}

/** The folded minichat: the agents' dots, a mark while they work, and how many lines came since it was open. */
function Circle({ board, onPress }: { board: Board; onPress: (e: React.PointerEvent) => void }) {
  const seen = useView((view) => view.seenChat);
  const rows = rowsOf(board);
  const busy = board.agents.some((a) => a.state === "working");
  const unread = board.chat.filter((line) => line.who !== "you" && line.id > seen).length;
  return (
    <Tooltip>
      <TooltipTrigger
        delay={300}
        render={
          <button data-drag aria-label="Open the chat" onPointerDown={onPress} className="minichat-circle pointer-events-auto glass relative flex size-11 cursor-grab items-center justify-center gap-0.5 rounded-full">
            {busy && <span className="minichat-working board-breathe absolute inset-0 rounded-full" />}
            {rows.slice(0, 4).map((agent) => (
              <span key={agent.id} data-group-color={agent.color} className="board-dot size-1.5 rounded-full" />
            ))}
            {unread > 0 && <span className="absolute -end-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-mockup-pin px-1 text-xs leading-none font-semibold text-white tabular-nums">{unread}</span>}
          </button>
        }
      />
      <TooltipContent>Open the chat</TooltipContent>
    </Tooltip>
  );
}

/** What the input asks for, by the tool, a chip and the phase. */
function placeholder(board: Board, tool: string, hasChip: boolean) {
  if (tool === "comment") return "Click a frame to leave a comment";
  if (hasChip) return "What should change?";
  if (board.phase === "building") return "Ask the builder…";
  if (board.phase === "reviewing" || board.phase === "reviewed") return "Ask about the build…";
  if (board.phase === "shipped") return "Ask for more changes…";
  return board.agents.some((a) => a.state === "working") ? "Ask while they work…" : "Ask the designers…";
}

export function Minichat() {
  const session = useSession();
  const board = useBoard((b) => b);
  const place = useView((view) => view.minichat);
  const playChat = useView((view) => view.playChat);
  const tool = useView((view) => view.tool);
  const playing = useView((view) => view.play !== null);
  const [parts, setParts] = useState<Part[]>([]);
  const input = useRef<FieldHandle>(null);
  const box = useRef<HTMLDivElement>(null);
  const size: MinichatSize = playing ? playChat : place.size;
  const resize = (next: MinichatSize) => setMinichat(session, { size: next });
  const last = board?.chat.at(-1)?.id ?? 0;
  // Open, it has seen every line.
  useEffect(() => {
    if (size !== "circle" && viewOf(session).seenChat !== last) setView(session, { seenChat: last });
  }, [size, last, session]);
  // Its place written outside React, kept inside the canvas whenever it or the canvas changes size, and again when it
  // mounts afresh after the board was gone a moment.
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    put(el, { x: place.x, y: place.y });
    const keep = () => {
      const at = inside(el, place);
      put(el, at);
      if (at.x !== place.x || at.y !== place.y) setMinichat(session, at);
    };
    keep();
    const seen = new ResizeObserver(keep);
    seen.observe(el.firstElementChild ?? el);
    seen.observe(el.parentElement!);
    return () => seen.disconnect();
  }, [place, size, session, !board]);
  if (!board) return null;
  const rows = rowsOf(board);
  // The stand-in has no turn to stop.
  const anyBusy = board.agents.some((a) => a.state === "working" && !standIn(a));
  const [title, count] = header(board);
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
  const tall = size === "tall";
  const folded = size === "circle";
  return (
    <div ref={box} data-minichat={size} className="minichat-place pointer-events-none absolute z-30" onPointerDown={(e) => e.stopPropagation()}>
      {folded && <Circle board={board} onPress={(e) => dragFrom(session, box.current, e, () => resize("card"))} />}
      {/* Folded, the card only hides: what's typed in its field stays. */}
      <div data-size={size} className={cx("minichat-card pointer-events-auto glass flex-col rounded-overlay", folded ? "hidden" : "flex")}>
        <div className="flex h-9 shrink-0 cursor-grab items-center gap-2 ps-3.5 pe-1.5 active:cursor-grabbing" onPointerDown={(e) => dragFrom(session, box.current, e)}>
          <span className="truncate text-sm font-medium">{title}</span>
          {count && <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground tabular-nums">{count}</span>}
          <TooltipIconButton tooltip={tall ? "Smaller" : "Taller"} side="top" size="icon-sm" className="ms-auto text-muted-foreground" onClick={() => resize(tall ? "card" : "tall")}>
            <Expand />
          </TooltipIconButton>
          <TooltipIconButton tooltip="Fold" side="top" size="icon-sm" className="text-muted-foreground" onClick={() => resize("circle")}>
            <ChevronDown />
          </TooltipIconButton>
        </div>
        {!folded && (
          <div data-scrolls className="flex min-h-0 flex-col gap-2 overflow-y-auto px-1.5">
            {rows.length > 0 && (
              <div className="flex flex-col">
                {rows.map((agent) => (
                  <AgentRow key={agent.id} agent={agent} />
                ))}
              </div>
            )}
            <Chat board={board} tall={tall} />
            <Comments board={board} />
            <Review board={board} />
          </div>
        )}
        {/* The place to type: the composer's own field, as it shows on glass. */}
        <div className="m-1.5 flex min-h-10 shrink-0 cursor-text items-end gap-1.5 rounded-composer bg-fill p-1 ps-3 shadow-composer" onMouseDown={(e) => e.target === e.currentTarget && (e.preventDefault(), input.current?.focus())}>
          <Field ref={input} onChange={setParts} onSubmit={submit} placeholder={placeholder(board, tool, hasChip)} />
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
