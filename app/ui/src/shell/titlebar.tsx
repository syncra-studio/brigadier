import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";

import { guestPage } from "../browser/layer";
import { useDaemon } from "../daemon";
import { TooltipIconButton } from "../components/icon-button";
import { useSidebar } from "../components/sidebar";
import { TitlebarTips } from "../components/tooltip";
import { ArrowLeft, ArrowRight, Lightbulb, MagnifyingGlassSearch, Minus, Sidebar, SidebarFloatingLeft, X } from "../icons";
import { draftKey, newChat, setHomeDraft, useHomeDraft } from "../home/start";
import { store } from "../onboarding/api";
import { openSearch } from "../palette/palette";
import { deletedNotes, notesPageOf } from "../notes/route";
import { prPageOf, prTabOf } from "../pull-requests/route";
import { scheduledPageOf, waitingOf } from "../scheduled/route";
import { useSettings } from "../settings/api";
import { openSettings } from "../settings/shell";
import { keysOf, matches } from "../shortcuts";
import type { SessionRow } from "../sidebar/words";
import { GENERAL_WORDS, keptAwakeTip, sleptLine } from "../../../shared/settings";
import { CHAT, HOME, readTabsOf, selectTab, useTabs, useTabsRead } from "./tab-store";

// A browser's history [D170 replaced]: Back and Forward walk every page, chat and tab as they were visited, in order,
// the tab that had focus coming back with its page; any other move clears what's ahead. A place gone since (a chat
// deleted, a tab closed, a note deleted) and one the same as where you are are passed over, so no press is dead.
/**
 * A page, Home's draft on Home, and the tab that had focus where there's a tab bar (none until its tabs are read); a file
 * tab's file too, as a preview tab takes the next file in place.
 */
type Place = { hash: string; project?: string | null; review?: string; tab?: string; file?: string };
const homeKey = (place: Place) => (place.hash === "" ? draftKey({ project: place.project ?? null, review: place.review }) : "");
const ownerOf = (place: Place): string | null => (place.hash.startsWith("#thread/") ? decodeURIComponent(place.hash.slice("#thread/".length)) : place.hash === "" ? homeKey(place) : null);
// A tab not known yet is the same as any: the place is the page until its tabs are read.
const same = (a: Place, b: Place) => a.hash === b.hash && homeKey(a) === homeKey(b) && (a.tab === undefined || b.tab === undefined || (a.tab === b.tab && a.file === b.file));
// Long enough to forget a lost one, never so many a long day grows it without end.
const KEPT = 200;
const history = store<{ places: Place[]; at: number }>({ places: [], at: 0 });
// The place a step goes to while its page, draft and tab change, which no one move records.
let landing: { place: Place; at: number } | null = null;
const LANDING_MS = 1000;

function record(place: Place): void {
  const { places, at } = history.get();
  const now = places[at];
  if (landing && performance.now() - landing.at < LANDING_MS && !same(place, landing.place)) return;
  landing = null;
  if (now && same(now, place)) {
    if (now.tab === undefined && place.tab !== undefined) history.set({ places: places.with(at, place), at });
    return;
  }
  const kept = [...places.slice(0, at + 1), place].slice(-KEPT);
  history.set({ places: kept, at: kept.length - 1 });
}

function reachable(place: Place, rows: SessionRow[] | undefined, projects: readonly { id: string }[] | undefined): boolean {
  const owner = ownerOf(place);
  if (place.hash.startsWith("#thread/") && rows && !rows.some((row) => row.id === owner)) return false;
  // A schedule's wait goes on to its first run once there is one.
  const wait = waitingOf(place.hash);
  if (wait !== null && rows?.some((row) => row.schedule === wait && !row.archived)) return false;
  if (place.project && projects && !projects.some((project) => project.id === place.project)) return false;
  const note = notesPageOf(place.hash);
  if (note && deletedNotes.has(note.note)) return false;
  const pr = prPageOf(place.hash);
  if (pr && !prTabOf(pr)) return false;
  const tabs = owner === null ? null : readTabsOf(owner);
  return !place.tab || place.tab === CHAT || !tabs || tabs.tabs.some((tab) => tab.id === place.tab && (tab.kind !== "file" || tab.target === place.file));
}

