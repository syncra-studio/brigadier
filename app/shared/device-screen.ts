/** A device's screen as both apps show it: where its picture sits, how a press on it maps to the device, its state's line. */
import { DEVICE_WORDS as W, type DeviceState, type Edge, percent } from "./device";

export type Layout = { width: number; height: number };

/** Where a `frame`-sized picture sits, contained and centred, in a `box`. */
export function fitRect(box: Layout, frame: { w: number; h: number } | null) {
  if (!box.width || !box.height || !frame || !frame.w || !frame.h) return { x: 0, y: 0, w: box.width, h: box.height };
  const scale = Math.min(box.width / frame.w, box.height / frame.h);
  const [w, h] = [frame.w * scale, frame.h * scale];
  return { x: (box.width - w) / 2, y: (box.height - h) / 2, w, h };
}

/** An image already turned by `rot` quarter turns (the emulator's SkinRotation): where a point on it is unturned. */
export function unturn(u: number, v: number, rot: number): [number, number] {
  return rot === 1 ? [1 - v, u] : rot === 2 ? [1 - u, 1 - v] : rot === 3 ? [v, 1 - u] : [u, v];
}

/**
 * The system edge a press at `u`, `v` of the screen as shown starts from: the home indicator's band at the bottom,
 * the status bar's top and a sliver at each side; as the unturned screen's edge, which is the one the device takes. None elsewhere.
 */
export function edgeOf(u: number, v: number, rot: number): Edge | undefined {
  const side = v >= 0.96 ? [0.5, 1] : v <= 0.03 ? [0.5, 0] : u <= 0.02 ? [0, 0.5] : u >= 0.98 ? [1, 0.5] : undefined;
  if (!side) return undefined;
  const [x, y] = unturn(side[0]!, side[1]!, rot);
  return y === 0 ? "top" : y === 1 ? "bottom" : x === 0 ? "left" : "right";
}

const why = (reason?: string | null) => (reason ? ` · ${reason}` : "");

/** A device state's one line, as the screen's overlay says it. */
export function deviceStateCopy(s: DeviceState): string {
  switch (s.kind) {
    case "booting": return W.booting(s.seconds, s.step);
    case "off": return W.off;
    case "reconnecting": return W.reconnecting;
    case "bootTimedOut": return `${W.bootTimedOut}${why(s.reason)}`;
    case "helperFailed": return `${W.helperFailed}${why(s.reason)}`;
    case "inputFailed": return `${W.inputFailed}${why(s.reason)}`;
    case "notDownloaded": return W.notDownloadedLine(s.size);
    case "downloading": return `${W.downloading} ${percent(s.done, s.size)}`;
    case "downloadFailed": return `${W.downloadFailed}${why(s.reason)}`;
    case "missing": return W.missing[s.what].title;
    case "elsewhere": return `Shown on ${s.name}`;
    default: return W.starting;
  }
}

export const stateIsError = (s: DeviceState) =>
  s.kind === "bootTimedOut" || s.kind === "helperFailed" || s.kind === "inputFailed" || s.kind === "downloadFailed" || s.kind === "missing";

export const stateCanRetry = (s: DeviceState) =>
  s.kind === "bootTimedOut" || s.kind === "helperFailed" || s.kind === "inputFailed" || s.kind === "off";

export const stateSpinning = (s: DeviceState) =>
  s.kind === "starting" || s.kind === "booting" || s.kind === "reconnecting" || s.kind === "downloading";
