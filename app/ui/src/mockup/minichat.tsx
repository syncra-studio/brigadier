// The minichat over the canvas and Play: the session's own chat in a floating window. Three modes: the compact bar (its
// composer alone), open (its thread above that) and the bubble (the logo). Its header moves it, its edges size it, and
// only its own buttons, a double click on the header and Escape change its mode. Kept per session.
import { useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";

import { boardStatus, statusWorks } from "../../../shared/mockup";
import { statusWords } from "../../../shared/board";
import { OVERLAYS } from "../components/composer/decision-parts";
import { cx } from "../components/cx";
import { TooltipIconButton } from "../components/icon-button";
import { Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip";
import { useRow } from "../daemon-hooks";
import { ChevronDown, Minus } from "../icons";
import { DragDots } from "../icons/note";
import { BrigadierMark, IntroMark } from "../onboarding/mark";
import { answeringSource } from "../session/decisions";
import { chatTitle } from "../shell/chat-tab";
import { ChatHost } from "../shell/tab-views";
import { MINICHAT, setMinichat, setView, useBoard, useSession, useView, viewOf } from "./board";
import { put, type Rect } from "./engine";

/** The gap it keeps to the stage's edges, and to Play's toolbar. */
const PAD = 12;
/** The logo's size (size-11). */
const BUBBLE = 44;
type Room = { w: number; h: number; top: number };
const roomOf = (session: string, stage: HTMLElement): Room => ({
  w: stage.clientWidth,
  h: stage.clientHeight,
  top: PAD + (viewOf(session).play ? Number(stage.dataset.top) || 0 : 0),
});
/** The part that shows, the logo or the card, where it is now. */
function shownBox(el: HTMLElement): Rect {
  const shown = el.firstElementChild as HTMLElement;
  return { x: Number(el.dataset.x) || 0, y: Number(el.dataset.y) || 0, w: shown.offsetWidth, h: shown.offsetHeight };
}
const between = (v: number, lo: number, hi: number) => Math.round(Math.max(lo, Math.min(v, hi)));
/** `box` moved to where all of it shows. */
const inside = (box: Rect, room: Room): Rect => ({ ...box, x: between(box.x, PAD, room.w - box.w - PAD), y: between(box.y, room.top, room.h - box.h - PAD) });
/** The window's place to keep for `box`: held by its bottom edge in the stage's lower half, else by its top. */
const placeAt = (box: Rect, room: Room) => {
  const low = box.y + box.h > room.h / 2;
  return { placed: true, x: box.x, y: low ? box.y + box.h : box.y, edge: low ? ("bottom" as const) : ("top" as const) };
};

/** Puts it at its kept place and size, as far as the stage has the room now. */
function settle(session: string, el: HTMLElement) {
  const stage = el.parentElement!;
  const room = roomOf(session, stage);
  // Hidden, or in the user's hand.
  if (!room.w || stage.hasAttribute("data-dragging")) return;
  const at = viewOf(session).minichat;
  const most = room.h - room.top - PAD;
  if (at.mode !== "bubble") put(el.firstElementChild, { w: Math.min(at.w, room.w - PAD * 2), h: Math.min(at.h, most), room: most });
  const { w, h } = shownBox(el);
  const spot = !at.placed ? { x: (room.w - w) / 2, y: room.h - h } : at.mode === "bubble" ? at.bubble : { x: at.x, y: at.edge === "bottom" ? at.y - h : at.y };
  const { x, y } = inside({ ...spot, w, h }, room);
  put(el, { x, y });
}

/** The thread opens from the bar, up in the stage's lower half and down in its upper one. */
function toOpen(session: string, el: HTMLElement) {
  setMinichat(session, { mode: "open", ...(viewOf(session).minichat.placed && placeAt(shownBox(el), roomOf(session, el.parentElement!))) });
}
/** An open thread folds down to the bar, its composer staying where it is; whether it was open. */
export function toBar(session: string, stage: HTMLElement): boolean {
  const el = stage.querySelector<HTMLElement>("[data-minichat]");
  const { mode, placed } = viewOf(session).minichat;
  if (!el || mode !== "open") return false;
  const { x, y, h } = shownBox(el);
  setMinichat(session, { mode: "bar", ...(placed && { x, y: y + h, edge: "bottom" }) });
  // Its field let go, a second Escape is the canvas's or Play's.
  if (el.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
  return true;
}
/** Folds it to the logo, on its bottom edge at the corner nearest the stage's side, else in the middle. */
function toBubble(session: string, el: HTMLElement) {
  const { mode, placed } = viewOf(session).minichat;
  if (mode === "bubble") return;
  const room = roomOf(session, el.parentElement!);
  const box = shownBox(el);
  const third = Math.floor(((box.x + box.w / 2) / room.w) * 3);
  const bubble = { x: box.x + ((box.w - BUBBLE) / 2) * between(third, 0, 2), y: box.y + box.h - BUBBLE };
  setMinichat(session, { mode: "bubble", lastOpen: mode, ...(placed && { ...placeAt(box, room), bubble }) });
}
/** Follows a press from `e`'s handle: `next` says the box for how far it went, `done` gets the last one. Under 4px it's a
 *  click, and nothing moves. */
function track(session: string, el: HTMLElement, e: React.PointerEvent, next: (from: Rect, dx: number, dy: number, room: Room) => Rect, done: (box: Rect, room: Room) => void) {
  if (e.button !== 0 || !e.isPrimary) return;
  const stage = el.parentElement!;
  const room = roomOf(session, stage);
  // A played page under it would take the moves and the release: it ignores the pointer until this ends.
  stage.toggleAttribute("data-dragging", true);
  const from = shownBox(el);
  let box: Rect | null = null;
  e.currentTarget.setPointerCapture(e.pointerId);
  const move = (m: PointerEvent) => {
    const [dx, dy] = [m.clientX - e.clientX, m.clientY - e.clientY];
    if (m.pointerId !== e.pointerId || (!box && Math.hypot(dx, dy) < 4)) return;
    box = next(from, dx, dy, room);
    put(el, { x: box.x, y: box.y });
    put(el.firstElementChild, { w: box.w, h: box.h });
  };
  const up = (u: PointerEvent) => {
    if (u.pointerId !== e.pointerId) return;
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    window.removeEventListener("pointercancel", up);
    stage.toggleAttribute("data-dragging", false);
    if (box) done(box, room);
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
  window.addEventListener("pointercancel", up);
}
const dragged = (from: Rect, dx: number, dy: number, room: Room) => inside({ ...from, x: from.x + dx, y: from.y + dy }, room);

/** The open window's edges and corners, by compass; the corners last, over the edges' ends. */
const EDGES = [
  ["n", "inset-x-0 -top-1.5 h-2 cursor-ns-resize"],
  ["s", "inset-x-0 -bottom-1.5 h-2 cursor-ns-resize"],
  ["w", "inset-y-0 -left-1.5 w-2 cursor-ew-resize"],
  ["e", "inset-y-0 -right-1.5 w-2 cursor-ew-resize"],
  ["nw", "-top-1.5 -left-1.5 size-4 cursor-nwse-resize"],
  ["se", "-right-1.5 -bottom-1.5 size-4 cursor-nwse-resize"],
  ["ne", "-top-1.5 -right-1.5 size-4 cursor-nesw-resize"],
  ["sw", "-bottom-1.5 -left-1.5 size-4 cursor-nesw-resize"],
] as const;
/** The box with its `edge` side moved: the other side stays, inside the stage and the window's least and most. */
const resized = (edge: string) => (from: Rect, dx: number, dy: number, room: Room): Rect => {
  const [right, bottom] = [from.x + from.w, from.y + from.h];
  const [west, north] = [edge.includes("w"), edge.includes("n")];
  // Where the stage has less room than the least, the stage wins.
  const size = (v: number, least: number, most: number) => Math.round(Math.min(most, Math.max(least, v)));
  const w = /[ew]/.test(edge) ? size(from.w + (west ? -dx : dx), MINICHAT.minW, Math.min(MINICHAT.maxW, west ? right - PAD : room.w - PAD - from.x)) : from.w;
  const h = /[ns]/.test(edge) ? size(from.h + (north ? -dy : dy), MINICHAT.minH, north ? bottom - room.top : room.h - PAD - from.y) : from.h;
  return { x: west ? right - w : from.x, y: north ? bottom - h : from.y, w, h };
};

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

/** How many replies came since its thread was last open. */
function useUnread() {
  const session = useSession();
  const seen = useView((view) => view.seenReply);
  return useSyncExternalStore(answeringSource.subscribe, () => (seen === null ? 0 : repliesSince(session, seen).length));
}
const Unread = ({ count, className }: { count: number; className?: string }) => (
  <span className={cx("flex h-4 min-w-4 items-center justify-center rounded-full bg-mockup-pin px-1 text-xs leading-none font-semibold text-white tabular-nums", className)}>{count}</span>
);

/** The folded minichat: Brigadier's mark in colour, waving as Home's while the board works, and the unread replies. */
function Bubble({ working, unread, onDrag, onOpen }: { working: boolean; unread: number; onDrag: (e: React.PointerEvent, done: () => void) => void; onOpen: () => void }) {
  const skipClick = useRef(false);
  // Home's clock: its own from the moment it shows.
  const [clock] = useState(() => {
    const start = performance.now();
    return () => (performance.now() - start) / 1000;
  });
  const onPointerDown = (e: React.PointerEvent) =>
    onDrag(e, () => {
      skipClick.current = true;
      requestAnimationFrame(() => (skipClick.current = false));
    });
  return (
    <Tooltip>
      <TooltipTrigger
        delay={300}
        render={
          <button aria-label="Open the chat" onPointerDown={onPointerDown} onClick={() => !skipClick.current && onOpen()} className="minichat-circle relative flex size-11 cursor-grab items-center justify-center rounded-full bg-background shadow-overlay">
            {/* At rest, and with reduced motion, the mark stands still in its colours. */}
            {working && !matchMedia("(prefers-reduced-motion: reduce)").matches ? (
              <IntroMark clock={clock} settled={false} loop still={false} className="size-6 overflow-visible text-foreground" />
            ) : (
              <BrigadierMark spectrum className="size-6" />
            )}
            {unread > 0 && <Unread count={unread} className="absolute -end-1 -top-1" />}
          </button>
        }
      />
      <TooltipContent>Open the chat</TooltipContent>
    </Tooltip>
  );
}

/** `active`: the board's tab is the one shown; the session's mounted chat body moves into this floating window. */
export function Minichat({ active }: { active: boolean }) {
  const session = useSession();
  const host = useContext(ChatHost);
  const board = useBoard((b) => b);
  const row = useRow(session);
  const place = useView((view) => view.minichat);
  const playing = useView((view) => view.play !== null);
  const unread = useUnread();
  const box = useRef<HTMLDivElement>(null);
  const bodySlot = useRef<HTMLDivElement>(null);
  const { mode } = place;
  const open = mode === "open";
  const folded = mode === "bubble";
  const last = useSyncExternalStore(answeringSource.subscribe, () => {
    const at = answeringSource.get();
    return at?.id === session ? (at.items.findLast((item) => item.kind === "message" && item.role === "assistant")?.id ?? "") : null;
  });
  // Only an open thread has seen every reply; a bar or the logo from the start counts from the newest then.
  useEffect(() => {
    if (last !== null && ((active && open) || viewOf(session).seenReply === null)) setView(session, { seenReply: last });
  }, [active, open, last, session]);
  // Host the session's own mounted body while the window shows; folding or leaving returns it to the Chat tab.
  useLayoutEffect(() => {
    if (!active || folded || !board || !host || !bodySlot.current) return;
    return host(bodySlot.current);
  }, [active, folded, !board, host]);
  // Escape folds the open thread, from inside it, or from anywhere in Play. Heard on the body: after the field's own
  // Escape, before Stop's and Play's.
  useEffect(() => {
    if (!open || !active) return;
    const key = (e: KeyboardEvent) => {
      const el = box.current;
      if (e.key !== "Escape" || e.defaultPrevented || !el || el.closest("[inert]") || document.querySelector(OVERLAYS)) return;
      if (!playing && !el.contains(e.target as Node) && !el.contains(document.activeElement)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      toBar(session, el.parentElement!);
    };
    document.body.addEventListener("keydown", key);
    return () => document.body.removeEventListener("keydown", key);
  }, [open, active, playing, session]);
  // Its place is written outside React, and again whenever it, the stage or Play's toolbar changes size.
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const keep = () => settle(session, el);
    keep();
    const sized = new ResizeObserver(keep);
    sized.observe(el.firstElementChild!);
    sized.observe(el.parentElement!);
    const toolbar = new MutationObserver(keep);
    toolbar.observe(el.parentElement!, { attributeFilter: ["data-top"] });
    return () => (sized.disconnect(), toolbar.disconnect());
  }, [active, place, playing, session, !board]);
  if (!board) return null;
  const status = boardStatus(board);
  const toggle = () => (open ? toBar(session, box.current!.parentElement!) : toOpen(session, box.current!));
  const offButtons = (e: React.MouseEvent) => !(e.target as Element).closest("button");
  return (
    <div ref={box} data-minichat={mode} className="minichat-place z-30">
      {folded && (
        <Bubble
          working={statusWorks(status)}
          unread={unread}
          onDrag={(e, done) =>
            track(session, box.current!, e, dragged, (at, room) => {
              done();
              // The window goes with it, to open on the same side of it as it folds.
              const third = between(Math.floor(((at.x + at.w / 2) / room.w) * 3), 0, 2);
              setMinichat(session, { placed: true, bubble: { x: at.x, y: at.y }, x: at.x - ((place.w - at.w) / 2) * third, y: at.y + at.h, edge: "bottom" });
            })
          }
          onOpen={() => setMinichat(session, { mode: unread > 0 ? "open" : place.lastOpen })}
        />
      )}
      {/* The bar cuts nothing off: its field's menus open past it, into the stage. */}
      <div data-open={open ? "" : undefined} className={cx("minichat-card flex-col rounded-overlay border border-border bg-card shadow-overlay", folded ? "hidden" : "flex", open && "overflow-clip")}>
        <div
          className={cx("flex shrink-0 cursor-grab items-center gap-1.5 ps-3 pe-1.5 text-xs text-muted-foreground select-none active:cursor-grabbing", open ? "h-9 border-b border-border" : "h-8")}
          // The field keeps the keyboard as the window is moved, opened or folded.
          onMouseDown={(e) => e.preventDefault()}
          onPointerDown={(e) => offButtons(e) && track(session, box.current!, e, dragged, (at, room) => setMinichat(session, placeAt(at, room)))}
          onDoubleClick={(e) => offButtons(e) && toggle()}
        >
          <DragDots className="h-3 w-2 shrink-0 text-faint-foreground" />
          <span className="min-w-0 truncate text-sm font-medium text-foreground">{row ? chatTitle(row) : ""}</span>
          <span aria-hidden>·</span>
          <span className="max-w-1/2 shrink-0 truncate tabular-nums">{statusWords(status)}</span>
          <div className="ms-auto flex shrink-0 items-center gap-0.5">
            <TooltipIconButton tooltip={open ? "Compact bar" : "Show thread"} side="top" size={!open && unread > 0 ? "xs" : "icon-sm"} className="text-muted-foreground" onClick={toggle}>
              {!open && unread > 0 && <Unread count={unread} />}
              <ChevronDown className={cx(!open && "rotate-180")} />
            </TooltipIconButton>
            <TooltipIconButton tooltip="Minimize" side="top" size="icon-sm" className="text-muted-foreground" onClick={() => toBubble(session, box.current!)}>
              <Minus />
            </TooltipIconButton>
          </div>
        </div>
        <div ref={bodySlot} className="flex min-h-0 min-w-0 flex-1 flex-col" />
      </div>
      {open &&
        EDGES.map(([edge, className]) => (
          <div
            key={edge}
            aria-hidden
            className={cx("absolute", className)}
            onMouseDown={(e) => e.preventDefault()}
            onPointerDown={(e) =>
              track(session, box.current!, e, resized(edge), (at, room) => setMinichat(session, { ...placeAt(at, room), ...(/[ew]/.test(edge) && { w: at.w }), ...(/[ns]/.test(edge) && { h: at.h }) }))
            }
          />
        ))}
    </div>
  );
}
