// The first-run tour [D3109]: on first landing the window wakes round the intro's mark, which then shows the user eight
// stops, one colour each, and has them do the main things themselves: open ⌘K, make a space and swipe to it, open the
// Library. Every step the user does also has Next, and one that can't happen is shown, not asked. The last three tell
// what the brigade does once work runs: their parts lit when on screen, else the line stands alone mid-window. ⌘K's
// Take the tour and Settings › General start it again, without the opening.
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { useSidebar } from "../components/sidebar";
import { CHAT, HOME, selectTab, useTabs } from "../shell/tab-store";
import { holdShortcuts, keysOf } from "../shortcuts";
import { openLibrary } from "../sidebar/library";
import { spaceHere } from "../sidebar/here";
import { draftSpace } from "../sidebar/spaces";
import { setProfile, store, useProfile } from "./api";
import { pauseLoopMarks } from "./mark";
import { boxOf, hideHomeMark, homeMark, lights, type MarkAt, place, type Side, Stage, useTarget, wake } from "./tour-stage";

type Beat = {
  /** The dash it belongs to: a stop may take the user through a few beats. */
  stop: number;
  /** The part it lights; none, or none on screen, and the line stands alone mid-window. */
  target?: string;
  side: Side;
  title: string;
  line: string;
  /** A beat the user does: the app's state it waits on (`from`, the space it began on); met, the tour moves on. */
  done?: (from: string | null) => boolean;
  /** Left out when it can't happen or isn't happening. */
  when?: () => boolean;
};

/** Another layer is up: the palette, a dialog, a menu or a list the user is working in (a note keeps an empty one, no menu). */
const layerUp = () => document.querySelector("[data-slot=dialog-content], [role=menu], [role=listbox]:not(:empty)") !== null;
const libraryOpen = () => document.querySelector("[data-slot=sidebar-wrapper][data-library-open]") !== null;
const SIDEBAR = '[data-sidebar="sidebar"]';

// The stops' colours (theme.css's data-tint): sky, sunflower, mint, rose, violet, coral, tangerine, periwinkle.
const STOPS = [{ tint: 4 }, { tint: 2 }, { tint: 1 }, { tint: 9 }, { tint: 3 }, { tint: 0 }, { tint: 5 }, { tint: 8 }];

const BEATS: readonly Beat[] = [
  { stop: 0, target: '[data-slot="composer"]', side: "below", title: "Say what you want built.", line: "Pick the project and the model, then send." },
  { stop: 1, target: ".sidebar-pill", side: "right", title: "Find anything. Start anything.", line: `Press ${keysOf("search")[0]} now, from anywhere.`, done: layerUp },
  // The palette lit over the window: Enter or Esc closes it and moves on.
  { stop: 1, target: "[data-slot=dialog-content]", side: "below", title: "One search for everything.", line: "Type a few letters. Enter opens it.", when: layerUp, done: () => !layerUp() },
  { stop: 2, target: ".sidebar-plus-btn", side: "right", title: "Give each kind of work a space.", line: "Press +, then New space.", done: () => draftSpace.get() !== null },
  { stop: 2, target: SIDEBAR, side: "right", title: "Name it, then Create.", line: "Pick the projects that live there too.", when: () => draftSpace.get() !== null, done: () => draftSpace.get() === null },
  // The Inbox and a space are always there, so there's always one to swipe to.
  { stop: 2, target: SIDEBAR, side: "right", title: "Now move between spaces.", line: "Swipe two fingers across the list, or click a space's icon below it.", done: (from) => spaceHere() !== from },
  // The whole sidebar lit, so its button takes the click and its list the swipe.
  { stop: 3, target: SIDEBAR, side: "right", title: "Open the Library.", line: `Its button, ${keysOf("library")[0]}, or swipe right past the first space.`, when: () => !libraryOpen(), done: libraryOpen },
  { stop: 3, target: ".library-page", side: "right", title: "The rest lives in the Library.", line: "This Mac, spaces, projects, archived chats and Settings." },
  { stop: 4, target: '[role="tablist"][aria-label="Tabs"], .session-tab-new', side: "below", title: "Everything opens beside the chat.", line: "Files, terminals, web pages and pull requests, as tabs." },
  { stop: 5, target: '[data-slot="composer-status-slot"]', side: "below", title: "Workers take it from there.", line: "Each in its own worktree, side by side. Live work shows what every one is doing." },
  { stop: 6, side: "below", title: "A rival checks the work.", line: "Another company's agent checks risky changes before they reach you." },
  { stop: 7, side: "below", title: "The chat never has to end.", line: "When the context fills, it renews and keeps your rules, the plan and every decision." },
];
const LIBRARY = 7;

