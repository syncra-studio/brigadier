// In every guest frame, an iframe's too, in its own isolated world: the page can't reach this or forge what it sends.
// Tallies a sideways scroll as its wheel events come and tells main (guestSwipe.ts), which knows when the fingers lift.
import { ipcRenderer } from "electron";

// A swipe's fingers may rest this long; any other scroll is over once its events stop.
const RESTS_MS = 10_000;
const OVER_MS = 500;
// titlebar.tsx's rule: a scroll's first points say once whether it's a swipe, at most this steep; off once it goes more up
// or down than across.
const STARTS_PT = 10;
const STARTS_STEEP = 0.5;
const OFF_STEEP = 1;

/** Whether something under the pointer, the page itself too, scrolls sideways towards `dx`'s side (titlebar.tsx's rule), or
 * the page keeps a sideways scroll's end to itself there (overscroll-behavior-x). */
// shortcut: an iframe can't see whether the page around it scrolls sideways; ask each frame up if that matters.
function scrollsSideways(from: EventTarget | null, dx: number): boolean {
  let at = from instanceof Element ? from : null;
  while (at) {
    const { overflowX, overscrollBehaviorX } = getComputedStyle(at);
    const scrolls = overflowX === "auto" || overflowX === "scroll" || (at === document.scrollingElement && overflowX !== "hidden" && overflowX !== "clip");
    if (scrolls && (dx < 0 ? at.scrollLeft > 0 : at.scrollLeft + at.clientWidth < at.scrollWidth - 1)) return true;
    if ((scrolls || at === document.body || at === document.documentElement) && overscrollBehaviorX !== "auto") return true;
    const root = at.getRootNode();
    at = at.parentElement ?? (root instanceof ShadowRoot ? root.host : null);
  }
  return false;
}

/** Whether this scroll is a swipe, "maybe" until it has gone far enough to tell; "lifted" for its momentum, null between scrolls. */
let ours: boolean | "maybe" | "lifted" | null = null;
let dx = 0;
let dy = 0;
let events = 0;
/** The way last looked at for something that scrolls there, then the swipe's own, kept to its end. */
let way = 0;
let last = 0;

const tallied = (event: WheelEvent) => {
  if (!event.isTrusted) return;
  if (ours !== null && event.timeStamp - last > (ours === true ? RESTS_MS : OVER_MS)) ours = null;
  last = event.timeStamp;
  const first = ours === null;
  if (first) {
    ours = "maybe";
    dx = dy = events = way = 0;
  }
  if (ours === "maybe" || ours === true) {
    dx += event.deltaX;
    dy += event.deltaY;
    events += 1;
  }
  if (ours === "maybe") {
    const side = Math.sign(dx);
    if (event.defaultPrevented || (side !== 0 && side !== way && scrollsSideways(event.target, dx))) ours = false;
    else if (Math.max(Math.abs(dx), Math.abs(dy)) >= STARTS_PT) ours = Math.abs(dy) <= Math.abs(dx) * STARTS_STEEP;
    way = side;
  }
  // The first says which frame has the scroll, a swipe or not, so main can tell it when it's over.
  if (first && ours !== true) ipcRenderer.send("brigadier:guest-swipe", 0, 0);
  if (ours !== true) return;
  // Turned vertical, or back past its start: 0, so nothing shows and the lift goes nowhere.
  if (Math.abs(dy) > Math.abs(dx) * OFF_STEEP) ours = false;
  ipcRenderer.send("brigadier:guest-swipe", ours && Math.sign(dx) === way ? dx : 0, events);
};
// Each event moves the tally behind the page's own window listeners, so one that takes the scroll has already said so.
addEventListener("wheel", () => {
  removeEventListener("wheel", tallied);
  addEventListener("wheel", tallied, { passive: true });
}, { capture: true, passive: true });

// A `begin` can come after its own scroll's first events, so it only ends the last one's momentum.
ipcRenderer.on("brigadier:guest-swipe-fingers", (_event, now: "begin" | "lift" | "end") => {
  if (now === "lift") ours = "lifted";
  else if (now === "end" || ours === "lifted") ours = null;
});
