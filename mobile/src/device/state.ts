// Pure layout, gesture edge, and DeviceState copy helpers for DeviceScreen.
import { DEVICE_WORDS as W, type DeviceState, type Edge, percent } from "../../../app/shared/device";

export type Layout = { width: number; height: number };

export function fitRect(box: Layout, frame: { w: number; h: number } | null) {
  if (!box.width || !box.height || !frame || !frame.w || !frame.h) return { x: 0, y: 0, w: box.width, h: box.height };
  const scale = Math.min(box.width / frame.w, box.height / frame.h);
  const w = frame.w * scale;
  const h = frame.h * scale;
  return { x: (box.width - w) / 2, y: (box.height - h) / 2, w, h };
}

export function edgeOf(nx: number, ny: number): Edge | undefined {
  if (ny >= 0.94) return "bottom";
  if (ny <= 0.05) return "top";
  if (nx <= 0.04) return "left";
  if (nx >= 0.96) return "right";
  return undefined;
}

export function deviceStateCopy(s: DeviceState): string {
  switch (s.kind) {
    case "booting": return W.booting(s.seconds, s.step);
    case "off": return W.off;
    case "reconnecting": return W.reconnecting;
    case "bootTimedOut": return `${W.bootTimedOut}${s.reason ? ` · ${s.reason}` : ""}`;
    case "helperFailed": return `${W.helperFailed}${s.reason ? ` · ${s.reason}` : ""}`;
    case "inputFailed": return `${W.inputFailed}${s.reason ? ` · ${s.reason}` : ""}`;
    case "notDownloaded": return W.notDownloadedLine(s.size);
    case "downloading": return `${W.downloading} ${percent(s.done, s.size)}`;
    case "downloadFailed": return `${W.downloadFailed}${s.reason ? ` · ${s.reason}` : ""}`;
    case "missing": return W.missing[s.what].title;
    case "inUse": return W.inUse(s.session);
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
