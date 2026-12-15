// Native macOS scroll-wheel stream from crates/panel (src/scroll.m): each NSEventMaskScrollWheel's phase,
// momentumPhase, scrollingDeltaX/Y, hasPreciseScrollingDeltas, timestamp, and contentView coordinates arrive
// straight via a JS callback (no polling) and forward to the matching BrowserWindow's renderer. Also drives
// watchScrolls' lift callbacks for Back/Forward and guest page swipes [D3110] with no 16 ms poll.
import type { BrowserWindow, WebContents } from "electron";

export type ScrollWheelSample = {
  phase: number;
  momentumPhase: number;
  dx: number;
  dy: number;
  precise: boolean;
  timestamp: number;
  x: number;
  y: number;
};

export type ScrollAddon = {
  trackpadScroll?: () => boolean;
  scrollLifts?: () => number;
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
const liftListeners = new Set<() => void>();

export function useScrollAddon(loaded: ScrollAddon): void {
  addon = loaded;
  if (wired || !addon.onScrollWheel) return;
  wired = true;
  addon.onScrollWheel((phase, momentumPhase, dx, dy, precise, timestamp, x, y, windowNumber) => {
    // NSEventPhaseEnded (8) or Cancelled (16) with no momentum: fingers lifted off the trackpad.
    if ((phase & (8 | 16)) !== 0 && momentumPhase === 0) {
      for (const notify of liftListeners) notify();
    }
    if (windowNumber <= 0) return;
    for (const win of windows) {
      if (win.isDestroyed()) {
        windows.delete(win);
        continue;
      }
      if (addon.windowNumber?.(win.getNativeWindowHandle()) === windowNumber) {
        const sample: ScrollWheelSample = { phase, momentumPhase, dx, dy, precise, timestamp, x, y };
        win.webContents.send("scroll-wheel", sample);
        break;
      }
    }
  });
}

/** Forward native NSEvent scroll-wheel samples targeting `window` to its renderer on `"scroll-wheel"`. */
export function forwardScrollWheel(window: BrowserWindow): void {
  windows.add(window);
  window.once("closed", () => windows.delete(window));
}

/** `begin` as a scroll starts, `lift` as its fingers lift (before any momentum), `end` as it ends, lifted or not. */
export function watchScrolls(contents: WebContents, on: { begin(trackpad: boolean): void; lift(): void; end(lifted: boolean): void }): void {
  let active = false;
  let lifted = false;
  const onLift = () => {
    if (!active || lifted) return;
    lifted = true;
    on.lift();
  };
  liftListeners.add(onLift);
  contents.on("input-event", (_event, input) => {
    if (input.type === "gestureScrollBegin") {
      active = true;
      lifted = false;
      on.begin(addon.trackpadScroll?.() ?? true);
    } else if (input.type === "gestureScrollEnd") {
      active = false;
      on.end(lifted);
    }
  });
  contents.once("destroyed", () => liftListeners.delete(onLift));
}