/** The nearest place on `side` that's still there, isn't where you are and `fits`. */
function nextOf(side: -1 | 1, here: Place, rows: SessionRow[] | undefined, projects: readonly { id: string }[] | undefined, fits = (_place: Place) => true): number | null {
  const { places, at } = history.get();
  for (let each = at + side; each >= 0 && each < places.length; each += side) if (reachable(places[each]!, rows, projects) && !same(places[each]!, here) && fits(places[each]!)) return each;
  return null;
}

/** Back to `place`: Home's draft first, then the tab on its page, then the page. */
function land(place: Place, index: number): void {
  history.set({ ...history.get(), at: index });
  landing = { place, at: performance.now() };
  if (place.hash === "" && homeKey(place) !== draftKey()) setHomeDraft({ project: place.project ?? null, review: place.review });
  const owner = ownerOf(place);
  const tabs = owner === null ? null : readTabsOf(owner);
  if (owner !== null && place.tab && tabs && tabs.active !== place.tab) selectTab(place.hash === "" ? HOME : owner, place.tab);
  if (window.location.hash !== place.hash) window.location.hash = place.hash;
}

const MOUSE_BACK = 3;
const MOUSE_FORWARD = 4;
// Windows may send a mouse's side button twice, as the press and as an app command (which a keyboard's Back and Forward
// keys send too, as on Linux): the other kind in the same direction within this long is the same press, dropped once.
const TWIN_MS = 300;
let lastPress: { from: "mouse" | "app"; side: -1 | 1; at: number } | null = null;
// An empty listbox is no menu: a note's editor keeps one, Lexical's typeahead anchor, while its / menu is shut [D291]. A
// page's sheet (Pull Requests', Notes') is the page, but over the tabs, so it blocks theirs.
const MENUS = '[role="alertdialog"], [role="menu"], [role="listbox"]:not(:empty)';
export const blocked = () => document.querySelector(`[role="dialog"]:not([data-page]), ${MENUS}`) !== null;
export const tabsBlocked = () => document.querySelector(`[role="dialog"], ${MENUS}`) !== null;

// Swiping Back and Forward is Chromium's, as Arc ships it (chrome_render_widget_host_view_mac_history_swiper.mm,
// history_overlay_controller.mm) [D3110]: this much sideways travel goes, on lift; this much vertical turns it off.
const HISTORY_SWIPE_PT = 200;
const isVertical = (dx: number, dy: number) => Math.abs(dy) > Math.abs(dx) * 1.5 && Math.abs(dy) > 30;
// Its disc fades out this long, gone or not.
const FADE_MS = 400;
const PHASE_BEGAN = 1;
const PHASE_CHANGED = 4;
const PHASE_ENDED = 8;
const PHASE_CANCELLED = 16;
/** Where the app's own swipe goes: the main area, and a page's sheet over it (Pull requests, Notes, Scheduled). */
const SWIPED = ".content-card, [data-page]";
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
 * history of pages, chats and tabs [D926 D265 D297]. The toggle shows or hides the sidebar [D67].
 */
