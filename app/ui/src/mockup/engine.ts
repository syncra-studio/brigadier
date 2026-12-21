// The canvas's motion: camera, one rAF loop, agent cursors, flashes and wipes. Places go to the DOM as data
// attributes the theme reads with attr(), every frame, outside React.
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
export function attach(session: string, s: HTMLElement | null, w: HTMLElement | null, o: HTMLElement | null): boolean {
  stage = s;
  world = w;
  overlay = o;
  shown = session;
  camAnim = null;
  momentum = null;
  const kept = cams.get(session);
  if (kept) Object.assign(cam, kept);
  camListeners.forEach((fn) => fn());
  const flight = flights.get(session);
  flights.delete(session);
  if (flight) flyTo(flight.r, flight.maxZ);
  return !kept && !flight;
}
export function detach(session: string) {
  if (shown !== session) return;
  cams.set(session, { ...cam });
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

const minJerk = (t: number) => t * t * t * (10 - 15 * t + 6 * t * t);
const easeOutCubic = (t: number) => 1 - (1 - t) ** 3;
const easeInOut = (t: number) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2);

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
/** The camera that shows `r` (world) inside the stage, `pad` screen px around, leaving room for the chrome. */
export function camFor(r: Rect, pad = 40, maxZ = 4): Cam {
  const s = stageRect();
  // Clear of the tool rail at the left and the zoom pill below.
  const dock = { left: 64, right: 0, top: 16, bottom: 56 };
  const camIn = (e: typeof dock): Cam => {
    const w = s.width - e.left - e.right - pad * 2;
    const h = s.height - e.bottom - e.top - pad * 2;
    const z = Math.min(maxZ, Math.max(0.02, Math.min(w / r.w, h / r.h)));
    return { z, x: e.left + pad + (w - r.w * z) / 2 - r.x * z, y: e.top + pad + (h - r.h * z) / 2 - r.y * z };
  };
  const chat = stage?.parentElement?.querySelector("[data-minichat]")?.firstElementChild?.getBoundingClientRect();
  if (!chat?.height) return camIn(dock);
  // Room for the minichat where it is now (open, a bar or the logo): above or below it, up to 45% of the stage, or beside it
  // when it keeps to a side; whichever shows the frames bigger.
  const room = (px: number) => Math.min(s.height * 0.45, px + 12);
  const across =
    chat.top + chat.height / 2 > s.top + s.height / 2
      ? camIn({ ...dock, bottom: Math.max(dock.bottom, room(s.bottom - chat.top)) })
      : camIn({ ...dock, top: Math.max(dock.top, room(chat.bottom - s.top)) });
  const right = s.right - chat.left + 12;
  const left = chat.right - s.left + 12;
  const side =
    right <= s.width * 0.45 ? camIn({ ...dock, right }) : left <= s.width * 0.45 ? camIn({ ...dock, left: Math.max(dock.left, left) }) : null;
  return side && side.z > across.z ? side : across;
}
export function flyTo(r: Rect, maxZ = 0.9) {
  animateCam(camFor({ x: r.x - 40, y: r.y - 40, w: r.w + 80, h: r.h + 80 }, 60, maxZ), 420);
}
/** Flies `session`'s board to `r`, now if it's shown, else once it is. */
export function flyOn(session: string, r: Rect, maxZ?: number) {
  if (shown === session) flyTo(r, maxZ);
  else flights.set(session, { r, maxZ: maxZ ?? 0.9 });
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

// ---------- agent cursors ----------
type Move = { fx: number; fy: number; tx: number; ty: number; ux: number; uy: number; arc: number; t0: number; dur: number; glide: boolean; done: () => void };

export class Cursor {
  x = 0;
  y = 0;
  el: HTMLElement | null = null;
  arrow: SVGElement | null = null;
  opacity = 0;
  target = 0;
  fadeMs = 200;
  move: Move | null = null;
  wanderAt = 0;
  idleSince = 0;
  anchor = { x: 0, y: 0 };
  squishAt = -1;
  active = false;
  endAt = 0;

  bind(el: HTMLElement | null) {
    this.el = el;
    this.arrow = el?.querySelector("svg") ?? null;
  }
  show(x?: number, y?: number) {
    if (x !== undefined && y !== undefined && this.opacity < 0.05) {
      this.x = x;
      this.y = y;
    }
    this.anchor = { x: this.x, y: this.y };
    this.active = true;
    this.endAt = 0;
    this.target = 1;
    this.fadeMs = 200;
    this.idleSince = performance.now();
  }
  /** Its agent ended: it holds 5s, then fades over 1.5s. */
  end() {
    if (!this.active) return;
    this.active = false;
    this.endAt = performance.now() + 5000;
  }
  moveTo(tx: number, ty: number, quick = false): Promise<void> {
    if (!this.active) this.show();
    const dist = Math.hypot(tx - this.x, ty - this.y) * cam.z;
    let dur = Math.min(0.85, 0.24 + 0.08 * Math.log2(1 + dist / 24)) * (0.85 + Math.random() * 0.3) * 1000;
    if (quick) dur *= 0.6;
    const ux = this.x + (tx - this.x) * 0.955;
    const uy = this.y + (ty - this.y) * 0.955;
    const arc = (Math.random() < 0.5 ? -1 : 1) * Math.random() * 0.07 * Math.hypot(tx - this.x, ty - this.y);
    this.move?.done();
    return new Promise((done) => {
      this.move = { fx: this.x, fy: this.y, tx, ty, ux, uy, arc, t0: performance.now(), dur, glide: dist > 60, done };
    });
  }
  squish() {
    this.squishAt = performance.now();
  }
  tick(now: number) {
    if (this.endAt && now > this.endAt) {
      this.target = 0;
      this.fadeMs = 1500;
      this.endAt = 0;
    }
    const step = 16.7 / this.fadeMs;
    this.opacity = this.target > this.opacity ? Math.min(this.target, this.opacity + step) : Math.max(this.target, this.opacity - step);
    const m = this.move;
    if (m) {
      const t = Math.min(1, (now - m.t0) / m.dur);
      let px: number;
      let py: number;
      if (!m.glide) {
        const e = minJerk(t);
        px = m.fx + (m.tx - m.fx) * e;
        py = m.fy + (m.ty - m.fy) * e;
      } else if (t < 0.78) {
        const e = minJerk(t / 0.78);
        px = m.fx + (m.ux - m.fx) * e;
        py = m.fy + (m.uy - m.fy) * e;
      } else {
        const e = easeOutCubic((t - 0.78) / 0.22);
        px = m.ux + (m.tx - m.ux) * e;
        py = m.uy + (m.ty - m.uy) * e;
      }
      // A slight sideways arc.
      const dx = m.tx - m.fx;
      const dy = m.ty - m.fy;
      const len = Math.hypot(dx, dy) || 1;
      const bow = Math.sin(Math.PI * Math.min(1, t / 0.9)) * m.arc;
      this.x = px + (-dy / len) * bow;
      this.y = py + (dx / len) * bow;
      if (t >= 1) {
        this.x = m.tx;
        this.y = m.ty;
        this.move = null;
        this.idleSince = now;
        this.wanderAt = now + 800 + Math.random() * 800;
        m.done();
      }
    } else if (this.active && now - this.idleSince > 800 && now > this.wanderAt) {
      // Idle wander: up to 7px, within 10px of where it rests.
      const r = (Math.random() * 7) / cam.z;
      const a = Math.random() * Math.PI * 2;
      let nx = this.x + Math.cos(a) * r;
      let ny = this.y + Math.sin(a) * r;
      const lim = 10 / cam.z;
      const ox = nx - this.anchor.x;
      const oy = ny - this.anchor.y;
      const d = Math.hypot(ox, oy);
      if (d > lim) {
        nx = this.anchor.x + (ox / d) * lim;
        ny = this.anchor.y + (oy / d) * lim;
      }
      const anchor = { ...this.anchor };
      this.move = { fx: this.x, fy: this.y, tx: nx, ty: ny, ux: nx, uy: ny, arc: 0, t0: now, dur: 700, glide: false, done: () => void (this.anchor = anchor) };
      this.wanderAt = now + 1500 + Math.random() * 2000 + 700;
    }
    const p = toScreen(this.x, this.y);
    put(this.el, { x: p.x, y: p.y, o: this.opacity });
    const st = (now - this.squishAt) / 160;
    put(this.arrow, { k: st >= 0 && st < 1 ? 1 - 0.08 * Math.sin(Math.PI * st) : 1 });
  }
}

/** Each agent's cursor, by its worker id. */
const cursors = new Map<string, Cursor>();
export function cursorOf(agent: string): Cursor {
  let cursor = cursors.get(agent);
  if (!cursor) cursors.set(agent, (cursor = new Cursor()));
  return cursor;
}
onTick((now) => cursors.forEach((cursor) => cursor.tick(now)));

// ---------- flashes, wipes, scan lines ----------
/** `clip` is the frame it belongs to: nothing of it draws outside. */
type Fx = { el: HTMLElement; rect: () => Rect; clip: () => Rect | null; tick: (now: number) => boolean };
const effects = new Set<Fx>();
onTick((now) => {
  for (const fx of effects) {
    const r = placeOf(fx.rect());
    const c = fx.clip();
    const f = c ? placeOf(c) : null;
    put(fx.el, f ? { ...r, ct: f.y - r.y, cr: r.x + r.w - f.x - f.w, cb: r.y + r.h - f.y - f.h, cl: f.x - r.x } : r);
    if (!fx.tick(now)) {
      fx.el.remove();
      effects.delete(fx);
    }
  }
});
export function clearEffects() {
  for (const fx of effects) fx.el.remove();
  effects.clear();
}
function made(className: string, color: string, parent: HTMLElement) {
  const el = document.createElement("div");
  el.className = className;
  el.dataset.groupColor = color;
  parent.appendChild(el);
  return el;
}

/** A box in the agent's colour shrinks in from +35px to +5px over 200ms, holds, fades 300ms; a read sweeps a scan line. */
export function flash(rect: () => Rect, color: string, kind: "read" | "write", clip: () => Rect | null = () => null): Promise<void> {
  if (!overlay) return Promise.resolve();
  const el = made("fx-flash board-place", color, overlay);
  const box = made("fx-flash-box", color, el);
  const scan = kind === "read" ? made("fx-scan", color, el) : null;
  const hold = kind === "read" ? 1500 : 400;
  const t0 = performance.now();
  return new Promise((done) => {
    effects.add({
      el,
      rect,
      clip,
      tick: (now) => {
        const t = now - t0;
        put(box, { off: 35 - 30 * easeOutCubic(Math.min(1, t / 200)) });
        put(el, { o: t > 200 + hold ? 1 - Math.min(1, (t - 200 - hold) / 300) : Math.min(1, t / 120) });
        put(scan, { t: easeInOut(Math.min(1, Math.max(0, (t - 150) / (hold + 50)))) });
        if (t <= 500 + hold) return true;
        done();
        return false;
      },
    });
  });
}

/**
 * A dashed box wipes open from the top-left over 520ms, then breathes with a "Generating: name" label until `close`,
 * which flashes it done (0.9s) and fades it.
 */
export function wipe(rect: () => Rect, color: string, label?: string, clip: () => Rect | null = () => null): { close: () => void } {
  if (!overlay) return { close: () => {} };
  const el = made("fx-wipe board-place", color, overlay);
  const box = made("fx-wipe-box", color, el);
  if (label) made("fx-gen", color, el).textContent = `Generating: ${label}`;
  const t0 = performance.now();
  let closeAt = 0;
  effects.add({
    el,
    rect,
    clip,
    tick: (now) => {
      const t = Math.min(1, (now - t0) / 520);
      put(box, { e: easeOutCubic(t) });
      if (t >= 1) el.classList.add("open");
      if (!closeAt) return true;
      const k = (now - closeAt) / 900;
      put(el, { o: k < 0.4 ? 1 : 1 - (k - 0.4) / 0.6 });
      return k < 1;
    },
  });
  return {
    close: () => {
      if (closeAt) return;
      closeAt = performance.now();
      el.classList.add("done");
    },
  };
}
