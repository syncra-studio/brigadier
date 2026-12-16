// Numbered pin annotations on a mockup set: click anywhere on an option (in Compare or open live
// view) to drop a numbered pin with a comment pill and live pixel crop, then send all notes to chat.
import { useSyncExternalStore } from "react";

import type { Mockup } from "../../../shared/mockup";

export type MockupPin = {
  id: string;
  variant: string;
  /** Fraction of the frame's width (0..1), matching `.mockup-at` and `pointIn`. */
  x: number;
  /** Fraction of the frame's width (0..h/w), matching `.mockup-at` and `pointIn`. */
  y: number;
  text: string;
  /** What it's on in the live page, read only by main's browser/mockupPins.ts. */
  anchor?: string;
  /** Its place in the saved picture when that isn't `x`, `y`: null where the picture doesn't show it. */
  rest?: { x: number; y: number } | null;
  /** Live PNG crop captured around the pin when dropped, sent with the message. */
  crop?: Blob | null;
};

const byMockup = new Map<string, MockupPin[]>();
const listeners = new Set<() => void>();
const EMPTY: MockupPin[] = [];

const notify = () => listeners.forEach((listener) => listener());
const subscribe = (listener: () => void) => (listeners.add(listener), () => void listeners.delete(listener));

export function useMockupPins(mockupId: string): readonly MockupPin[] {
  return useSyncExternalStore(subscribe, () => byMockup.get(mockupId) ?? EMPTY);
}

export function updateMockupPins(mockupId: string, change: (pins: MockupPin[]) => MockupPin[]): void {
  const next = change(byMockup.get(mockupId) ?? []);
  if (next.length === 0) byMockup.delete(mockupId);
  else byMockup.set(mockupId, next);
  notify();
}

export function clearMockupPins(mockupId: string): void {
  if (!byMockup.has(mockupId)) return;
  byMockup.delete(mockupId);
  notify();
}

const clamp = (value: number) => Math.min(1, Math.max(0, value));

/** A point in the frame's displayed box of `size`, stored as fractions of its width (matching `.mockup-at`). */
export function pointIn(point: { x: number; y: number }, size: { width: number; height: number }): { x: number; y: number } {
  if (size.width <= 0) return { x: 0, y: 0 };
  return { x: clamp(point.x / size.width), y: Math.min(size.height / size.width, Math.max(0, point.y / size.width)) };
}

/** A note's pin number: its 1-based place across every option in the mockup set. */
export const markerNumber = (pins: readonly MockupPin[], pin: MockupPin) => pins.indexOf(pin) + 1;

type Box = { width: number; height: number };

/**
 * Where a note's box goes beside its pin inside `surface` with `margin` to spare: right of the pin
 * (`gap` from the point), else left of it, else centred below, else above.
 */
export function notePlacement(point: { x: number; y: number }, box: Box, surface: Box, gap: number, margin: number): { left: number; top: number } {
  const fitsX = (left: number) => left >= margin && left + box.width <= surface.width - margin;
  const fitsY = (top: number) => top >= margin && top + box.height <= surface.height - margin;
  // Centred over a surface too small for it, as a phone picture in Compare.
  const keep = (value: number, size: number, room: number) => (size + 2 * margin > room ? (room - size) / 2 : Math.max(margin, Math.min(value, room - margin - size)));
  const middle = point.y - box.height / 2;
  if (fitsX(point.x + gap)) return { left: point.x + gap, top: keep(middle, box.height, surface.height) };
  if (fitsX(point.x - gap - box.width)) return { left: point.x - gap - box.width, top: keep(middle, box.height, surface.height) };
  const left = keep(point.x - box.width / 2, box.width, surface.width);
  return fitsY(point.y + gap) ? { left, top: point.y + gap } : { left, top: keep(point.y - gap - box.height, box.height, surface.height) };
}

/** A spacing token ("--spacing-mockup-note") in pixels. */
export function tokenPx(name: string): number {
  const root = getComputedStyle(document.documentElement);
  return parseFloat(root.getPropertyValue(name)) * parseFloat(root.fontSize);
}

const CROP_HALF_W = 120;
const CROP_HALF_H = 85;

async function loadImage(url: string): Promise<ImageBitmap | null> {
  const element = new Image();
  element.src = url;
  return element
    .decode()
    .then(() => createImageBitmap(element))
    .catch(() => null);
}