export function TitlebarNav({ hash, rows }: { hash: string; rows: SessionRow[] | undefined }) {
  const { open, library, toggleSidebar } = useSidebar();
  useEffect(() => window.brigadier?.trafficLights?.(LIGHTS_X), []);
  // Where you are: the page, Home's draft, and the tab with focus once its tabs are read.
  const draft = useHomeDraft();
  const onHome = hash === "";
  const owner = hash.startsWith("#thread/") ? decodeURIComponent(hash.slice("#thread/".length)) : onHome ? HOME : "";
  const { active, tabs } = useTabs(owner);
  const read = useTabsRead(owner) && owner !== "";
  const file = tabs.find((tab) => tab.id === active && tab.kind === "file")?.target;
  const here: Place = { hash, ...(onHome && { project: draft.project, review: draft.review }), ...(read && { tab: active }), ...(read && file !== undefined && { file }) };
  const hereKey = JSON.stringify(here);
  // A PR's review draft is its page's, never a place of Home's, which waits under it.
  useEffect(() => void (here.review || record(here)), [hereKey]);
  // A step moves the cursor without a new place: drawn again so the arrows know.
  history.use();
  const { projects, rows: daemonRows, lid } = useDaemon();
  const awakeMode = useSettings().value?.awake;
  const working = daemonRows?.filter((row) => row.works).length ?? 0;
  const night = Boolean(daemonRows?.some((row) => row.overnight?.state === "night"));
  // An unseen sleep a low battery brought shows too, its line the tip, till Settings › General is seen.
  const awakeTip = (lid?.slept && sleptLine(lid.slept)) || keptAwakeTip(awakeMode, working, night, window.brigadier?.platform);
  const up = nextOf(-1, here, rows, projects);
  const forward = nextOf(1, here, rows, projects);
  const stepBack = () => {
    if (up !== null) land(history.get().places[up]!, up);
  };
  const stepForward = () => {
    if (forward !== null) land(history.get().places[forward]!, forward);
  };
  const step = (delta: -1 | 1) => {
    if (!blocked()) (delta === -1 ? stepBack : stepForward)();
  };
  // The PR list, a PR, Notes and Scheduled have no session tabs: ⌘T starts a chat, ⌃Tab and ⌃⇧Tab step through the sessions visited,
  // and ⌘W leaves the list, Notes or Scheduled for the place before it, off this page, or Home; with a PR open it goes back to the list.
  const tabless = prPageOf(hash) !== null || notesPageOf(hash) !== null || scheduledPageOf(hash) !== null;
  const leaves = prPageOf(hash) === "" || notesPageOf(hash) !== null || scheduledPageOf(hash) !== null;
  const goTo = (at: number | null) => at !== null && (land(history.get().places[at]!, at), true);
  const toSession = (side: -1 | 1) => goTo(nextOf(side, here, rows, projects, (place) => place.hash.startsWith("#thread/")));
  const leave = () => {
    if (!goTo(nextOf(-1, here, rows, projects, (place) => place.hash.split("/")[0] !== hash.split("/")[0]))) window.location.hash = "";
  };
  const press = (from: "mouse" | "app", side: -1 | 1) => {
    const twin = lastPress && lastPress.from !== from && lastPress.side === side && performance.now() - lastPress.at < TWIN_MS;
    lastPress = twin ? null : { from, side, at: performance.now() };
    if (!twin) step(side);
  };
  // Swiping's half disc at the chat's edge, driven from here, not React state, so it tracks the fingers 1:1.
  const arrow = useRef<HTMLDivElement>(null);
  // The listeners below are added once, so a lift is never missed; they read the latest render here.
  const latest = useRef({ step, press, toggleSidebar, up, forward, tabless, leaves, toSession, leave });
  latest.current = { step, press, toggleSidebar, up, forward, tabless, leaves, toSession, leave };
  useEffect(() => {
    const step = (delta: -1 | 1) => latest.current.step(delta);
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
    // At the left edge of what's swiped for Back, its right for Forward, halfway down it.
    const show = (side: -1 | 1, progress: number, over: Element) => {
      const name = side < 0 ? "back" : "forward";
      if (!shown || el.dataset.side !== name) {
        const pane = over.getBoundingClientRect();
        clearTimeout(rest);
        delete el.dataset.gone;
        el.dataset.side = name;
        el.dataset.x = `${side < 0 ? pane.left : pane.right}px`;
        el.dataset.y = `${pane.top + pane.height / 2}px`;
        shown = true;
      }
      el.toggleAttribute("data-armed", progress >= 1);
      el.dataset.swipe = String(Math.min(progress, 1));
    };
    // Let go, gone or not: it fades where it is.
    const release = () => {
      if (!shown) return;
      shown = false;
      el.dataset.gone = "";
      clearTimeout(rest);
      rest = setTimeout(hide, FADE_MS);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      const delta = matches(event, "back") ? -1 : matches(event, "forward") ? 1 : 0;
      if (event.defaultPrevented) return;
      const { tabless, toSession } = latest.current;
      let run: (() => void) | undefined;
      if (delta !== 0) run = () => step(delta);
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
      if (command === "close-tab" && latest.current.leaves && !blocked()) latest.current.leave();
      if (command === "back") step(-1);
      if (command === "forward") step(1);
      if (command === "browser-backward") press("app", -1);
      if (command === "browser-forward") press("app", 1);
    });
    // Back with the fingers moving right, Forward moving left, as in browsers: the app's own step over the chat, or over a
    // tab's page that page's history. The disc shows only where there's somewhere to go [D3110 D926 D927].
    type Walk = { can: (side: -1 | 1) => boolean; go: (side: -1 | 1) => void };
    const app: Walk = { can: (side) => (side < 0 ? latest.current.up : latest.current.forward) !== null, go: step };
    // As Chromium: only a fresh trackpad gesture over the chat, not the sidebar, a mouse or a flick's coasting; mostly
    // sideways at its first move, where nothing under it scrolls that way, else it's left alone to its end.
    let swipe: { at: Element; over: Element; dx: number; dy: number; side: -1 | 1 | 0; off: boolean } | null = null;
    const progress = (now: NonNullable<typeof swipe>) => (now.side < 0 ? now.dx : -now.dx) / HISTORY_SWIPE_PT;
    const offWheel = window.brigadier?.onScrollWheel?.(({ phase, momentumPhase, dx, dy, x, y }) => {
      if (momentumPhase !== 0) return;
      if (phase & PHASE_BEGAN) {
        if (swipe?.side) release();
        const top = document.elementFromPoint(x, y);
        const over = top?.closest(SWIPED);
        swipe = top && over && !top.closest("webview, .brigadier-agent-frame, .session-tab-list") && !blocked() ? { at: within(top, x, y), over, dx: 0, dy: 0, side: 0, off: false } : null;
      }
      if (!swipe || swipe.off) return;
      if (phase & (PHASE_BEGAN | PHASE_CHANGED)) {
        swipe.dx += dx;
        swipe.dy += dy;
        if (!swipe.side) {
          if (swipe.dx === 0 && swipe.dy === 0) return;
          const side = swipe.dx > 0 ? -1 : 1;
          if (Math.abs(swipe.dx) <= Math.abs(swipe.dy) || scrollsSideways(swipe.at, -swipe.dx) || !app.can(side)) return void (swipe.off = true);
          swipe.side = side;
        }
        if (isVertical(swipe.dx, swipe.dy)) {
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
        if (phase & PHASE_ENDED && progress(ended) >= 1 && app.can(ended.side)) app.go(ended.side);
        release();
      }
    });
    // While the disc follows the fingers the chat doesn't scroll under them.
    const onWheel = (event: WheelEvent) => {
      if (swipe?.side && !swipe.off) event.preventDefault();
    };
    const offPage = window.brigadierShell?.onPageSwipe(({ from, dx, events, end }) => {
      const page = guestPage(from);
      const side = dx < 0 ? -1 : 1;
      // A mouse's notch is one wheel event, its own scroll, never a swipe.
      const can = page !== undefined && events > 1 && (side < 0 ? page.canGoBack() : page.canGoForward());
      if (!end) return void (can ? show(side, Math.abs(dx) / HISTORY_SWIPE_PT, page) : release());
      if (page && can && Math.abs(dx) >= HISTORY_SWIPE_PT) (side < 0 ? page.goBack() : page.goForward());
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
        <div ref={arrow} aria-hidden className="swipe-round z-60!" data-side="back">
          <ArrowLeft className="swipe-back" />
          <ArrowRight className="swipe-forward" />
        </div>,
        document.body,
      )}
      <div inert={open && library} className="titlebar-nav app-no-drag fixed z-20 flex items-center gap-0.5">
        <TitlebarTips>
          {/* Its name says what a click does; aria-expanded would draw an open fill. */}
          <TooltipIconButton look="strip" tip={false} tooltip={open ? "Hide sidebar" : "Show sidebar"} data-slot="sidebar-toggle" onClick={toggleSidebar}>
            {open ? <Sidebar /> : <SidebarFloatingLeft />}
          </TooltipIconButton>
          <TooltipIconButton look="strip" tooltip="Back" shortcut={keysOf("back")[0]} disabled={up === null} onClick={() => step(-1)}>
            <ArrowLeft />
          </TooltipIconButton>
          <TooltipIconButton look="strip" tooltip="Forward" shortcut={keysOf("forward")[0]} disabled={forward === null} onClick={() => step(1)}>
            <ArrowRight />
          </TooltipIconButton>
          <span inert={open} className="titlebar-search flex shrink-0">
            <TooltipIconButton look="strip" tooltip="Search" shortcut={keysOf("search")[0]} onClick={openSearch}>
              <MagnifyingGlassSearch />
            </TooltipIconButton>
          </span>
          {awakeTip && (
            <TooltipIconButton
              look="strip"
              data-slot="awake-bulb"
              tooltip={awakeTip}
              className="text-group-yellow!"
              onClick={() => openSettings("general", GENERAL_WORDS.keepAwake.label)}
            >
              <Lightbulb />
            </TooltipIconButton>
          )}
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
