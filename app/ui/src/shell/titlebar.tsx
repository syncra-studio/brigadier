import { useEffect, useRef } from "react";

import { guestPage } from "../browser/layer";
import { useDaemon } from "../daemon";
import { TooltipIconButton } from "../components/icon-button";
import { useSidebar } from "../components/sidebar";
import { TitlebarTips } from "../components/tooltip";
import { ArrowLeft, ArrowRight, MagnifyingGlassSearch, Minus, Sidebar, SidebarFloatingLeft, X } from "../icons";
import { draftKey, setHomeDraft, useHomeDraft } from "../home/start";
import { store } from "../onboarding/api";
import { openSearch } from "../palette/palette";
import { deletedNotes, notesPageOf } from "../notes/route";
import { prPageOf, prTabOf } from "../pull-requests/route";
import { keysOf, matches } from "../shortcuts";
import type { SessionRow } from "../sidebar/words";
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
  if (place.project && projects && !projects.some((project) => project.id === place.project)) return false;
  const note = notesPageOf(place.hash);
  if (note && deletedNotes.has(note.note)) return false;
  const pr = prPageOf(place.hash);
  if (pr && !prTabOf(pr)) return false;
  const tabs = owner === null ? null : readTabsOf(owner);
  return !place.tab || place.tab === CHAT || !tabs || tabs.tabs.some((tab) => tab.id === place.tab && (tab.kind !== "file" || tab.target === place.file));
}

/** The nearest place on `side` that's still there and isn't where you are. */
function nextOf(side: -1 | 1, here: Place, rows: SessionRow[] | undefined, projects: readonly { id: string }[] | undefined): number | null {
  const { places, at } = history.get();
  for (let each = at + side; each >= 0 && each < places.length; each += side) if (reachable(places[each]!, rows, projects) && !same(places[each]!, here)) return each;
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
// An empty listbox is no menu: a note's editor keeps one, Lexical's typeahead anchor, while its / menu is shut [D291].
export const blocked = () => document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]:not(:empty)') !== null;

