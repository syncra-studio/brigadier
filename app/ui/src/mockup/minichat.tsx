// The minichat over the canvas and Play: the session's own mounted chat in a bubble, a card or a tall panel, dragged
// anywhere inside the tab by its header or as the bubble. One size and place, kept per session, on the canvas and in Play.
import { useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";

import { boardStatus, statusWorks, type BoardLevel } from "../../../shared/mockup";
import { statusWords } from "../../../shared/board";
import { ComposerPill } from "../components/composer/composer";
import { cx } from "../components/cx";
import { TooltipIconButton } from "../components/icon-button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger, MenuRow } from "../components/menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip";
import { useRow } from "../daemon-hooks";
import { Check, ChevronDown, Expand } from "../icons";
import { BrigadierMark, IntroMark } from "../onboarding/mark";
import { answeringSource } from "../session/decisions";
import { chatTitle } from "../shell/chat-tab";
import { ChatHost } from "../shell/tab-views";
import { act } from "./acts";
import { setMinichat, setView, useBoard, useSession, useView, viewOf, type MinichatSize } from "./board";
import { put } from "./engine";

export const EXPERIMENT = ["Stay in my design", "Mix in new ideas", "Surprise me"] as const;
const LEVEL_DETAIL = ["Only your components", "Your components plus new pieces in your style", "A new look"] as const;

/** How far the designers may stray: a quiet pill in the minichat header that opens the app's menu. The lead asks it
 * with the first round; here it shows only between rounds, never over a designer mid-drawing. */
function ExperimentMenu({ level }: { level: BoardLevel }) {
  const session = useSession();
  // Shown picked at once; Rust redraws each direction at it, or says why not and the pick goes back.
  const pick = (next: BoardLevel) => next !== level && act(session, { verb: "level", level: next }, (b) => ({ ...b, level: next, phase: "designing" }));
  return (
    <DropdownMenu modal={false}>
      <Tooltip>
        <TooltipTrigger
          delay={300}
          render={
            <DropdownMenuTrigger render={<ComposerPill shrinks aria-label={`Experiment: ${EXPERIMENT[level]}`} className="max-w-44" />}>
              <span className="truncate">{EXPERIMENT[level]}</span>
              <ChevronDown />
            </DropdownMenuTrigger>
          }
        />
        <TooltipContent>How far the designers stray from your design</TooltipContent>
      </Tooltip>
      <DropdownMenuContent side="bottom" align="end" className="w-80 max-w-available p-1.5">
        <DropdownMenuLabel variant="heading" className="pt-1 pb-1 text-xs! font-medium text-placeholder">
          How far the designers stray
        </DropdownMenuLabel>
        <DropdownMenuRadioGroup value={String(level)} onValueChange={(v) => pick(Number(v) as BoardLevel)}>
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

/** Drags the minichat from a press on its header or circle; a press that doesn't move is a click. A press in a menu
 * the header opened reaches here through React though the menu is elsewhere on the page: that press is the menu's. */
function dragFrom(session: string, el: HTMLElement | null, e: React.PointerEvent, click?: () => void) {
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

/** The folded minichat: Brigadier's mark in colour, waving as Home's while the board works, and how many replies came
 *  since it was open. */
function Bubble({ working, onPress }: { working: boolean; onPress: (e: React.PointerEvent) => void }) {
  const session = useSession();
  const seen = useView((view) => view.seenReply);
  const unread = useSyncExternalStore(answeringSource.subscribe, () => (seen === null ? 0 : repliesSince(session, seen).length));
  // Home's clock: its own from the moment it shows.
  const [clock] = useState(() => {
    const start = performance.now();
    return () => (performance.now() - start) / 1000;
  });
  return (
    <Tooltip>
      <TooltipTrigger
        delay={300}
        render={
          <button data-drag aria-label="Open the chat" onPointerDown={onPress} className="minichat-circle pointer-events-auto relative flex size-11 cursor-grab items-center justify-center rounded-full bg-background shadow-overlay">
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

/** `active`: the board's tab is the one shown; when open, the session's mounted chat body moves into this floating card. */
export function Minichat({ active }: { active: boolean }) {
  const session = useSession();
  const host = useContext(ChatHost);
  const board = useBoard((b) => b);
  const row = useRow(session);
  const place = useView((view) => view.minichat);
  const box = useRef<HTMLDivElement>(null);
  const bodySlot = useRef<HTMLDivElement>(null);
  const size = place.size;
  const resize = (next: MinichatSize) => setMinichat(session, { size: next });
  const folded = size === "circle";
  const last = useSyncExternalStore(answeringSource.subscribe, () => {
    const at = answeringSource.get();
    return at?.id === session ? (at.items.findLast((item) => item.kind === "message" && item.role === "assistant")?.id ?? "") : null;
  });
  // Open, it has seen every reply; folded from the start, it counts from the newest then.
  useEffect(() => {
    if (last !== null && ((active && !folded) || viewOf(session).seenReply === null)) setView(session, { seenReply: last });
  }, [active, folded, last, session]);
  // Host the session's own mounted body while the floating card is visible; folding or leaving returns it to the Chat tab.
  useLayoutEffect(() => {
    if (!active || folded || !board || !host || !bodySlot.current) return;
    return host(bodySlot.current);
  }, [active, folded, !board, host]);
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
  const tall = size === "tall";
  const status = boardStatus(board);
  return (
    <div ref={box} data-minichat={size} className="minichat-place pointer-events-none absolute z-30" onPointerDown={(e) => e.stopPropagation()}>
      {folded && <Bubble working={statusWorks(status)} onPress={(e) => dragFrom(session, box.current, e, () => resize("card"))} />}
      <div data-size={size} data-scrolls className={cx("minichat-card pointer-events-auto space-tint flex-col overflow-clip rounded-overlay shadow-overlay", folded ? "hidden" : "flex")}>
        <div className="flex h-9 shrink-0 cursor-grab items-center gap-1.5 ps-3.5 pe-1.5 active:cursor-grabbing" onPointerDown={(e) => dragFrom(session, box.current, e)}>
          <span className="min-w-0 shrink truncate text-sm font-medium">{row ? chatTitle(row) : ""}</span>
          <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground tabular-nums">{statusWords(status)}</span>
          <div className="flex min-w-0 shrink items-center gap-1">
            {board.phase === "designed" && <ExperimentMenu level={board.level} />}
            <TooltipIconButton tooltip={tall ? "Smaller" : "Taller"} side="top" size="icon-sm" className="shrink-0 text-muted-foreground" onClick={() => resize(tall ? "card" : "tall")}>
              <Expand />
            </TooltipIconButton>
            <TooltipIconButton tooltip="Fold" side="top" size="icon-sm" className="shrink-0 text-muted-foreground" onClick={() => resize("circle")}>
              <ChevronDown />
            </TooltipIconButton>
          </div>
        </div>
        <div ref={bodySlot} className="minichat-body flex min-h-0 min-w-0 flex-1 flex-col" />
      </div>
    </div>
  );
}
