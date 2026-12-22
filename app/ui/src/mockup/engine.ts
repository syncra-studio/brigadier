// The canvas's motion: camera, momentum and one rAF loop. Places go to the DOM as data attributes the theme reads with
// attr(), every frame, outside React.
export type Rect = { x: number; y: number; w: number; h: number };
export type Cam = { x: number; y: number; z: number };

/** screen = world * z + (x, y), in the stage's own pixels. */
export const cam: Cam = { x: 80, y: 120, z: 0.26 };
const cams = new Map<string, Cam>();
let stage: HTMLElement | null = null;
let world: HTMLElement | null = null;
let overlay: HTMLElement | null = null;
let shown: string | null = null;
// A flight asked for while its board wasn't shown: it flies once the board is.
const flights = new Map<string, { r: Rect; maxZ: number }>();
let camAnim: { from: Cam; to: Cam; t0: number; dur: number; ease: (t: number) => number } | null = null;
let momentum: { vx: number; vy: number; last: number } | null = null;
const tickers = new Set<(now: number) => void>();
const camListeners = new Set<() => void>();

/** Writes places as data attributes, rounded to what a screen shows. */
export function put(el: Element | null, attrs: Record<string, number | string>) {
  if (!el) return;
  for (const [key, value] of Object.entries(attrs)) {
    const text = typeof value === "number" ? String(Math.round(value * 1000) / 1000) : value;
    if (el.getAttribute(`data-${key}`) !== text) el.setAttribute(`data-${key}`, text);
  }
}

/** The shown board's stage: its camera is the one it was left with, or the first fit's. Returns whether it's new. */
export function attach(canvas: string, s: HTMLElement | null, w: HTMLElement | null, o: HTMLElement | null): boolean {
  stage = s;
  world = w;
  overlay = o;
  shown = canvas;
  camAnim = null;
  momentum = null;
  const kept = cams.get(canvas);
  if (kept) Object.assign(cam, kept);
  camListeners.forEach((fn) => fn());
  const flight = flights.get(canvas);
  flights.delete(canvas);
  if (flight) flyTo(flight.r, flight.maxZ);
  return !kept && !flight;
}
export function detach(canvas: string) {
  if (shown !== canvas) return;
  cams.set(canvas, { ...cam });
  stage = world = overlay = shown = null;
  stopLoop();
}
export const stageEl = () => stage;
export const overlayEl = () => overlay;
export const onTick = (fn: (now: number) => void) => (tickers.add(fn), () => void tickers.delete(fn));
export const onCam = (fn: () => void) => (camListeners.add(fn), () => void camListeners.delete(fn));

export const toScreen = (x: number, y: number) => ({ x: x * cam.z + cam.x, y: y * cam.z + cam.y });
export const toWorld = (sx: number, sy: number) => ({ x: (sx - cam.x) / cam.z, y: (sy - cam.y) / cam.z });
export const stageRect = () => stage?.getBoundingClientRect() ?? new DOMRect(0, 0, 1, 1);
/** A client point (event) to world. */
export function clientToWorld(cx: number, cy: number) {
  const r = stageRect();
  return toWorld(cx - r.left, cy - r.top);
}
/** A world rect to the overlay's place attributes. */
export function placeOf(r: Rect) {
  const a = toScreen(r.x, r.y);
  return { x: a.x, y: a.y, w: r.w * cam.z, h: r.h * cam.z };
}

const easeOutCubic = (t: number) => 1 - (1 - t) ** 3;

function setCam(next: Partial<Cam>) {
  Object.assign(cam, next);
  camListeners.forEach((fn) => fn());
}
export function panBy(dx: number, dy: number) {
  camAnim = null;
  setCam({ x: cam.x + dx, y: cam.y + dy });
}
export function zoomAt(sx: number, sy: number, factor: number) {
  camAnim = null;
  const z = Math.min(256, Math.max(0.02, cam.z * factor));
  const k = z / cam.z;
  setCam({ z, x: sx - (sx - cam.x) * k, y: sy - (sy - cam.y) * k });
}
export function animateCam(to: Cam, dur = 220, ease = easeOutCubic) {
  momentum = null;
  camAnim = { from: { ...cam }, to, t0: performance.now(), dur, ease };
}
/** The camera that shows `r` (world) inside the stage, `pad` screen px around, leaving room for headers and mini chat. */
export function camFor(r: Rect, pad = 40, maxZ = 4): Cam {
  const s = stageRect();
  const top = 20;
  const bottom = Math.min(164, s.height * 0.45);
  const w = s.width - pad * 2;
  const h = s.height - top - bottom - pad * 2;
  const z = Math.min(maxZ, Math.max(0.02, Math.min(w / r.w, h / r.h)));
  return { z, x: pad + (w - r.w * z) / 2 - r.x * z, y: top + pad + (h - r.h * z) / 2 - r.y * z };
}
export function flyTo(r: Rect, maxZ = 0.9) {
  animateCam(camFor({ x: r.x - 40, y: r.y - 40, w: r.w + 80, h: r.h + 80 }, 60, maxZ), 420);
}
/** Flies a canvas (`canvasOf`) to `r`, now if it's shown, else once it is. */
export function flyOn(canvas: string, r: Rect, maxZ?: number) {
  if (shown === canvas) flyTo(r, maxZ);
  else flights.set(canvas, { r, maxZ: maxZ ?? 0.9 });
}
export const startMomentum = (vx: number, vy: number) => void (momentum = { vx, vy, last: performance.now() });
export const stopMomentum = () => void (momentum = null);

// ---------- the loop ----------
let frameId = 0;
function loop(now: number) {
  frameId = 0;
  if (!shown) return;
  if (camAnim) {
    // A frame's own time can be before the start: below 0 the zoom runs off to nothing, and a page inside at no scale
    // at all has Chromium kill the window.
    const t = Math.min(1, Math.max(0, (now - camAnim.t0) / camAnim.dur));
    const e = camAnim.ease(t);
    const { from, to } = camAnim;
    // Zoom interpolated in log space, so it feels even.
    const z = Math.exp(Math.log(from.z) + (Math.log(to.z) - Math.log(from.z)) * e);
    const k = to.z === from.z ? e : (z - from.z) / (to.z - from.z);
    setCam({ z, x: from.x + (to.x - from.x) * k, y: from.y + (to.y - from.y) * k });
    if (t >= 1) camAnim = null;
  }
  if (momentum) {
    const dt = Math.min(48, now - momentum.last);
    momentum.last = now;
    const decay = Math.pow(0.92, dt / 16.7);
    momentum.vx *= decay;
    momentum.vy *= decay;
    if (Math.hypot(momentum.vx, momentum.vy) < 0.02) momentum = null;
    else setCam({ x: cam.x + momentum.vx * dt, y: cam.y + momentum.vy * dt });
  }
  put(world, { x: cam.x, y: cam.y, z: cam.z });
  put(stage, { x: cam.x, y: cam.y, z: cam.z });
  tickers.forEach((fn) => fn(now));
  frameId = requestAnimationFrame(loop);
}
export function startLoop() {
  if (frameId || !shown) return;
  frameId = requestAnimationFrame(loop);
}
export function stopLoop() {
  if (!frameId) return;
  cancelAnimationFrame(frameId);
  frameId = 0;
}
