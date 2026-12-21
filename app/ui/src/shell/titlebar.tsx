import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";

import { guestPage } from "../browser/layer";
import { peek } from "../browser/peek";
import { TooltipIconButton } from "../components/icon-button";
import { useSidebar } from "../components/sidebar";
import { TitlebarTips } from "../components/tooltip";
import { ArrowLeft, ArrowRight, ChevronLeft, ChevronRight, MagnifyingGlassSearch, Minus, Sidebar, SidebarFloatingLeft, X } from "../icons";
import { newChat } from "../home/start";
import { openSearch } from "../palette/palette";
import { notesPageOf } from "../notes/route";
import { scheduledPageOf } from "../scheduled/route";
import { keysOf, matches } from "../shortcuts";
import type { SessionRow } from "../sidebar/words";
import { canStep, stepHistory, stepTo, trailBlocked, useTrail } from "./history";

const MOUSE_BACK = 3;
const MOUSE_FORWARD = 4;
// Windows may send a mouse's side button twice, as the press and as an app command (which a keyboard's Back and Forward
// keys send too, as on Linux): the other kind in the same direction within this long is the same press, dropped once.
const TWIN_MS = 300;
let lastPress: { from: "mouse" | "app"; side: -1 | 1; at: number } | null = null;
// An empty listbox is no menu: a note's editor keeps one, Lexical's typeahead anchor, while its / menu is shut [D291]. A
// page's sheet (Notes', Scheduled's) is the page, but over the tabs, so it blocks theirs.
const MENUS = '[role="alertdialog"], [role="menu"], [role="listbox"]:not(:empty)';
export const blocked = (but = "[data-page]") => document.querySelector(`[role="dialog"]:not(${but}), ${MENUS}`) !== null;
export const tabsBlocked = () => document.querySelector(`[role="dialog"], ${MENUS}`) !== null;

// Swiping Back and Forward [D3110]: this much sideways travel goes, on lift; short of it, or back under it, nothing does.
const HISTORY_SWIPE_PT = 75;
// A scroll's first points say what it is, once: a swipe only when at most this steep, else a scroll to its end. A swipe is
// off once it goes more up or down than across.
const SWIPE_STARTS_PT = 10;
const STARTS_STEEP = 0.5;
const OFF_STEEP = 1;
// Its arrow shrinks away this long, gone or not (swipe-round's data-gone).
const GONE_MS = 200;
const PHASE_BEGAN = 1;
const PHASE_CHANGED = 4;
const PHASE_ENDED = 8;
const PHASE_CANCELLED = 16;
/** Where the app's own swipe goes: the main area, and a sheet over it (Notes, Scheduled, Settings, Extensions). */
const SWIPED = ".content-card, [data-sheet]";
/** What a two finger scroll moves every way itself, or has its own swipe: a web page, the tab strip, the Mockups canvas, a device's screen. */
const MOVES = 'webview, .brigadier-agent-frame, .session-tab-list, .board-stage, [data-pane="device"]';
/** What's under the pointer inside `top`'s shadow root, where a diff's code scrolls, or `top`. */
function within(top: Element, x: number, y: number): Element {
  const inner = top.shadowRoot?.elementFromPoint(x, y);
  return inner && inner !== top ? within(inner, x, y) : top;
}
/** The element whose shadow root `at` is in. */
const hostOf = (at: Element): Element | null => {
  const root = at.getRootNode();
  return root instanceof ShadowRoot ? root.host : null;
};
/** Whether something under the pointer scrolls sideways itself towards `dx`'s side: a code block, a table, the tab strip, the board. */
function scrollsSideways(from: Element, dx: number): boolean {
  for (let at: Element | null = from; at; at = at.parentElement ?? hostOf(at)) {
    const { overflowX } = getComputedStyle(at);
    if ((overflowX === "auto" || overflowX === "scroll") && (dx < 0 ? at.scrollLeft > 0 : at.scrollLeft + at.clientWidth < at.scrollWidth - 1)) return true;
  }
  return false;
}

