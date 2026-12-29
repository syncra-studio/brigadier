// The canvas's motion: camera, momentum and one rAF loop, which runs only while something moves. Places go to the DOM as
// data attributes the theme reads with attr(), outside React.
export type Rect = { x: number; y: number; w: number; h: number };
export type Size = { w: number; h: number };
type Cam = { x: number; y: number; z: number };

/** screen = world * z + (x, y), in the stage's own pixels. */
export const cam: Cam = { x: 80, y: 120, z: 0.26 };
/** Where each canvas was left. */
const cams = new Map<string, Cam>();
/** Where the last fit put each canvas's camera: while it's still there, a new size fits again. */
const homes = new Map<string, Cam>();
let stage: HTMLElement | null = null;
let world: HTMLElement | null = null;
let shown: string | null = null;
let flight: { from: Cam; to: Cam; t0: number; dur: number } | null = null;
let momentum: { vx: number; vy: number; last: number } | null = null;
/** How fast the drag under way goes, in pixels a millisecond, and when it last moved. */
let pace = { x: 0, y: 0, at: 0 };
/** The frame asked for, if any. */
let frame = 0;
const listeners = new Set<() => void>();
const still = matchMedia("(prefers-reduced-motion: reduce)");

export const onCam = (fn: () => void) => (listeners.add(fn), () => void listeners.delete(fn));

function place() {
  for (const el of [world, stage]) {
    for (const key of ["x", "y", "z"] as const) {
      const text = String(Math.round(cam[key] * 1000) / 1000);
      if (el && el.getAttribute(`data-${key}`) !== text) el.setAttribute(`data-${key}`, text);
    }
  }
}

/** The shown canvas: its camera is the one it was left with. */
export function attach(canvas: string, s: HTMLElement, w: HTMLElement) {
  stage = s;
  world = w;
  shown = canvas;
  setCam(cams.get(canvas) ?? cam);
  place();
}
export function detach(canvas: string) {
  if (shown !== canvas) return;
  cams.set(canvas, flight?.to ?? { ...cam });
  hold();
  cancelAnimationFrame(frame);
  frame = 0;
  stage = world = shown = null;
}

function setCam(next: Partial<Cam>) {
  Object.assign(cam, next);
  listeners.forEach((fn) => fn());
  if (shown) frame ||= requestAnimationFrame(loop);
}
/** A press or a scroll stops what still moves. */
export function hold() {
  flight = momentum = null;
  pace = { x: 0, y: 0, at: performance.now() };
}
export function panBy(dx: number, dy: number) {
  flight = momentum = null;
  setCam({ x: cam.x + dx, y: cam.y + dy });
}
export function dragBy(dx: number, dy: number) {
  const now = performance.now(), dt = Math.max(1, now - pace.at);
  pace = { x: pace.x * 0.6 + (dx / dt) * 0.4, y: pace.y * 0.6 + (dy / dt) * 0.4, at: now };
  panBy(dx, dy);
}
/** The drag's end: let go on the move, the canvas goes on. */
export function letGo() {
  const { x, y, at } = pace;
  hold();
  if (performance.now() - at >= 60 || still.matches || !shown) return;
  momentum = { vx: x, vy: y, last: performance.now() };
  setCam({});
}
/** Around a point of the stage, its middle unless told. */
export function zoomBy(factor: number, sx = (stage?.clientWidth ?? 0) / 2, sy = (stage?.clientHeight ?? 0) / 2) {
  flight = momentum = null;
  const z = Math.min(256, Math.max(0.02, cam.z * factor));
  const k = z / cam.z;
  setCam({ z, x: sx - (sx - cam.x) * k, y: sy - (sy - cam.y) * k });
}
export function zoomTo100() {
  if (!stage) return;
  const x = stage.clientWidth / 2, y = stage.clientHeight / 2;
  animate({ z: 1, x: x - (x - cam.x) / cam.z, y: y - (y - cam.y) / cam.z });
}
function animate(to: Cam, dur = 220) {
  hold();
  if (still.matches || !dur) {
    setCam(to);
    return place();
  }
  flight = { from: { ...cam }, to, t0: performance.now(), dur };
  setCam({});
}
/** The room for designs in a stage, `pad` screen px around, less what headers and the chat take. */
export const roomIn = ({ clientWidth: w, clientHeight: h }: HTMLElement, pad = 40, top = 20): Size => ({ w: w - pad * 2, h: h - top - Math.min(164, h * 0.45) - pad * 2 });
/** The camera that shows `r` (world) inside the stage, at least its first `seen`: what's taller than the room starts at its top. */
function camFor(r: Rect, pad: number, maxZ: number, top = 20, seen = r.h): Cam {
  const { w, h } = roomIn(stage!, pad, top);
  const z = Math.min(maxZ, Math.max(0.02, Math.min(w / r.w, h / seen)));
  return { z, x: pad + (w - r.w * z) / 2 - r.x * z, y: top + pad + Math.max(0, (h - r.h * z) / 2) - r.y * z };
}
/** `r` in view, all of it or its first `seen`, where the canvas stays until the user moves it. `corner`: how far in the top start is taken. */
export function fitTo(r: Rect, dur?: number, corner = 0, seen = r.h) {
  if (!stage?.clientWidth || !stage.clientHeight || !r.w) return;
  let home = camFor(r, 40, 1, 20, seen);
  if (home.x < corner) home = camFor(r, 40, 1, 48, seen);
  homes.set(shown!, home);
  animate(home, dur);
}
/** Whether the canvas is still where it was fitted, or never was. */
export function atHome(): boolean {
  const home = shown && homes.get(shown), at = flight?.to ?? cam;
  return !home || (Math.hypot(at.x - home.x, at.y - home.y) < 1 && Math.abs(at.z / home.z - 1) < 0.001);
}
/** Flies to `r`, a tall one's first screen, unless it's in view, or will be once the flight under way lands. */
export function bring(r: Rect) {
  if (!stage) return;
  const { x, y, z } = flight?.to ?? cam;
  const middle = (r.x + r.w / 2) * z + x;
  if (middle > 0 && middle < stage.clientWidth && r.y * z + y < stage.clientHeight && (r.y + r.h) * z + y > 0) return;
  animate(camFor({ x: r.x - 40, y: r.y - 40, w: r.w + 80, h: Math.min(r.h, 900) + 80 }, 60, 0.9), 420);
}

// ---------- the loop ----------
function loop(now: number) {
  frame = 0;
  if (flight) {
    const { from, to, t0, dur } = flight;
    // A frame's own time can be before the start: below 0 the zoom runs off to nothing, and a page inside at no scale
    // at all has Chromium kill the window.
    const t = Math.min(1, Math.max(0, (now - t0) / dur));
    const e = 1 - (1 - t) ** 3;
    if (t >= 1) flight = null;
    // Zoom interpolated in log space, so it feels even.
    const z = Math.exp(Math.log(from.z) + (Math.log(to.z) - Math.log(from.z)) * e);
    const k = to.z === from.z ? e : (z - from.z) / (to.z - from.z);
    setCam(t >= 1 ? to : { z, x: from.x + (to.x - from.x) * k, y: from.y + (to.y - from.y) * k });
  }
  if (momentum) {
    const dt = Math.min(48, Math.max(0, now - momentum.last));
    momentum.last = now;
    const decay = Math.pow(0.92, dt / 16.7);
    momentum.vx *= decay;
    momentum.vy *= decay;
    if (Math.hypot(momentum.vx, momentum.vy) < 0.02) momentum = null;
    else setCam({ x: cam.x + momentum.vx * dt, y: cam.y + momentum.vy * dt });
  }
  place();
}
