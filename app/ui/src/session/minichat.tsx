// The minichat: the chat as one piece at the foot of a tab, over the designs, a note or a web page. Pulled up it's more:
// a line, the message box, the whole chat; pushed down it's less, till only its edge is left. Sideways it slides along.
import { createContext, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode, type Ref, useEffect, useLayoutEffect, useRef, useState } from "react";

import { inField } from "../components/composer/decision-parts";
import { cx } from "../components/cx";
import { TooltipIconButton } from "../components/icon-button";
import { ChevronDown, SidebarSpinner } from "../icons";
import { ChevronUp } from "../icons/thread";
import { keepFocus } from "../mockup/over";
import type { Source } from "../thread/thread";
import { answeringSource } from "./decisions";
import { type Over, type Size, SIZES, sizeMinichat, slideMinichat, useMinichatPlace } from "./minichat-place";
import { useMinichatWords } from "./minichat-words";

/** Whether a composer is in a note's minichat, which has room for less. */
export const MiniChatContext = createContext(false);

// An empty listbox is Lexical's closed typeahead anchor on a note page, never an open menu.
const MINI_OVERLAYS = "[role=dialog], [role=menu], [role=listbox]:not(:empty), [data-slot=composer-menu]";
const FIELD = "[data-slot=composer-field] [contenteditable]";

const LINE = 48;
const GAP = 12;
const WIDE = 672;
/** The whole chat's height till it's pulled to another. */
const TALL = 560;
const SLOP = 4;
/** How far a pull goes aside before it slides too, and a slide up before it grows. */
const STRAY = 40;
/** This near the middle or an end, it goes there. */
const NEAR = 36;
/** As --duration-fold, and a frame. */
const MOVE_MS = 320;
const clamp = (value: number, least: number, most: number) => Math.max(least, Math.min(value, most));
const past = (by: number, free: number) => Math.sign(by) * Math.max(0, Math.abs(by) - free);
const sizeBy = (from: Size, by: number, least = 0) => SIZES[clamp(SIZES.indexOf(from) + by, least, 3)]!;

type Props = {
  over: Over;
  session?: string;
  source?: Source;
  active: boolean;
  bodyRef?: Ref<HTMLDivElement>;
  /** On its strip, before what's new and after it. */
  tools?: ReactNode;
  end?: ReactNode;
  /** Kept free at its end, for the canvas's zoom. */
  keep?: number;
  /** What the tab itself has to say on the strip. */
  news?: string;
  /** On the strip before any reply. */
  empty?: string;
  ignoreOutsideField?: boolean;
  /** Escape with nothing left to step back from: whether it was taken. */
  onEscape?: () => boolean;
  children?: ReactNode;
};