/** The opening film, a beat, or the ending. */
type At = "film" | "end" | number;
const at = store<At | null>(null);
const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
let film: Animation[] = [];

/** The first beat from `index` on that can happen now. */
const from = (index: number): At => {
  for (let i = index; i < BEATS.length; i++) if (BEATS[i]!.when?.() ?? true) return i;
  return "end";
};

/** Starts the tour from its first stop: ⌘K's Take the tour, Settings › General. */
export const startTour = () => at.set(from(0));

/** Marks the tour taken, so it never comes back on its own. */
const seen = () => void setProfile(["--tour"], { tour_seen: true }).catch((error: unknown) => console.error(error));

/** The app is theirs: the tour gone, its film cut short, the composer focused. */
function close() {
  at.set(null);
  film.forEach((each) => each.finish());
  film = [];
  requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-slot="composer"] [contenteditable="true"]')?.focus());
}

/** The mark's place by Home's greeting, else the window's middle. */
function homeAt(): MarkAt {
  const found = homeMark();
  if (!found) return { x: innerWidth / 2, y: innerHeight / 2 - 40, size: 56 };
  const box = boxOf(found);
  return { x: box.left + box.width / 2, y: box.top + box.height / 2, size: box.width, home: true };
}

/** The opening's moments and the ending's, each `[at ms, what]`, cut short by anything that moves the tour on. */
function useTimeline(steps: [number, () => void][], on: boolean) {
  useEffect(() => {
    if (!on) return;
    const timers = steps.map(([ms, run]) => setTimeout(run, ms));
    return () => timers.forEach(clearTimeout);
    // The steps are made each render; only `on` starts them.
  }, [on]);
}

