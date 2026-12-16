// In every guest frame, an iframe's too, in its own isolated world: the page can't reach this or forge what it sends.
// Tallies a sideways scroll as its wheel events come and tells main (guestSwipe.ts), which knows when the fingers lift.
import { ipcRenderer } from "electron";

// A swipe's fingers may rest this long; any other scroll is over once its events stop.
const RESTS_MS = 10_000;
const OVER_MS = 500;

/** Whether something under the pointer, the page itself too, scrolls sideways towards `dx`'s side (titlebar.tsx's rule). */
// shortcut: an iframe can't see whether the page around it scrolls sideways; ask each frame up if that matters.
function scrollsSideways(from: EventTarget | null, dx: number): boolean {
  let at = from instanceof Element ? from : null;
  while (at) {
    const { overflowX } = getComputedStyle(at);
    const scrolls = overflowX === "auto" || overflowX === "scroll" || (at === document.scrollingElement && overflowX !== "hidden" && overflowX !== "clip");
    if (scrolls && (dx < 0 ? at.scrollLeft > 0 : at.scrollLeft + at.clientWidth < at.scrollWidth - 1)) return true;
    const root = at.getRootNode();
    at = at.parentElement ?? (root instanceof ShadowRoot ? root.host : null);
  }
  return false;
}

/** Whether this scroll is a swipe, decided at its first event; "lifted" for its momentum, null between scrolls. */
let ours: boolean | "lifted" | null = null;
let dx = 0;
let events = 0;
let last = 0;

const tallied = (event: WheelEvent) => {
  if (!event.isTrusted) return;
  if (ours !== null && event.timeStamp - last > (ours === true ? RESTS_MS : OVER_MS)) ours = null;
  last = event.timeStamp;
  const first = ours === null;
  if (first) {
    ours = Math.abs(event.deltaX) > Math.abs(event.deltaY) && !event.defaultPrevented && !scrollsSideways(event.target, event.deltaX);
    dx = events = 0;
  }
  if (ours === true) {
    dx += event.deltaX;
    events += 1;
  }
  // The first says which frame has the scroll, a swipe or not, so main can tell it when it's over.
  if (ours === true || first) ipcRenderer.send("brigadier:guest-swipe", dx, events);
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
