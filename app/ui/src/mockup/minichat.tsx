// The minichat over the canvas and Play: the session's own composer floats as a bar, bottom centre at first, dragged
// anywhere inside the tab by its grip; a click in it opens the session's thread on the side with room. Folded, the logo.
// Its place is kept per session, on the canvas and in Play.
import { useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";

import { boardStatus, statusWorks, type BoardLevel } from "../../../shared/mockup";
import { statusWords } from "../../../shared/board";
import { Button } from "../components/button";
import { OVERLAYS } from "../components/composer/decision-parts";
import { cx } from "../components/cx";
import { TooltipIconButton } from "../components/icon-button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger, MenuRow } from "../components/menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip";
import { useRow } from "../daemon-hooks";
import { ChevronDown, Sparkle } from "../icons";
import { DragDots } from "../icons/note";
import { BrigadierMark, IntroMark } from "../onboarding/mark";
import { answeringSource } from "../session/decisions";
import { chatTitle } from "../shell/chat-tab";
import { ChatHost } from "../shell/tab-views";
import { act } from "./acts";
import { setMinichat, setView, useBoard, useSession, useView, viewOf } from "./board";
import { put } from "./engine";

export const EXPERIMENT = ["Stay in my design", "Mix in new ideas", "Surprise me"] as const;
const LEVEL_DETAIL = ["Only your components", "Your components plus new pieces in your style", "A new look"] as const;

/** Over the frames once every direction is drawn: another round, as far from the user's design as they pick. */
function NewRound() {
  const session = useSession();
  const count = useBoard((board) => {
    const dirs = board?.frames.filter((f) => f.kind === "direction") ?? [];
    const latest = Math.max(1, ...dirs.map((f) => f.round ?? 1));
    return dirs.filter((f) => Math.max(1, f.round ?? 1) === latest).length;
  });
  // Shown drawing at once; Rust draws the round at the pick, or says why not and the board goes back.
  const round = (level: BoardLevel) => act(session, { verb: "level", level }, (b) => ({ ...b, level, phase: "designing" }));
  return (
    <div className="canvas-chrome start-1/2 top-3 -translate-x-1/2 p-1" onPointerDown={(e) => e.stopPropagation()}>
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger render={<Button variant="ghost" size="sm" className="text-muted-foreground" />}>
          <Sparkle />
          New round
          <ChevronDown />
        </DropdownMenuTrigger>
        <DropdownMenuContent side="bottom" align="center" className="w-80 max-w-available p-1.5">
          <DropdownMenuLabel variant="heading" className="pt-1 pb-1 text-xs! font-medium text-placeholder">
            {count === 1 ? "One new direction, beside this" : `${count} new directions, beside these`}
          </DropdownMenuLabel>
          {EXPERIMENT.map((label, i) => (
            <DropdownMenuItem key={label} onClick={() => round(i as BoardLevel)}>
              <MenuRow twoLine title={label} detail={LEVEL_DETAIL[i]} />
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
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

/** Drags the minichat from a press on its grip, header or circle; `done` gets how far it moved, or null for a click. A
 * press in a menu the header opened reaches here through React though the menu is elsewhere on the page: that press is
 * the menu's. */
function dragFrom(el: HTMLElement | null, e: React.PointerEvent, done: (moved: { x: number; y: number } | null) => void) {
  const target = e.target as Element;
  if (!el || e.button !== 0 || !e.currentTarget.contains(target) || target.closest("button:not([data-drag]), input, [contenteditable]")) return;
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
    if (moved) done({ x: (Number(el.dataset.x) || 0) - from.at.x, y: (Number(el.dataset.y) || 0) - from.at.y });
    else if (u.type === "pointerup") done(null);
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

/** The folded minichat: Brigadier's mark in colour, waving as Home's while the board works, and how many replies came
 *  since it was open. */
function Bubble({ working, onDrag, onOpen }: { working: boolean; onDrag: (e: React.PointerEvent, done: (by: { x: number; y: number } | null) => void) => void; onOpen: () => void }) {
  const session = useSession();
  const seen = useView((view) => view.seenReply);
  const unread = useSyncExternalStore(answeringSource.subscribe, () => (seen === null ? 0 : repliesSince(session, seen).length));
  const skipClick = useRef(false);
  // Home's clock: its own from the moment it shows.
  const [clock] = useState(() => {
    const start = performance.now();
    return () => (performance.now() - start) / 1000;
  });
  const onPointerDown = (e: React.PointerEvent) =>
    onDrag(e, (by) => {
      if (!by) return;
      skipClick.current = true;
      requestAnimationFrame(() => (skipClick.current = false));
    });
  return (
    <Tooltip>
      <TooltipTrigger
        delay={300}
        render={
          <button data-drag aria-label="Open the chat" onPointerDown={onPointerDown} onClick={() => !skipClick.current && onOpen()} className="minichat-circle pointer-events-auto relative flex size-11 cursor-grab items-center justify-center rounded-full bg-background shadow-overlay">
            {/* At rest, and with reduced motion, the mark stands still in its colours. */}
            {working && !matchMedia("(prefers-reduced-motion: reduce)").matches ? (
              <IntroMark clock={clock} settled={false} loop still={false} className="size-6 overflow-visible text-foreground" />
            ) : (
              <BrigadierMark spectrum className="size-6" />
            )}
            {unread > 0 && <span className="absolute -end-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-mockup-pin px-1 text-xs leading-none font-semibold text-white tabular-nums">{unread}</span>}
          </button>
        }
      />
      <TooltipContent>Open the chat</TooltipContent>
    </Tooltip>
  );
}

/** Where the open thread goes: `below` the bar near the top edge, else above it; `room` px at most; below, `top` is the
 *  card's place that keeps the bar where it was. */
type Open = { below: boolean; room: number; top: number };

/** `active`: the board's tab is the one shown; the session's mounted chat body moves into this floating bar. */
export function Minichat({ active }: { active: boolean }) {
  const session = useSession();
  const host = useContext(ChatHost);
  const board = useBoard((b) => b);
  const row = useRow(session);
  const place = useView((view) => view.minichat);
  const playing = useView((view) => view.play !== null);
  const box = useRef<HTMLDivElement>(null);
  const bodySlot = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState<Open | null>(null);
  const size = place.size;
  const folded = size === "circle";
  const last = useSyncExternalStore(answeringSource.subscribe, () => {
    const at = answeringSource.get();
    return at?.id === session ? (at.items.findLast((item) => item.kind === "message" && item.role === "assistant")?.id ?? "") : null;
  });
  // Open, it has seen every reply; folded from the start, it counts from the newest then.
  useEffect(() => {
    if (last !== null && ((active && !folded) || viewOf(session).seenReply === null)) setView(session, { seenReply: last });
  }, [active, folded, last, session]);
  // Host the session's own mounted body while the bar is visible; folding or leaving returns it to the Chat tab.
  useLayoutEffect(() => {
    if (!active || folded || !board || !host || !bodySlot.current) return;
    return host(bodySlot.current);
  }, [active, folded, !board, host]);
  // A press on the canvas outside the chat, its menus and the canvas's controls, or Escape, closes the thread.
  useEffect(() => {
    if (!open || !active) return;
    const down = (e: PointerEvent) => {
      const at = e.target as Element;
      const el = box.current;
      if (el?.parentElement?.contains(at) && !el.contains(at) && !at.closest(".canvas-chrome")) setOpen(null);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || box.current?.closest("[inert]") || document.querySelector(OVERLAYS)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      setOpen(null);
      if (document.activeElement instanceof HTMLElement && box.current?.contains(document.activeElement)) {
        document.activeElement.blur();
      }
    };
    addEventListener("pointerdown", down, true);
    document.addEventListener("keydown", key);
    return () => {
      removeEventListener("pointerdown", down, true);
      document.removeEventListener("keydown", key);
    };
  }, [open, active]);
  // Its place written outside React, kept inside the canvas whenever it or the canvas changes size, and again when it
  // mounts afresh after the board was gone a moment. Open below, the bar's top stays where it was.
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    if (open) return void put(el, { x: place.x, y: open.below ? open.top : place.y });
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
  }, [place, size, session, !board, open]);
  // The hosted chat body is a React portal moved into `bodySlot`, so React events on it bypass this tree.
  // Listen on the real DOM node so clicking or pressing anywhere in the bar opens the thread.
  useEffect(() => {
    const slot = bodySlot.current;
    const el = box.current;
    if (!active || folded || !board || open || !slot || !el) return;
    const openUp = () => {
      const bar = (el.firstElementChild ?? el).getBoundingClientRect();
      const p = el.parentElement!.getBoundingClientRect();
      // Below, the card starts 12px over the bar (its composer's top padding) and fills down to the place's foot.
      const above = bar.bottom - p.top - 12;
      const below = p.bottom - bar.top;
      setOpen(above >= below ? { below: false, room: above, top: 0 } : { below: true, room: below, top: bar.top - p.top - 24 });
    };
    slot.addEventListener("pointerdown", openUp, true);
    slot.addEventListener("click", openUp, true);
    return () => {
      slot.removeEventListener("pointerdown", openUp, true);
      slot.removeEventListener("click", openUp, true);
    };
  }, [active, folded, !board, open]);
  if (!board) return null;
  const status = boardStatus(board);
  const moved = (by: { x: number; y: number } | null) => {
    if (!by) return;
    setMinichat(session, { x: place.x + by.x, y: place.y + by.y });
    setOpen(null);
  };
  return (
    <>
      {board.phase === "designed" && !board.picked && !playing && <NewRound />}
      <div ref={box} data-minichat={size} data-below={open?.below || undefined} className="minichat-place pointer-events-none absolute z-30" onPointerDown={(e) => e.stopPropagation()}>
        {folded && (
          <Bubble
            working={statusWorks(status)}
            onDrag={(e, done) => dragFrom(box.current, e, (by) => (done(by), moved(by)))}
            onOpen={() => setMinichat(session, { size: "card" })}
          />
        )}
        <div
          data-open={open ? "" : undefined}
          data-scrolls
          data-room={open ? Math.round(open.room) : undefined}
          className={cx("minichat-card relative flex-col overflow-clip", open && "pointer-events-auto space-tint rounded-overlay shadow-overlay", folded ? "hidden" : "flex")}
        >
          {open ? (
            <div className="flex h-9 shrink-0 cursor-grab items-center gap-1.5 ps-3.5 pe-1.5 active:cursor-grabbing" onPointerDown={(e) => dragFrom(box.current, e, moved)}>
              <span className="min-w-0 shrink truncate text-sm font-medium">{row ? chatTitle(row) : ""}</span>
              <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground tabular-nums">{statusWords(status)}</span>
              <TooltipIconButton tooltip="Fold" side="top" size="icon-sm" className="shrink-0 text-muted-foreground" onClick={() => (setOpen(null), setMinichat(session, { size: "circle" }))}>
                <ChevronDown />
              </TooltipIconButton>
            </div>
          ) : (
            <Tooltip>
              <TooltipTrigger
                delay={300}
                render={
                  <button data-drag aria-label="Move the chat" onPointerDown={(e) => dragFrom(box.current, e, moved)} className="pointer-events-auto absolute start-1.5 bottom-10 z-10 flex h-9 w-6 cursor-grab items-center justify-center rounded-full border border-border bg-card text-muted-foreground shadow-mockup-control hover:text-foreground active:cursor-grabbing">
                    <DragDots className="h-4 w-2.5" />
                  </button>
                }
              />
              <TooltipContent>Move</TooltipContent>
            </Tooltip>
          )}
          <div ref={bodySlot} className="minichat-body flex min-h-0 min-w-0 flex-1 flex-col" />
        </div>
      </div>
    </>
  );
}