// A two-finger swipe's travel (wheel deltaX) that arms Back or Forward [D3110].
const SWIPE_ARM = 120;
// Past the arm point the arrow follows less and less, to half its run again at most: the rubber band.
const rubber = (travel: number) => (travel <= 1 ? travel : 1 + (travel - 1) / (1 + (travel - 1) * 2));
// A release's motion (theme.css swipe-round), after which the arrow rests unseen.
const SWIPE_GONE_MS = { went: 240, short: 400 };
// A wheel this long after the last starts a new swipe: one whose scroll never ends (a page took its wheel) is dropped.
// A swipe under way holds through the fingers resting, until they lift, or this long where that news never comes.
const SWIPE_STALE_MS = 500;
const SWIPE_HELD_MS = 10_000;
// The swipe now, from its first wheel event to the fingers' lift (main's scroll news), or to the scroll's end where
// the lift isn't known; momentum after a lift and a mouse's scroll are spent, never a swipe. It isn't ours when it
// starts mostly vertical, over a dialog, an agent's page or the tab bar (its wheel scrolls the strip from anywhere on
// it), or where something takes or scrolls it.
let swiping: { dx: number; events: number; at: number; ours: boolean } | null = null;
/** Whether something under the pointer scrolls sideways itself towards `dx`'s side: a code block, a table, the tab strip, the board. */
function scrollsSideways(from: EventTarget | null, dx: number): boolean {
  for (let at = from instanceof Element ? from : null; at; at = at.parentElement) {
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
  const { open, toggleSidebar } = useSidebar();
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
  useEffect(() => record(here), [hereKey]);
  // A step moves the cursor without a new place: drawn again so the arrows know.
  history.use();
  const projects = useDaemon().projects;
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
  const press = (from: "mouse" | "app", side: -1 | 1) => {
    const twin = lastPress && lastPress.from !== from && lastPress.side === side && performance.now() - lastPress.at < TWIN_MS;
    lastPress = twin ? null : { from, side, at: performance.now() };
    if (!twin) step(side);
  };
  // Swiping's round arrow at the window's edge: it follows the fingers in and fills once armed; nowhere to go, none
  // [D3110]. Driven from here, not React state: one data-swipe on it (its --swipe), set in a frame, so it tracks the
  // fingers 1:1.
  const arrow = useRef<HTMLDivElement>(null);
  // The listeners below are added once, so a scroll's lift or end is never missed; they read the latest render here.
  const latest = useRef({ step, press, toggleSidebar, up, forward });
  latest.current = { step, press, toggleSidebar, up, forward };
  useEffect(() => {
    const step = (delta: -1 | 1) => latest.current.step(delta);
    const press = (from: "mouse" | "app", side: -1 | 1) => latest.current.press(from, side);
    const el = arrow.current!;
    let shown = false;
    let next: { side: -1 | 1; travel: number } | null = null;
    let frame = 0;
    let rest: ReturnType<typeof setTimeout> | undefined;
    const draw = () => {
      frame = 0;
      if (!next) return;
      delete el.dataset.gone;
      el.dataset.side = next.side < 0 ? "back" : "forward";
      el.toggleAttribute("data-armed", next.travel >= 1);
      el.dataset.swipe = String(next.travel);
    };
    const show = (side: -1 | 1, travel: number) => {
      clearTimeout(rest);
      shown = true;
      next = { side, travel };
      frame ||= requestAnimationFrame(draw);
    };
    const hide = () => {
      cancelAnimationFrame(frame);
      clearTimeout(rest);
      frame = 0;
      next = null;
      shown = false;
      delete el.dataset.gone;
      el.removeAttribute("data-armed");
      el.dataset.swipe = "0";
    };
    // Let go: armed it swells and fades as the page goes, short it springs back out.
    const release = (went: boolean) => {
      if (!shown) return;
      // A frame not yet drawn is drawn first, its style read at once, so the release moves from where the fingers left it.
      if (frame) {
        cancelAnimationFrame(frame);
        draw();
        void getComputedStyle(el).translate;
      }
      next = null;
      shown = false;
      el.toggleAttribute("data-armed", went);
      el.dataset.gone = went ? "went" : "short";
      clearTimeout(rest);
      rest = setTimeout(hide, SWIPE_GONE_MS[went ? "went" : "short"]);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      const delta = matches(event, "back") ? -1 : matches(event, "forward") ? 1 : 0;
      if (event.defaultPrevented || delta === 0) return;
      event.preventDefault();
      step(delta);
    };
    const onMouse = (event: MouseEvent) => {
      if (event.button !== MOUSE_BACK && event.button !== MOUSE_FORWARD) return;
      event.preventDefault();
      if (event.type === "mouseup") press("mouse", event.button === MOUSE_BACK ? -1 : 1);
    };
    const offMenu = window.brigadier?.onMenu((command) => {
      if (command === "toggle-sidebar") latest.current.toggleSidebar();
      if (command === "back") step(-1);
      if (command === "forward") step(1);
      if (command === "browser-backward") press("app", -1);
      if (command === "browser-forward") press("app", 1);
    });
    // Back with the fingers moving right, Forward moving left, as in browsers: the app's or Settings' own step, as the arrows' [D3110 D926 D927],
    // or over a tab's page that page's history. The arrow shows only where there's somewhere to go.
    type Walk = { can: (side: -1 | 1) => boolean; go: (side: -1 | 1) => void };
    const app: Walk = { can: (side) => (side < 0 ? latest.current.up : latest.current.forward) !== null, go: step };
    const swiped = (walk: Walk, dx: number, events: number, end: boolean) => {
      const side = dx < 0 ? -1 : 1;
      // A mouse's notch is one wheel event, its own scroll, never a swipe.
      const swipe = events > 1;
      // A lone wheel after the end (main's end can beat the gesture's last wheel here) leaves a going arrow to finish.
      if (!end) {
        if (swipe && walk.can(side)) show(side, rubber(Math.abs(dx) / SWIPE_ARM));
        else if (!el.dataset.gone) hide();
        return;
      }
      const went = swipe && Math.abs(dx) >= SWIPE_ARM && walk.can(side);
      if (went) walk.go(side);
      release(went);
    };
    const onWheel = (event: WheelEvent) => {
      if (swiping && event.timeStamp - swiping.at > (swiping.ours && swiping.events > 0 ? SWIPE_HELD_MS : SWIPE_STALE_MS)) {
        swiping = null;
        hide();
      }
      const target = event.target instanceof Element ? event.target : null;
      swiping ??= { dx: 0, events: 0, at: 0, ours: Math.abs(event.deltaX) > Math.abs(event.deltaY) && !event.defaultPrevented && !blocked() && !target?.closest(".brigadier-agent-frame, .session-tab-list") && !scrollsSideways(target, event.deltaX) };
      swiping.at = event.timeStamp;
      if (!swiping.ours) return;
      swiping.dx += event.deltaX;
      swiping.events += 1;
      swiped(app, swiping.dx, swiping.events, false);
    };
    const offScroll = window.brigadier?.onScroll((news) => {
      const ended = swiping;
      swiping = news === "end" ? null : { dx: 0, events: 0, at: performance.now(), ours: false };
      if (!ended?.ours) return;
      if (news === "mouse") hide();
      else swiped(app, ended.dx, ended.events, true);
    });
    const offPage = window.brigadierShell?.onPageSwipe(({ from, dx, events, end }) => {
      const page = guestPage(from);
      if (page) swiped({ can: (side) => (side < 0 ? page.canGoBack() : page.canGoForward()), go: (side) => (side < 0 ? page.goBack() : page.goForward()) }, dx, events, end);
      // Its page closed mid-swipe, or an agent holds it: the arrow goes, short.
      else if (end) release(false);
    });
    addEventListener("keydown", onKeyDown);
    addEventListener("mousedown", onMouse);
    addEventListener("mouseup", onMouse);
    addEventListener("wheel", onWheel, { passive: true });
    return () => {
      offMenu?.();
      offScroll?.();
      offPage?.();
      removeEventListener("wheel", onWheel);
      removeEventListener("keydown", onKeyDown);
      removeEventListener("mousedown", onMouse);
      removeEventListener("mouseup", onMouse);
      cancelAnimationFrame(frame);
      clearTimeout(rest);
    };
  }, []);
  // The toggle, then Back and Forward (our arrows [D217], uB9LC), Settings too [D254 D265]; hidden, Search in the strip's look [D297].
  return (
    <>
      <div ref={arrow} aria-hidden className="swipe-round" data-side="back">
        <ArrowLeft className="swipe-back" />
        <ArrowRight className="swipe-forward" />
      </div>
      <div className="titlebar-nav app-no-drag fixed z-20 flex items-center gap-0.5">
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
          {!open && (
            <TooltipIconButton look="strip" tooltip="Search" shortcut={keysOf("search")[0]} onClick={openSearch}>
              <MagnifyingGlassSearch />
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
