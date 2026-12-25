// Native macOS scroll-wheel stream from crates/panel (src/scroll.m): each NSEventMaskScrollWheel's phase,
// momentumPhase, scrollingDeltaX/Y, hasPreciseScrollingDeltas, timestamp, and contentView coordinates arrive
// straight via a JS callback (no polling) and forward to the matching BrowserWindow's renderer. Also drives
// watchScrolls' lift callbacks for Back/Forward and guest page swipes [D3110] with no 16 ms poll.
import { systemPreferences, type BrowserWindow, type WebContents } from "electron";

export type ScrollWheelSample = {
  phase: number;
  momentumPhase: number;
  dx: number;
  dy: number;
  precise: boolean;
  timestamp: number;
  x: number;
  y: number;
  /** At a scroll's start, whether macOS's "Swipe between pages" takes a two finger scroll. */
  pages: boolean;
};

/** macOS's own setting for swiping between pages with a two finger scroll, on unless turned off; elsewhere always on. */
export const swipesPages = () => process.platform !== "darwin" || systemPreferences.isSwipeTrackingFromScrollEventsEnabled();

export type ScrollAddon = {
  windowNumber?: (handle: Buffer) => number;
  onScrollWheel?: (
    cb: (
      phase: number,
      momentumPhase: number,
      dx: number,
      dy: number,
      precise: boolean,
      timestamp: number,
      x: number,
      y: number,
      windowNumber: number,
    ) => void,
  ) => void;
};

let addon: ScrollAddon = {};
let wired = false;
const windows = new Set<BrowserWindow>();
const windowNumbers = new WeakMap<BrowserWindow, number>();
const fingerListeners = new Set<{ begin(): void; lift(): void }>();
let fingers = false;

function windowNumberOf(win: BrowserWindow): number | undefined {
  let num = windowNumbers.get(win);
  if (num === undefined) {
    num = addon.windowNumber?.(win.getNativeWindowHandle());
    if (num && num > 0) windowNumbers.set(win, num);
  }
  return num;
}

export function useScrollAddon(loaded: ScrollAddon): void {
  addon = loaded;
  if (wired || !addon.onScrollWheel) return;
  wired = true;
  addon.onScrollWheel((phase, momentumPhase, dx, dy, precise, timestamp, x, y, windowNumber) => {
    // With no momentum, NSEventPhaseBegan (1): fingers scroll on the trackpad; Ended (8) or Cancelled (16): they lifted.
    if (momentumPhase === 0 && (phase & (1 | 8 | 16)) !== 0) {
      fingers = (phase & 1) !== 0;
      for (const on of fingerListeners) fingers ? on.begin() : on.lift();
    }
    if (windowNumber <= 0) return;
    for (const win of windows) {
      if (win.isDestroyed()) {
        windows.delete(win);
        windowNumbers.delete(win);
        continue;
      }
      if (windowNumberOf(win) === windowNumber) {
        const sample: ScrollWheelSample = { phase, momentumPhase, dx, dy, precise, timestamp, x, y, pages: (phase & 1) !== 0 && swipesPages() };
        win.webContents.send("scroll-wheel", sample);
        break;
      }
    }
  });
}

/** Forward native NSEvent scroll-wheel samples targeting `window` to its renderer on `"scroll-wheel"`. */
export function forwardScrollWheel(window: BrowserWindow): void {
  windows.add(window);
  window.once("closed", () => {
    windows.delete(window);
    windowNumbers.delete(window);
  });
}

/** `begin` as fingers start to scroll, over `contents` or not, `lift` as they lift (before any momentum), `end` as a scroll
 * of `contents` ends with none down. Over another site's iframe Chromium ends it with the fingers still down, so theirs
 * come from macOS; without the addon a scroll's own start is `begin` and there's no `lift`. */
export function watchScrolls(contents: WebContents, on: { begin(): void; lift(): void; end(): void }): void {
  fingerListeners.add(on);
  contents.on("input-event", (_event, input) => {
    if (input.type === "gestureScrollBegin" && !wired) on.begin();
    else if (input.type === "gestureScrollEnd" && !fingers) on.end();
  });
  contents.once("destroyed", () => fingerListeners.delete(on));
}
