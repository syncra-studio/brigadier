// The minichat over the canvas: the session's own chat, as its Chat tab shows it, in a circle, a card or a tall panel,
// dragged anywhere inside the canvas by its header or as the circle. Its size and place are kept per session; in play
// it starts as the circle.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import type { Board, BoardLevel, BoardPart as Part } from "../../../shared/mockup";
import { Button } from "../components/button";
import { cx } from "../components/cx";
import { ComposerPill } from "../components/composer/composer";
import { body, type Draft, plainText } from "../components/composer/draft";
import { ComposerRail, RailItem } from "../components/composer/rail";
import { TooltipIconButton } from "../components/icon-button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger, MenuRow } from "../components/menu";
import { DrawBoundary } from "../components/thread/error-state";
import { WorkingLine } from "../components/thread/work";
import { Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip";
import { showStop, useDaemonStatus, useRow } from "../daemon";
import { ArrowUp, Check, ChevronDown, Expand } from "../icons";
import { Stop } from "../icons/thread";
import { SessionOfThread } from "../accounts/limit";
import { ArrivingBubbles, useArriving } from "../peers/live";
import { type ComposerRow, daemonRun, failure } from "../session/composer";
import { answeringSource, answerWith, SessionApprovals, SessionQuestions, useApprovalWaiting } from "../session/decisions";
import { takeBack } from "../session/draft";
import { modelSetSettled, takesImages } from "../session/model";
import { SessionNotices, useRefusal } from "../session/notices";
import { NamedQueue, useQueue } from "../session/queue";
import { go, SentBubbles, sendOp, useOnItsWay, useSending } from "../session/sent";
import { newId } from "../session/store";
import { useTurn } from "../session/turn";
import { useOvernight } from "../sessions/overnight";
import { Thread, type ThreadHandle } from "../thread/thread";
import { header } from "../../../shared/board";
import { modelScope } from "../../../shared/session/model";
import { statusLineOf } from "../../../shared/thread-rows";
import { act } from "./acts";
import { setMinichat, setView, standIn, useBoard, useSession, useView, viewOf, type MinichatSize } from "./board";
import { put } from "./engine";
import { Field, type FieldHandle } from "./field";
import { rowsOf, Strips } from "./minichat-rows";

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

/** The lead's replies in the open thread, newest first, up to the one seen. */
function repliesSince(session: string, seen: string | null) {
  const thread = answeringSource.get();
  if (thread?.id !== session) return [];
  const found: string[] = [];
  for (const item of thread.items.toReversed()) {
    if (item.kind !== "message" || item.role !== "assistant") continue;
    if (item.id === seen) break;
    found.push(item.id);
  }
  return found;
}

/** The folded minichat: the agents' dots, a mark while they work, and how many replies came since it was open. */
function Circle({ board, onPress }: { board: Board; onPress: (e: React.PointerEvent) => void }) {
  const session = useSession();
  const seen = useView((view) => view.seenReply);
  const rows = rowsOf(board);
  const busy = board.agents.some((a) => a.state === "working");
  const unread = useSyncExternalStore(answeringSource.subscribe, () => (seen === null ? 0 : repliesSince(session, seen).length));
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
  if (board.phase === "reviewing" || board.phase === "reviewed") return "Ask about the build…";
  return board.phase === "shipped" ? "Ask for more changes…" : "Ask about the mockups…";
}

/** The session's thread, the Chat tab's own, at the card's size. */
function Chat({ id, offline, thread }: { id: string; offline: boolean; thread: React.Ref<ThreadHandle> }) {
  const open = useSyncExternalStore(answeringSource.subscribe, () => answeringSource.get()?.id === id);
  const sending = useSending(id);
  const arriving = useArriving(id, answeringSource);
  const status = statusLineOf(useRow(id));
  const shown = useMemo(() => ({ id, offline }), [id, offline]);
  return (
    <div className="minichat-thread relative">
      <div className="absolute inset-0 px-3.5">
        <DrawBoundary summary="This conversation couldn’t be shown">
          {open && (
            <SessionOfThread value={shown}>
              <Thread
                ref={thread}
                source={answeringSource}
                footer={
                  (status || sending || arriving.length > 0) && (
                    <>
                      {status && <WorkingLine state={status.live ? "live" : "stalled"}>{status.words}</WorkingLine>}
                      <SentBubbles id={id} source={answeringSource} />
                      <ArrivingBubbles list={arriving} />
                    </>
                  )
                }
              />
            </SessionOfThread>
          )}
        </DrawBoundary>
      </div>
    </div>
  );
}

/** What waits on the user, over the input as in the Chat tab: the board's lines, notices, the queue and questions. */
function Rail({ id, board, offline, running, stopping }: { id: string; board: Board; offline: boolean; running: boolean; stopping: boolean }) {
  const row: ComposerRow | undefined = useRow(id);
  const night = useOvernight(id, row);
  const { card, resume, resuming } = useQueue({ id, row, source: answeringSource, run: daemonRun, offline, running, stopping });
  return (
    <ComposerRail>
      {(rowsOf(board).length > 0 || board.pins.length > 0) && (
        <RailItem label="Board">
          <Strips board={board} />
        </RailItem>
      )}
      <SessionNotices id={id} offline={offline} source={answeringSource} run={daemonRun} onResume={resuming || stopping ? undefined : resume} />
      {/* A queued message is edited in the Chat tab: this field has no files or commands to give back. */}
      <NamedQueue {...card} canEdit={false} onEdit={() => {}} />
      <SessionQuestions id={id} run={daemonRun} source={answeringSource} backend={row?.backend} images={takesImages(row?.backend, row?.model, modelScope(id, row))} night={night?.state === "asking"} />
    </ComposerRail>
  );
}

/** `active`: the board's tab is the one shown; its chat is drawn only then. */
export function Minichat({ active }: { active: boolean }) {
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
  const row = useRow(session);
  const offline = useDaemonStatus().daemon === null;
  const thread = useRef<ThreadHandle>(null);
  const { running, turning, busy, waits, stopping } = useTurn(session, row, answeringSource, useOnItsWay(session));
  const approval = useApprovalWaiting(session, answeringSource);
  const [stopError, setStopError] = useState<string | null>(null);
  useRefusal(session, "board", stopError, () => setStopError(null));
  const last = useSyncExternalStore(answeringSource.subscribe, () => {
    const at = answeringSource.get();
    return at?.id === session ? (at.items.findLast((item) => item.kind === "message" && item.role === "assistant")?.id ?? "") : null;
  });
  // Open, it has seen every reply; folded from the start, it counts from the newest then.
  useEffect(() => {
    if (last !== null && ((active && size !== "circle") || viewOf(session).seenReply === null)) setView(session, { seenReply: last });
  }, [active, size, last, session]);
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
  // The stand-in has no turn to stop.
  const anyBusy = board.agents.some((a) => a.state === "working" && !standIn(a));
  const [title, count] = header(board);
  const empty = parts.length === 0;
  const hasChip = parts.some((p) => typeof p !== "string");
  const leads = busy || waits;
  const stops = (anyBusy || leads) && empty;
  // The lead's turn, as the Chat tab's Stop, and whoever draws.
  const stop = () => {
    if (anyBusy) act(session, { verb: "stop" });
    if (!leads) return;
    setStopError(null);
    const shown = showStop(session);
    void daemonRun(["stop", session]).then((reply) => (shown(reply.ok === true), !reply.ok && setStopError(failure(reply))));
  };
  // To the lead, as typed in the Chat tab; Rust steers whoever draws an element it names, and queues it behind a turn.
  const submit = () => {
    const typed = input.current?.parts() ?? [];
    if (!typed.length || offline) return;
    const draft: Draft = { parts: typed.map((part) => (typeof part === "string" ? part : { kind: "element", frame: part.frame, selector: part.selector, label: part.name })), attachmentIds: [] };
    const cid = newId();
    input.current?.clear();
    if (answerWith(daemonRun, session, draft, (error) => takeBack(daemonRun, session, { cid, ...draft, error }))) return;
    thread.current?.sent(cid);
    void go((args) => modelSetSettled(session).then(() => daemonRun(args)), session, { cid, kind: "send", op: sendOp(session, plainText(draft.parts), cid, { parts: body(draft.parts, [], []) }), draft, at: Date.now() }, null);
  };
  const phase = board.phase;
  const shipped = phase === "shipped";
  const tall = size === "tall";
  const folded = size === "circle";
  return (
    <div ref={box} data-minichat={size} className="minichat-place pointer-events-none absolute z-30" onPointerDown={(e) => e.stopPropagation()}>
      {folded && <Circle board={board} onPress={(e) => dragFrom(session, box.current, e, () => resize("card"))} />}
      {/* Folded, the card only hides: what's typed in its field stays. */}
      <div data-size={size} data-scrolls className={cx("minichat-card pointer-events-auto glass flex-col rounded-overlay", folded ? "hidden" : "flex")}>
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
        {active && !folded && <Chat id={session} offline={offline} thread={thread} />}
        <div className="m-1.5 flex shrink-0 flex-col">
          {active && !folded && <Rail id={session} board={board} offline={offline} running={running} stopping={stopping} />}
          {active && !folded && <SessionApprovals id={session} run={daemonRun} source={answeringSource} />}
          {/* The place to type: the composer's own field, as it shows on glass. */}
          <div className={cx("min-h-10 shrink-0 cursor-text items-end gap-1.5 rounded-composer bg-fill p-1 ps-3 shadow-composer", approval ? "hidden" : "flex")} onMouseDown={(e) => e.target === e.currentTarget && (e.preventDefault(), input.current?.focus())}>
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
                  <Button size="icon-round" aria-label={stops ? "Stop all" : "Send"} data-state={stops ? "stop" : "send"} disabled={offline || (!stops && empty)} onClick={stops ? stop : submit}>
                    {stops ? <Stop className="size-icon-sm" /> : <ArrowUp />}
                  </Button>
                }
              />
              <TooltipContent>{stops ? "Stop all" : turning ? "Queue" : "Send"}</TooltipContent>
            </Tooltip>
          </div>
        </div>
      </div>
    </div>
  );
}