export function MiniChat({ over, session, source = answeringSource, active, bodyRef, tools, end, keep: kept = 0, news, empty = "Do anything", ignoreOutsideField = true, onEscape, children }: Props) {
  const { at, sizes } = useMinichatPlace();
  const size = sizes[over];
  const { words, sign } = useMinichatWords({ session, source, size, active, news, empty });
  const tab = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState({ w: 0, h: 0 });
  const [box, setBox] = useState(96);
  const [tall, setTall] = useState(TALL);
  const [held, setHeld] = useState<{ h: number; x: number } | null>(null);
  const dragged = useRef(false);

  useLayoutEffect(() => {
    let field: HTMLElement | null = null;
    const look = () => {
      // A tab out of sight has no size: it keeps the one it had.
      if (tab.current?.clientWidth) setRoom({ w: tab.current.clientWidth, h: tab.current.clientHeight });
      if (field?.offsetHeight) setBox(field.offsetHeight);
    };
    const sizes = new ResizeObserver(look);
    // The chat comes in after this, and can be another one later.
    const find = () => {
      const now = body.current?.querySelector<HTMLElement>("[data-slot=composer]")?.parentElement ?? null;
      if (now === field) return;
      if (field) sizes.unobserve(field);
      field = now;
      if (field) sizes.observe(field);
    };
    const comes = new MutationObserver(find);
    comes.observe(body.current!, { childList: true, subtree: true });
    sizes.observe(tab.current!);
    find();
    look();
    return () => (sizes.disconnect(), comes.disconnect());
  }, []);

  // On a narrow tab there's no zoom to keep clear of.
  const keep = room.w < 640 ? 0 : kept;
  const top = Math.max(0, room.h - GAP * 2);
  const write = Math.min(LINE + box, top);
  const heightOf = { away: 0, line: LINE, write, chat: clamp(tall, Math.min(write + 140, top), top) };
  const wide = clamp(room.w - GAP * 2 - keep, 0, WIDE);
  const last = Math.max(GAP, room.w - GAP - keep - wide);
  const middle = clamp((room.w - wide) / 2, GAP, last);
  const standing = at < 0 ? middle + (middle - GAP) * at : middle + (last - middle) * at;
  const h = held?.h ?? heightOf[size];
  const x = held?.x ?? standing;
  const drawn = room.w > 0;

  // It eases only as it's pulled, slid or let go, never as its tab or its field changes size.
  const stand = `${over} ${size} ${at} ${tall} ${held !== null}`;
  const [stood, setStood] = useState(stand);
  const [moving, setMoving] = useState(false);
  if (stood !== stand) {
    setStood(stand);
    setMoving(true);
  }
  useEffect(() => {
    if (!moving) return;
    const timer = setTimeout(() => setMoving(false), MOVE_MS);
    return () => clearTimeout(timer);
  }, [moving, stand]);

  const go = (next: Size) => {
    sizeMinichat(over, next);
    // The keyboard goes along: to the field once it can take it, else to the tab.
    if (next === "write" || next === "chat") requestAnimationFrame(() => card.current?.querySelector<HTMLElement>(FIELD)?.focus({ preventScroll: true }));
    else if (body.current?.contains(document.activeElement) || next === "away") tab.current?.parentElement?.closest<HTMLElement>("[tabindex]")?.focus({ preventScroll: true });
  };
  const step = (by: 1 | -1) => go(sizeBy(size, by));

  const drag = (event: ReactPointerEvent<HTMLElement>) => {
    dragged.current = false;
    // A menu opened from the strip is drawn outside it, but its presses still come here.
    if (event.button !== 0 || !event.currentTarget.contains(event.target as Node)) return;
    // Held from the press on, by what was pressed so its click stays: a live design under the pointer never takes it.
    const el = (event.target as Element).closest<HTMLElement>("button") ?? event.currentTarget;
    const { clientX, clientY, pointerId } = event;
    el.setPointerCapture(pointerId);
    const from = { h, x };
    let axis: "x" | "y" | null = null;
    let now = from;
    let speed = 0;
    let lastY = clientY;
    let lastT = performance.now();
    const move = (to: PointerEvent) => {
      if (to.pointerId !== pointerId) return;
      const dx = to.clientX - clientX;
      const dy = to.clientY - clientY;
      if (!axis) {
        if (Math.hypot(dx, dy) < SLOP) return;
        axis = Math.abs(dx) > Math.abs(dy) ? "x" : "y";
        dragged.current = true;
      }
      const t = performance.now();
      if (t > lastT) {
        speed = speed * 0.5 + ((lastY - to.clientY) / (t - lastT)) * 0.5;
        lastY = to.clientY;
        lastT = t;
      }
      now = { h: clamp(from.h - (axis === "y" ? dy : past(dy, STRAY)), 0, top), x: clamp(from.x + (axis === "x" ? dx : past(dx, STRAY)), GAP, last) };
      setHeld(now);
    };
    const drop = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("lostpointercapture", drop);
      setHeld(null);
      if (!axis) return;
      const to = Math.abs(now.x - middle) < NEAR ? middle : now.x - GAP < NEAR ? GAP : last - now.x < NEAR ? last : now.x;
      if (now.x !== from.x) slideMinichat(to < middle ? (to - middle) / (middle - GAP) : to > middle ? (to - middle) / (last - middle) : 0);
      if (now.h === from.h) return;
      // Let go on the move, it goes on that way.
      const aim = now.h + (performance.now() - lastT < 60 ? speed * 140 : 0);
      const sizeAt = (height: number) => (height < LINE * 0.6 ? 0 : height < (LINE + write) / 2 ? 1 : height < write + 80 ? 2 : 3);
      // One size on at most, so a quick push never hides it by accident.
      const near = sizeAt(now.h);
      const next = SIZES[clamp(sizeAt(aim), near - 1, near + 1)]!;
      if (next === "chat") setTall(clamp(near === 3 ? now.h : TALL, Math.min(write + 140, top), top));
      go(next);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("lostpointercapture", drop);
  };

  const latest = useRef({ size, go, onEscape, ignoreOutsideField });
  latest.current = { size, go, onEscape, ignoreOutsideField };
  // Heard on the body: after the field's own Escape, before Stop's, which gets it once there's no step back left.
  useEffect(() => {
    if (!active) return;
    const key = (event: globalThis.KeyboardEvent) => {
      const page = tab.current?.closest("[role=tabpanel], [data-slot=browser-chat]");
      const target = event.target as Element;
      if (event.key !== "Escape" || event.defaultPrevented || !page || page.closest("[inert]") || document.querySelector(MINI_OVERLAYS)) return;
      if ((target !== document.body && !page.contains(target)) || target.closest("[data-slot=action-card]")) return;
      const now = latest.current;
      if (now.ignoreOutsideField && !target.closest("[data-minichat]") && inField(target)) return;
      if (now.size === "chat" || now.size === "write") now.go(sizeBy(now.size, -1));
      else if (!now.onEscape?.()) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    document.body.addEventListener("keydown", key);
    return () => document.body.removeEventListener("keydown", key);
  }, [active]);

  const arrows = (event: KeyboardEvent) => {
    if (event.key === "ArrowUp" || event.key === "ArrowDown") sizeMinichat(over, sizeBy(size, event.key === "ArrowUp" ? 1 : -1, 1));
    else if (event.key === "ArrowLeft" || event.key === "ArrowRight") slideMinichat(clamp(Math.round(at + (event.key === "ArrowRight" ? 1 : -1)), -1, 1));
    else return;
    event.preventDefault();
    event.stopPropagation();
  };

  const away = size === "away" && !held;
  const less = { chat: "Only the message box", write: "Only a line", line: "Hide", away: "Hide" }[size];
  const more = { chat: "Whole chat", write: "Whole chat", line: "Write", away: "Write" }[size];
  return (
    <div ref={tab} className={cx("absolute inset-0 z-30 overflow-clip", held ? "pointer-events-auto" : "pointer-events-none")}>
      <div
        ref={card}
        data-minichat=""
        data-size={size}
        data-held={held ? "" : undefined}
        data-moving={held || moving ? "" : undefined}
        data-drawn={drawn ? "" : undefined}
        data-w={wide}
        data-h={Math.max(h, LINE)}
        data-x={x}
        data-down={(Math.max(0, LINE - h) * (LINE + GAP + 8)) / LINE}
        inert={away}
        className="minichat pointer-events-auto text-sm"
      >
        <div
          className="minichat-strip"
          onPointerDown={drag}
          onClickCapture={(event) => {
            if (!dragged.current || event.detail === 0) return;
            event.preventDefault();
            event.stopPropagation();
          }}
          onDoubleClick={(event) => event.currentTarget.contains(event.target as Node) && !(event.target as Element).closest("button:not(.minichat-grip)") && slideMinichat(0)}
        >
          <button type="button" className="minichat-grip" aria-label="Pull the chat up or down, or slide it. The arrow keys do it too" onKeyDown={arrows} onClick={() => (size === "chat" ? go("line") : step(1))} />
          {tools}
          <button type="button" onMouseDown={keepFocus} tabIndex={size === "chat" ? -1 : undefined} onClick={() => size !== "chat" && step(1)} data-short={end ? "" : undefined} className="minichat-words flex h-full min-w-0 flex-1 items-center gap-2 px-2.5 text-start outline-none focus-visible:focus-ring">
            {words}
          </button>
          {end}
          <span className="flex shrink-0 items-center ps-1">
            <TooltipIconButton tooltip={less} shortcut={size === "chat" || size === "write" ? "Esc" : undefined} side="top" size="icon-round" className="size-7! text-muted-foreground" onMouseDown={keepFocus} onClick={() => step(-1)}><ChevronDown /></TooltipIconButton>
            <TooltipIconButton tooltip={more} side="top" size="icon-round" className="size-7! text-muted-foreground" onMouseDown={keepFocus} disabled={size === "chat"} onClick={() => step(1)}><ChevronUp /></TooltipIconButton>
          </span>
        </div>
        <div className="minichat-body" data-box={box} inert={size === "line" && !held}>
          <div ref={body} className="flex min-h-0 flex-1 flex-col">
            <div ref={bodyRef} className="contents">{children}</div>
          </div>
        </div>
      </div>
      <button
        type="button"
        data-minichat=""
        data-on={drawn && away ? "" : undefined}
        data-held={size === "away" && held ? "" : undefined}
        data-sign={sign?.kind}
        data-x={x + wide / 2}
        aria-label={sign ? `Bring the chat back: ${sign.words}` : "Bring the chat back"}
        className="minichat-edge pointer-events-auto"
        onPointerDown={drag}
        onClick={(event) => (dragged.current && event.detail > 0) || sizeMinichat(over, "line")}
      >
        {sign?.kind === "working" ? <SidebarSpinner className="size-icon-xs motion-safe:animate-row-spin" /> : sign && <span aria-hidden className={cx("size-1.5 rounded-capsule", sign.kind === "needs" ? "bg-warning" : "bg-link")} />}
        {sign?.words}
      </button>
    </div>
  );
}