/** The traffic lights' x on the titlebar row, the same in every sidebar mode [D34 D48]. */
const LIGHTS_X = 16;

/**
 * Back and Forward right after the traffic lights by their buttons, keys, mouse buttons and menu items, then the sidebar
 * toggle, on every page with the sidebar shown or hidden, and Search after them while it's hidden; the pair walks the
 * one trail of all the app shows (history.ts) [D926 D265 D297]. The toggle shows or hides the sidebar [D67].
 */
export function TitlebarNav({ hash, rows }: { hash: string; rows: SessionRow[] | undefined }) {
  const { open, toggleSidebar } = useSidebar();
  useEffect(() => window.brigadier?.trafficLights?.(LIGHTS_X), []);
  useTrail(hash, rows);
  // Notes and Scheduled have no session tabs: ⌘T starts a chat, ⌃Tab and ⌃⇧Tab step through the sessions visited,
  // and ⌘W leaves the page for the place before it, or Home.
  const tabless = notesPageOf(hash) !== null || scheduledPageOf(hash) !== null;
  const toSession = (side: -1 | 1) => stepTo(side, (to) => to.startsWith("#thread/"));
  const leave = () => {
    if (!stepTo(-1, (to) => to.split("/")[0] !== hash.split("/")[0])) window.location.hash = "";
  };
  const press = (from: "mouse" | "app", side: -1 | 1) => {
    const twin = lastPress && lastPress.from !== from && lastPress.side === side && performance.now() - lastPress.at < TWIN_MS;
    lastPress = twin ? null : { from, side, at: performance.now() };
    if (!twin) stepHistory(side);
  };
  // Swiping's arrow at the chat's edge, driven from here, not React state, so it tracks the fingers 1:1.
  const arrow = useRef<HTMLDivElement>(null);
  // The listeners below are added once, so a lift is never missed; they read the latest render here.
  const latest = useRef({ press, toggleSidebar, tabless, toSession, leave });
  latest.current = { press, toggleSidebar, tabless, toSession, leave };
  useEffect(() => {
    const press = (from: "mouse" | "app", side: -1 | 1) => latest.current.press(from, side);
    const el = arrow.current!;
    let shown = false;
    let rest: ReturnType<typeof setTimeout> | undefined;
    const hide = () => {
      clearTimeout(rest);
      shown = false;
      delete el.dataset.gone;
      el.removeAttribute("data-armed");
      el.dataset.swipe = "0";
    };
    // From the left edge of what's swiped for Back, its right for Forward, halfway down it; measured once, as it starts. A
    // tap says it would go now; none as it goes back under.
    const show = (side: -1 | 1, progress: number, over: Element) => {
      const name = side < 0 ? "back" : "forward";
      if (!shown || el.dataset.side !== name) {
        const pane = over.getBoundingClientRect();
        hide();
        el.dataset.side = name;
        el.dataset.x = `${side < 0 ? pane.left : pane.right}px`;
        el.dataset.y = `${pane.top + pane.height / 2}px`;
        shown = true;
      }
      if (progress >= 1 && !el.hasAttribute("data-armed")) window.brigadier?.haptic("level");
      el.toggleAttribute("data-armed", progress >= 1);
      el.dataset.swipe = String(progress);
    };
    // Let go or turned off, gone or not: it shrinks away where it is.
    const release = () => {
      if (!shown) return;
      shown = false;
      el.dataset.gone = "";
      clearTimeout(rest);
      rest = setTimeout(hide, GONE_MS);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      const delta = matches(event, "back") ? -1 : matches(event, "forward") ? 1 : 0;
      if (event.defaultPrevented) return;
      const { tabless, toSession } = latest.current;
      let run: (() => void) | undefined;
      if (delta !== 0) run = () => stepHistory(delta);
      else if (tabless && !blocked()) {
        if (matches(event, "new-tab")) run = newChat;
        // Ctrl+Tab, as the tab to the right, goes to the session last visited; Ctrl+Shift+Tab forward again.
        else if (matches(event, "next-tab")) run = () => toSession(-1);
        else if (matches(event, "previous-tab")) run = () => toSession(1);
      }
      if (!run) return;
      event.preventDefault();
      run();
    };
    const onMouse = (event: MouseEvent) => {
      if (event.button !== MOUSE_BACK && event.button !== MOUSE_FORWARD) return;
      event.preventDefault();
      if (event.type === "mouseup") press("mouse", event.button === MOUSE_BACK ? -1 : 1);
    };
    const offMenu = window.brigadier?.onMenu((command) => {
      if (command === "toggle-sidebar") latest.current.toggleSidebar();
      if (command === "close-tab" && latest.current.tabless && !blocked()) latest.current.leave();
      // Peek hears its own (peek-view.tsx).
      if (command === "back" && !peek.get()) stepHistory(-1);
      if (command === "forward" && !peek.get()) stepHistory(1);
      if (command === "browser-backward") press("app", -1);
      if (command === "browser-forward") press("app", 1);
    });
    // Back with the fingers moving right, Forward moving left, as in browsers: the same step over the chat and over a
    // tab's page. The arrow shows only where there's somewhere to go [D3110 D926 D927].
    // Only a fresh trackpad gesture over the chat, not the sidebar, a mouse or a flick's coasting, with macOS's swiping between
    // pages on. `side` is set once it's a swipe, and kept; `way` is the one last looked at for something that scrolls there,
    // which has the gesture to its end.
    let swipe: { at: Element; over: Element; dx: number; dy: number; way: -1 | 1 | 0; side: -1 | 1 | 0; off: boolean } | null = null;
    const progress = (now: NonNullable<typeof swipe>) => (now.side < 0 ? now.dx : -now.dx) / HISTORY_SWIPE_PT;
    const offWheel = window.brigadier?.onScrollWheel?.(({ phase, momentumPhase, dx, dy, x, y, pages }) => {
      if (momentumPhase !== 0) return;
      if (phase & PHASE_BEGAN) {
        if (swipe?.side) release();
        const top = document.elementFromPoint(x, y);
        const over = top?.closest(SWIPED);
        swipe = pages && top && over && !top.closest(MOVES) && !trailBlocked() ? { at: within(top, x, y), over, dx: 0, dy: 0, way: 0, side: 0, off: false } : null;
      }
      if (!swipe || swipe.off) return;
      if (phase & (PHASE_BEGAN | PHASE_CHANGED)) {
        swipe.dx += dx;
        swipe.dy += dy;
        if (!swipe.side) {
          const decides = Math.max(Math.abs(swipe.dx), Math.abs(swipe.dy)) >= SWIPE_STARTS_PT;
          if (swipe.dx === 0) return void (swipe.off = decides);
          const way = swipe.dx > 0 ? -1 : 1;
          if (way !== swipe.way && scrollsSideways(swipe.at, way)) return void (swipe.off = true);
          swipe.way = way;
          if (!decides) return;
          if (Math.abs(swipe.dy) > Math.abs(swipe.dx) * STARTS_STEEP || !canStep(way)) return void (swipe.off = true);
          swipe.side = way;
        }
        if (Math.abs(swipe.dy) > Math.abs(swipe.dx) * OFF_STEEP) {
          swipe.off = true;
          return release();
        }
        show(swipe.side, Math.max(progress(swipe), 0), swipe.over);
        return;
      }
      if (phase & (PHASE_ENDED | PHASE_CANCELLED)) {
        const ended = swipe;
        swipe = null;
        if (!ended.side) return;
        if (progress(ended) >= 1 && canStep(ended.side)) stepHistory(ended.side);
        release();
      }
    });
    // While the arrow follows the fingers, or is about to, the chat doesn't scroll under them.
    const onWheel = (event: WheelEvent) => {
      if (swipe && !swipe.off && (swipe.side || (swipe.way && Math.abs(event.deltaY) <= Math.abs(event.deltaX) * STARTS_STEEP))) event.preventDefault();
    };
    const offPage = window.brigadierShell?.onPageSwipe(({ from, dx, events, end }) => {
      const page = guestPage(from);
      const side = dx < 0 ? -1 : 1;
      // A mouse's notch is one wheel event, its own scroll, never a swipe.
      const can = page !== undefined && dx !== 0 && events > 1 && !trailBlocked() && canStep(side);
      if (!end) return void (can ? show(side, Math.abs(dx) / HISTORY_SWIPE_PT, page) : release());
      if (page && can && Math.abs(dx) >= HISTORY_SWIPE_PT) stepHistory(side);
      release();
    });
    addEventListener("keydown", onKeyDown);
    addEventListener("mousedown", onMouse);
    addEventListener("mouseup", onMouse);
    addEventListener("wheel", onWheel, { passive: false, capture: true });
    return () => {
      offMenu?.();
      offWheel?.();
      offPage?.();
      removeEventListener("wheel", onWheel, { capture: true });
      removeEventListener("keydown", onKeyDown);
      removeEventListener("mousedown", onMouse);
      removeEventListener("mouseup", onMouse);
      clearTimeout(rest);
    };
  }, []);
  // The toggle, then Back and Forward (our arrows [D217], uB9LC), Settings too [D254 D265]; hidden, Search in the strip's look [D297].
  return (
    <>
      {/* Outside #root, which is cut away over a tab's page (browser/hole.ts), and over a page's sheet. */}
      {createPortal(
        <div ref={arrow} aria-hidden className="swipe-round z-60!" data-side="back" data-swipe="0">
          <ChevronLeft className="swipe-back" />
          <ChevronRight className="swipe-forward" />
        </div>,
        document.body,
      )}
      <div className="titlebar-nav app-drag fixed z-20 flex items-center gap-0.5">
        <TitlebarTips>
          {/* Its name says what a click does; aria-expanded would draw an open fill. */}
          <TooltipIconButton look="strip" tip={false} tooltip={open ? "Hide sidebar" : "Show sidebar"} data-slot="sidebar-toggle" className="app-no-drag" onClick={toggleSidebar}>
            {open ? <Sidebar /> : <SidebarFloatingLeft />}
          </TooltipIconButton>
          <TooltipIconButton look="strip" tooltip="Back" shortcut={keysOf("back")[0]} className="app-no-drag ms-auto" disabled={!canStep(-1)} onClick={() => stepHistory(-1)}>
            <ArrowLeft />
          </TooltipIconButton>
          <TooltipIconButton look="strip" tooltip="Forward" shortcut={keysOf("forward")[0]} className="app-no-drag" disabled={!canStep(1)} onClick={() => stepHistory(1)}>
            <ArrowRight />
          </TooltipIconButton>
          <span inert={open} className="titlebar-search app-no-drag flex shrink-0">
            <TooltipIconButton look="strip" tooltip="Search" shortcut={keysOf("search")[0]} onClick={openSearch}>
              <MagnifyingGlassSearch />
            </TooltipIconButton>
          </span>
        </TitlebarTips>
      </div>
    </>
  );
}

/**
 * Dev only: the Windows or Linux layout drawn on a Mac (BRIGADIER_FAKE_PLATFORM=win32 or linux) gets stand-ins for the caption buttons
 * Windows draws over its titlebar overlay, the board's three 46×56 at the window's end: opaque, as the overlay, and a pixel short
 * of the bar (main.ts), so the bar's line shows under them.
 */
export function FakeCaption() {
  if ((window.brigadier?.platform !== "win32" && window.brigadier?.platform !== "linux") || !/Mac/.test(navigator.platform)) return null;
  return (
    <div aria-hidden className="pointer-events-none fixed end-0 top-0 z-50 flex h-tab-bar border-b border-transparent bg-background bg-clip-padding text-foreground">
      {[<Minus key="min" />, <span key="max" className="size-3 rounded-xs ring-1 ring-current" />, <X key="close" />].map((glyph) => (
        <span key={glyph.key} className="flex w-11.5 items-center justify-center svg:size-icon-sm">{glyph}</span>
      ))}
    </div>
  );
}