export function TourHost({ home }: { home: boolean }) {
  const now = at.use();
  const profile = useProfile().value;
  const sidebar = useSidebar();
  const beat = typeof now === "number" ? BEATS[now]! : null;
  const { box: target, ready } = useTarget(beat ? (beat.target ?? "") : undefined);
  const [mark, setMark] = useState<MarkAt>(() => ({ x: innerWidth / 2, y: innerHeight / 2, size: 112 }));
  const [moment, setMoment] = useState<"dark" | "lit" | "wake" | undefined>();
  const [lit, setLit] = useState(false);
  const [ending, setEnding] = useState<MarkAt | null>(null);
  const markRef = useRef(mark);
  const sidebarRef = useRef(sidebar);
  sidebarRef.current = sidebar;

  // Pause Home's background mark while the tour is open so it doesn't force 120 Hz GPU re-blurring behind the veil.
  useEffect(() => {
    if (now === null) return;
    pauseLoopMarks(true);
    return () => pauseLoopMarks(false);
  }, [now === null]);

  // On first landing, once: no offer, it starts by itself and is seen from then on.
  useEffect(() => {
    if (!home || !profile?.onboarded || profile.tour_seen !== false || at.get() !== null) return;
    seen();
    at.set(reduced() ? from(0) : "film");
  }, [home, profile?.onboarded, profile?.tour_seen]);

  // Each start, the sidebar shown and the Library shut, so every stop's part is there to press.
  useEffect(() => {
    if (now === null) return;
    const { open, setOpen, setLibrary } = sidebarRef.current;
    if (!open) setOpen(true);
    setLibrary(false);
  }, [now === null]);

  // It opens on Home's own page, whatever page or tab was in front; Home's tabs can be read after it starts.
  const front = useTabs(HOME).active;
  useEffect(() => {
    if (now !== "film" && now !== 0) return;
    window.location.hash = "";
    if (front !== CHAT) selectTab(HOME, CHAT);
  }, [now, front]);

  // Leaving the Library's stop, it slides out once its light is out, so no ring sits on a moving page.
  const leaveLibrary = () => setTimeout(() => sidebarRef.current.setLibrary(false), 220);
  const next = () => {
    const index = at.get();
    if (index === "film") return at.set(from(0));
    if (typeof index !== "number") return close();
    const to = from(index + 1);
    if (index === LIBRARY && to !== LIBRARY) leaveLibrary();
    at.set(to);
  };
  // Skip from the Library's stop leaves the app as it was: the tour opened the Library there.
  const skip = () => {
    if (at.get() === LIBRARY) sidebarRef.current.setLibrary(false);
    close();
  };
  const back = () => {
    const index = at.get();
    if (typeof index !== "number" || BEATS[index]!.stop === 0) return;
    if (index === LIBRARY) leaveLibrary();
    at.set(from(BEATS.findIndex((each) => each.stop === BEATS[index]!.stop - 1)));
  };

  // The opening, on the intro's ground: the mark comes, lights in the ten colours, the window wakes under it and the
  // mark glides to its place by Home's greeting.
  useTimeline(
    [
      [0, () => setMoment("dark")],
      [250, () => setMoment("lit")],
      [900, () => (lights(), setLit(true))],
      [2000, () => ((film = wake()), setMoment("wake"))],
      [2300, () => (hideHomeMark(2000), setMark(homeAt()))],
      [3950, () => setLit(false)],
      [4300, () => at.get() === "film" && at.set(from(0))],
    ],
    now === "film",
  );
  useLayoutEffect(() => {
    if (now !== "film") setMoment(undefined);
    if (now !== "end") setEnding(null);
    if (now !== "film" && now !== "end") setLit(false);
    if (now === null) {
      const centre = { x: innerWidth / 2, y: innerHeight / 2, size: 112 };
      markRef.current = centre;
      setMark(centre);
    }
    // Home first: the film's mark glides onto Home's own.
    if (now === "film") (document.activeElement as HTMLElement | null)?.blur();
  }, [now]);

  // The ending: the mark flies home and lights in all ten colours over "Your move", then the app is theirs.
  useTimeline(
    [
      [0, () => (setEnding(homeAt()), hideHomeMark(3200))],
      [900, () => (lights(), setLit(true))],
      [3200, close],
    ],
    now === "end",
  );

  // Each beat: the mark beside its part; Library's opens it for the user who pressed Next; one the user does, met, moves on.
  useEffect(() => {
    if (!beat) return;
    if (now === LIBRARY && !libraryOpen()) openLibrary(sidebarRef.current);
    if (!beat.done) return;
    const begun = spaceHere();
    const watch = setInterval(() => beat.done!(begun) && next(), 150);
    return () => clearInterval(watch);
  }, [now]);
  const placed = place(target, beat?.side ?? "right");
  // The mark and the line come with the light, once the part rests; till then the mark waits where it was.
  const shownMark = now === "film" ? mark : beat && ready ? placed.mark : markRef.current;
  markRef.current = shownMark;

  // A step the user does lets the app's shortcuts through; one only shown holds them, as the film and ending do.
  const asking = Boolean(beat?.done);
  useEffect(() => {
    if (now === null) return;
    holdShortcuts(!asking);
    // Capture, ahead of the app's own keys; a layer the user is working in (the palette, a menu, a field) keeps its keys.
    const onKeyDown = (event: KeyboardEvent) => {
      // The tour's own buttons keep only Enter and Space; the app's fields keep keys only on a step the user does.
      const on = (selector: string) => event.target instanceof Element && event.target.closest(selector) !== null;
      if (layerUp() || (asking && on("input, textarea, [contenteditable=true]")) || ((event.key === "Enter" || event.key === " ") && on("[data-slot=tour] button"))) return;
      const plain = !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey;
      if (event.key === "Escape") skip();
      else if (!plain || event.repeat) return;
      else if (event.key === "ArrowRight" || event.key === "Enter" || event.key === " ") next();
      else if (event.key === "ArrowLeft") back();
      else return;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    addEventListener("keydown", onKeyDown, true);
    return () => {
      removeEventListener("keydown", onKeyDown, true);
      holdShortcuts(false);
    };
  }, [now === null, asking]);

  if (now === null) return null;
  if (now === "end") {
    const composer = document.querySelector(".home-composer")?.getBoundingClientRect();
    const markAt = ending ?? markRef.current;
    const say = composer && markAt.home ? { left: composer.left + composer.width / 2, top: composer.bottom + 40, centre: true } : { left: innerWidth / 2, top: markAt.y + markAt.size / 2 + 24, centre: true };
    const name = profile?.name.trim();
    return <Stage spot={null} veil={false} asking={false} lit={lit} mark={markAt} say={say} title={name ? `Your move, ${name}.` : "Your move."} sayKey="end" stop={null} stops={STOPS} onNext={close} onSkip={skip} />;
  }
  return (
    <Stage
      film={now === "film" ? (moment ?? "dark") : undefined}
      spot={ready ? placed.spot : null}
      veil={beat !== null}
      asking={asking}
      tint={beat ? STOPS[beat.stop]!.tint : undefined}
      lit={lit}
      mark={shownMark}
      say={beat && ready ? placed.say : null}
      title={beat?.title}
      line={beat?.line}
      sayKey={String(now)}
      stop={beat?.stop ?? null}
      stops={STOPS}
      onNext={next}
      onSkip={skip}
    />
  );
}