function drawPinMark(draw: OffscreenCanvasRenderingContext2D, cx: number, cy: number, scale: number): void {
  const color = getComputedStyle(document.documentElement).getPropertyValue("--color-mockup-pin");
  draw.strokeStyle = color;
  draw.lineWidth = Math.max(2, Math.round(2 * scale));
  draw.beginPath();
  draw.arc(cx, cy, Math.round(14 * scale), 0, Math.PI * 2);
  draw.stroke();
  draw.fillStyle = color;
  draw.beginPath();
  draw.arc(cx, cy, Math.round(4 * scale), 0, Math.PI * 2);
  draw.fill();
}

/** A sent note's picture, by its name: its message shows it, the session's summary card doesn't. */
export const notePicture = (number: number, variant: string) => `Note ${number} (${variant}).png`;
export const isNotePicture = (name: string) => /^Note \d+ \([A-Z]\)\.png$/.test(name);

/** Captures a crisp live PNG crop around `(px.x, px.y)` in `layer`, falling back to `pictureUrl`. */
export async function capturePinCrop(
  layer: { left: number; top: number; width: number; height: number },
  px: { x: number; y: number },
  pictureUrl?: string | null,
): Promise<Blob | null> {
  const capture = window.brigadierShell?.captureRect;
  if (capture && layer.width > 0 && layer.height > 0) {
    const cx = Math.max(0, px.x - CROP_HALF_W);
    const cy = Math.max(0, px.y - CROP_HALF_H);
    const cw = Math.max(1, Math.min(layer.width, px.x + CROP_HALF_W) - cx);
    const ch = Math.max(1, Math.min(layer.height, px.y + CROP_HALF_H) - cy);
    // An open note isn't part of the mockup: it's out of sight while the picture is taken, once that has been drawn.
    const root = document.documentElement;
    const open = document.querySelector("[data-slot=mockup-note]");
    root.toggleAttribute("data-mockup-shot", true);
    for (let frame = 0; open && frame < 2; frame++) await new Promise(requestAnimationFrame);
    const b64 = await capture({ x: layer.left + cx, y: layer.top + cy, width: cw, height: ch }).catch(() => null);
    root.toggleAttribute("data-mockup-shot", false);
    if (b64) {
      const image = await loadImage(`data:image/png;base64,${b64}`);
      if (image) {
        try {
          const canvas = new OffscreenCanvas(image.width, image.height);
          const draw = canvas.getContext("2d");
          if (draw) {
            draw.drawImage(image, 0, 0);
            const sx = image.width / cw;
            const sy = image.height / ch;
            drawPinMark(draw, (px.x - cx) * sx, (px.y - cy) * sy, sx);
            return await canvas.convertToBlob({ type: "image/png" });
          }
        } finally {
          image.close();
        }
      }
    }
  }
  if (!pictureUrl || layer.width <= 0 || layer.height <= 0) return null;
  const image = await loadImage(pictureUrl);
  if (!image) return null;
  try {
    const fx = Math.min(1, Math.max(0, px.x / layer.width));
    const fy = Math.min(1, Math.max(0, px.y / layer.height));
    const ix = Math.round(fx * image.width);
    const iy = Math.round(fy * image.height);
    const hw = Math.round(image.width * 0.18);
    const hh = Math.round(image.height * 0.18);
    const cx = Math.max(0, ix - hw);
    const cy = Math.max(0, iy - hh);
    const cw = Math.max(1, Math.min(image.width, ix + hw) - cx);
    const ch = Math.max(1, Math.min(image.height, iy + hh) - cy);
    const canvas = new OffscreenCanvas(cw, ch);
    const draw = canvas.getContext("2d");
    if (!draw) return null;
    draw.drawImage(image, cx, cy, cw, ch, 0, 0, cw, ch);
    drawPinMark(draw, ix - cx, iy - cy, 1);
    return await canvas.convertToBlob({ type: "image/png" });
  } finally {
    image.close();
  }
}

/** Formats all numbered pins on a mockup into one clear chat message for the lead agent. */
export function formatNotesMessage(mockup: Mockup, pins: readonly MockupPin[]): string {
  const byKey = new Map(mockup.items.map((item) => [item.key, item]));
  const touched = [...new Set(pins.map((p) => p.variant))];
  const refs = touched
    .map((key) => {
      const opt = byKey.get(key);
      if (!opt) return `Option ${key}`;
      return opt.path ? `Option ${key} (${opt.name}, ${opt.path})` : `Option ${key} (${opt.name})`;
    })
    .join("; ");
  const lines = [`Notes on mockup "${mockup.title}" — ${refs}:`];
  pins.forEach((pin, idx) => {
    const opt = byKey.get(pin.variant);
    const where = opt ? `${pin.variant} · ${opt.name}` : pin.variant;
    lines.push(`${idx + 1}. [${where}] ${pin.text}`);
  });
  return lines.join("\n");
}
