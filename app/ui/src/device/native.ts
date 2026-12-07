/**
 * Device screens drawn by the app itself, on macOS (main's screens.ts, crates/panel/src/screens.m): the helper hands
 * the app the device's surface and the app shows it in a layer under the page, at the screen's place. The page keeps
 * that place in line, and is clear over it: what would paint under the screen is cut away there (theme.css
 * data-screen-*), so its overlays (the agent's cursor, rings, cut-outs) stay over it and its canvas still takes the touches.
 * Where it can't be, or fails, the view takes the H.264 stream as everywhere else, the reason logged.
 */
import { useEffect, useRef, type RefObject } from "react";

import { placed } from "./picture";

const screens = () => window.brigadier?.screens;
// Devices whose screen the app holds, and the views waiting on one.
const ready = new Set<string>();
const waiting = new Map<string, Set<() => void>>();
let service: Promise<string | null> | undefined;

/** The app's screens port, asked once for the page; null where screens can't be drawn natively, the reason logged. */
export function nativeService(): Promise<string | null> {
  const at = screens();
  if (!at) return Promise.resolve(null);
  service ??= at.service().then(
    (answer) => {
      if ("error" in answer) return (console.info(`Device screens stream: ${answer.error}`), null);
      at.onReady((device) => (ready.add(device), waiting.get(device)?.forEach((then) => then())));
      answer.ready.forEach((device) => ready.add(device));
      return answer.service;
    },
    (error) => (console.warn("Device screens stream: the app didn't answer.", error), null),
  );
  return service;
}

/** Calls `then` once the app holds `device`'s screen, at once if it does; the stop it returns. */
export function whenReady(device: string, then: () => void): () => void {
  if (ready.has(device)) return (then(), () => {});
  const all = waiting.get(device) ?? new Set();
  waiting.set(device, all.add(then));
  return () => void all.delete(then);
}

// Devices whose native screen failed in this page: their views take the stream from then on.
export const streamed = new Set<string>();
export function fallBack(device: string, reason: string) {
  console.warn(`Device ${device}'s screen streams instead: ${reason}`);
  streamed.add(device);
}

/** A native screen's stand-in picture: no pixels, only its size, so touches map and the frame fits as with frames. */
export const sized = (w: number, h: number) =>
  new VideoFrame(new Uint8Array(4), { format: "RGBA", codedWidth: 1, codedHeight: 1, displayWidth: w, displayHeight: h, timestamp: Math.round(performance.now() * 1000) });

type Rect = { x: number; y: number; w: number; h: number };
const meet = (a: Rect, b: Rect): Rect => {
  const [x, y] = [Math.max(a.x, b.x), Math.max(a.y, b.y)];
  return { x, y, w: Math.max(0, Math.min(a.x + a.w, b.x + b.w) - x), h: Math.max(0, Math.min(a.y + a.h, b.y + b.h) - y) };
};
const rectOf = (box: DOMRect): Rect => ({ x: box.left, y: box.top, w: box.width, h: box.height });
const clear = (colour: string) => /^rgba\(.*,\s*0\)$/.test(colour) || colour === "transparent";
const solid = (colour: string) => !/^rgba\(/.test(colour) && colour !== "transparent";
const channels = (colour: string) => (colour.match(/[\d.]+/g) ?? ["0", "0", "0"]).slice(0, 3).map(Number);

type Cut = Record<string, string>;
const marks = new Map<Element, Map<string, Cut>>();
const ATTRIBUTES = ["data-screen-clear", "data-screen-hole", "data-screen-under", "data-hole-x", "data-hole-y", "data-hole-w", "data-hole-h", "data-hole-r", "data-hole-colour"];
const sharedMasks = new Map<Element, string>();
let maskRules: CSSStyleSheet | undefined;
let nextMask = 0;
let pendingMasks = false;

// A shared backdrop can have overlapping cuts. Composite the colour (or mask alpha) outside their union.
function cutImage(element: Element, cuts: Cut[], colour?: string) {
  const width = element.clientWidth, height = element.clientHeight;
  const rects = cuts.map((cut) => `<rect x="${cut["data-hole-x"]}" y="${cut["data-hole-y"]}" width="${cut["data-hole-w"]}" height="${cut["data-hole-h"]}" rx="${cut["data-hole-r"]}"/>`).join("");
  const tint = colour && CSS.supports("color", colour) ? ` flood-color="${colour}"` : "";
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none"><filter id="c" filterUnits="userSpaceOnUse" x="0" y="0" width="${width}" height="${height}"><feFlood${tint} result="fill"/><feComposite in="fill" in2="SourceGraphic" operator="out"/></filter><g filter="url(#c)">${rects}</g></svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}") 0 0 / 100% 100% no-repeat`;
}

function paintSharedMask(element: Element, cuts: Cut[], colour: string | null) {
  if (cuts.length > 1 && !cuts.every((cut) => "data-screen-clear" in cut)) {
    const id = element.getAttribute("data-screen-multiple") ?? String(++nextMask);
    element.setAttribute("data-screen-multiple", id);
    const clear = cuts.some((cut) => "data-screen-clear" in cut);
    const backgrounds = cuts.filter((cut) => "data-screen-hole" in cut);
    const beneath = cuts.filter((cut) => "data-screen-under" in cut);
    const background = clear ? "background: none !important" : backgrounds.length ? `background: ${cutImage(element, backgrounds, colour ?? undefined)} !important` : "";
    const mask = beneath.length ? `mask: ${cutImage(element, beneath)} padding-box` : "";
    sharedMasks.set(element, `[data-screen-multiple="${id}"] { ${background}; ${mask}; }`);
  } else if (sharedMasks.delete(element)) {
    element.removeAttribute("data-screen-multiple");
  } else return false;
  if (!pendingMasks) {
    pendingMasks = true;
    queueMicrotask(() => {
      pendingMasks = false;
      if (!maskRules) {
        maskRules = new CSSStyleSheet();
        document.adoptedStyleSheets = [...document.adoptedStyleSheets, maskRules];
      }
      maskRules.replaceSync([...sharedMasks.values()].join("\n"));
    });
  }
  return sharedMasks.has(element);
}

function mark(element: Element, view: string, attributes: Cut | null) {
  const each = marks.get(element) ?? new Map<string, Cut>();
  if (attributes) each.set(view, attributes);
  else each.delete(view);
  // Its own colour, read before any mark cleared it.
  const cuts = [...each.values()];
  const colour = element.getAttribute("data-hole-colour") ?? cuts[0]?.["data-hole-colour"] ?? null;
  for (const name of ATTRIBUTES) element.removeAttribute(name);
  const shared = paintSharedMask(element, cuts, colour);
  const last = cuts.at(-1);
  if (!last) return void marks.delete(element);
  marks.set(element, each);
  if (shared) {
    if (colour) element.setAttribute("data-hole-colour", colour);
    return;
  }
  for (const [name, value] of Object.entries({ ...last, ...(colour && { "data-hole-colour": colour }) })) element.setAttribute(name, value);
}
const colourOf = (element: Element) => element.getAttribute("data-hole-colour") ?? getComputedStyle(element).backgroundColor;

/**
 * An element's own pixels, which a device's frame turns and scales: its quarter turns clockwise (its and its
 * ancestors' rotations), scale, centre in the window and laid-out size; `inside` maps a rect of the window into them.
 */
function frameOf(element: Element) {
  let degrees = 0;
  for (let each: Element | null = element; each; each = each.parentElement) {
    const style = getComputedStyle(each);
    const turned = /^(-?[\d.]+)deg$/.exec(style.rotate);
    if (turned) degrees += Number(turned[1]);
    if (style.transform !== "none") {
      const m = new DOMMatrix(style.transform);
      degrees += (Math.atan2(m.b, m.a) * 180) / Math.PI;
    }
  }
  const turn = (((Math.round(degrees / 90) % 4) + 4) % 4) as 0 | 1 | 2 | 3;
  const box = element.getBoundingClientRect();
  const [w, h] = element instanceof HTMLElement ? [element.offsetWidth, element.offsetHeight] : [element.clientWidth, element.clientHeight];
  const scale = w ? (turn % 2 ? box.height : box.width) / w : 1;
  const [cx, cy] = [box.left + box.width / 2, box.top + box.height / 2];
  // A point of the window in its pixels: back from its centre, turned back, unscaled.
  const point = (x: number, y: number): [number, number] => {
    const [dx, dy] = [(x - cx) / scale, (y - cy) / scale];
    const [u, v] = turn === 0 ? [dx, dy] : turn === 1 ? [dy, -dx] : turn === 2 ? [-dx, -dy] : [-dy, dx];
    return [u + w / 2, v + h / 2];
  };
  const inside = (at: Rect): Rect => {
    const [[x1, y1], [x2, y2]] = [point(at.x, at.y), point(at.x + at.w, at.y + at.h)];
    return { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) };
  };
  return { turn, scale, box, inside };
}

/**
 * What paints under `screen` at `at`: its ancestors, and what comes before each in the page, where it meets the rect;
 * with how each is cut. An ancestor in the page's own colour is only cleared, which any number of screens share;
 * another ancestor keeps its background round a `hole`; what comes before is masked `under` it, whatever it paints.
 */
function under(screen: Element, at: Rect, radius: number, base: string, skip: Element | null): Map<Element, Record<string, string>> {
  const found = new Map<Element, Record<string, string>>();
  const hole = (element: Element, kind: string) => {
    // In its own pixels, from inside its border, as its background and mask are placed.
    const { scale, inside } = frameOf(element);
    const own = inside(at);
    const [left, top] = element instanceof HTMLElement ? [element.clientLeft, element.clientTop] : [0, 0];
    const n = (value: number) => String(Math.round(value * 100) / 100);
    found.set(element, {
      [`data-screen-${kind}`]: "",
      "data-hole-x": n(own.x - left),
      "data-hole-y": n(own.y - top),
      "data-hole-w": n(own.w),
      "data-hole-h": n(own.h),
      "data-hole-r": n(radius / scale),
      "data-hole-colour": colourOf(element),
    });
  };
  const paints = (element: Element) => {
    const style = getComputedStyle(element);
    return !clear(colourOf(element)) || (style.backgroundImage !== "none" && !element.matches("[data-screen-clear], [data-screen-multiple]"));
  };
  const shown = (element: Element) => {
    const style = getComputedStyle(element);
    return element !== skip && element.getBoundingClientRect().width > 0 && style.visibility !== "hidden" && style.display !== "none";
  };
  // Where an element paints among its siblings: negative z-index, then the page's flow, then positioned ones by z-index.
  const level = (element: Element) => {
    const style = getComputedStyle(element);
    const z = Number(style.zIndex);
    if (style.position === "static") return 0;
    return Number.isNaN(z) || z === 0 ? 1 : z < 0 ? z - 1 : z + 1;
  };
  const meets = (element: Element, rect: Rect) => {
    const met = meet(rectOf(element.getBoundingClientRect()), rect);
    return met.w > 0 && met.h > 0;
  };
  // From the top: an ancestor in the page's colour is only cleared while what it covers is that colour too, so every
  // painting one above it was cleared and nothing painted under it lies there. Text, borders and shadows paint too:
  // what's under is cut whole, not only what has a background.
  const chain: [Element, Element][] = [];
  for (let child: Element = screen, parent = screen.parentElement; parent; child = parent, parent = parent.parentElement) chain.unshift([parent, child]);
  let clearable = true;
  for (const [parent, child] of chain) {
    if (paints(parent)) {
      // A gradient of one colour throughout is that colour.
      const flat = /^(none(,\s*)?)+$/.test(getComputedStyle(parent).backgroundImage.replaceAll(/linear-gradient\(([^()]*\([^()]*\))(,\s*\1)*\)/g, "none"));
      if (clearable && flat && channels(colourOf(parent)).join() === channels(base).join()) found.set(parent, { "data-screen-clear": "", "data-hole-colour": colourOf(parent) });
      else (hole(parent, "hole"), (clearable = false));
    }
    const box = rectOf(child.getBoundingClientRect());
    const [own, after] = [level(child), new Set<Element>()];
    for (let sibling = child.nextElementSibling; sibling; sibling = sibling.nextElementSibling) after.add(sibling);
    for (const sibling of parent.children) {
      // Under the screen's branch: lower, or as high and before it.
      const low = level(sibling);
      if (sibling === child || !shown(sibling) || low > own || (low === own && after.has(sibling))) continue;
      if (meets(sibling, at)) hole(sibling, "under");
      if (meets(sibling, box)) clearable = false;
    }
  }
  return found;
}

/**
 * Shows `device`'s screen natively behind `canvas` (the view's touch surface) while `device` is set: its place, the
 * part of it not scrolled or cut away, its corners and `turn`, kept in line as the page moves; `wanted` says whether
 * any of it is in sight, so the helper hands the screen over only then. `again` changing (the screen's size or turn) places it anew.
 */
export function useNativeScreen(device: string | undefined, canvas: RefObject<HTMLCanvasElement | null>, turn: RefObject<{ turn: number }>, wanted: (yes: boolean) => void, again: unknown, failed: (reason: string) => void) {
  const kicked = useRef<() => void>(undefined);
  useEffect(() => {
    const to = screens();
    if (!device || !to) return;
    const id = crypto.randomUUID();
    const stopFailure = to.onFailure((view, reason) => { if (view === id) failed(reason); });
    let [last, seen, cut, frames, running] = ["", true, new Map<Element, Record<string, string>>(), 0, 0];
    const uncut = () => (cut.forEach((_, element) => mark(element, id, null)), (cut = new Map()));
    const hide = () => {
      if (last) to.hide(id), uncut();
      last = "";
    };
    const see = (yes: boolean) => yes !== seen && wanted((seen = yes));
    const sync = (): boolean => {
      const view = canvas.current;
      if (!view?.isConnected || document.hidden || !view.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return (hide(), see(false), false);
      const at = placed(view);
      const rect = { x: at.left, y: at.top, w: at.width, h: at.height };
      // Cut to the window and to each ancestor that clips; its corners are the nearest clipping one's.
      let clip = meet(rect, { x: 0, y: 0, w: innerWidth, h: innerHeight });
      let [radius, round]: [number, Element | null] = [0, null];
      for (let each = view.parentElement; each; each = each.parentElement) {
        const style = getComputedStyle(each);
        if (style.overflowX === "visible" && style.overflowY === "visible") continue;
        // Inside its border, unless turned: then its box, near enough.
        const { turn: turned, scale, box } = frameOf(each);
        const inner = { x: box.left + each.clientLeft * scale, y: box.top + each.clientTop * scale, w: each.clientWidth * scale, h: each.clientHeight * scale };
        clip = meet(clip, turned ? rectOf(box) : inner);
        if (!round && parseFloat(style.borderTopLeftRadius)) [radius, round] = [parseFloat(style.borderTopLeftRadius) * scale, each];
      }
      see(clip.w > 0 && clip.h > 0);
      if (!seen) return (hide(), false);
      const pip = view.closest("[data-place=pip]");
      const order = pip ? 1 + [...document.querySelectorAll("[data-place=pip]")].indexOf(pip) : 0;
      const key = JSON.stringify([rect, clip, radius, turn.current.turn, devicePixelRatio, order]);
      if (key === last) return false;
      const root = document.body ?? document.documentElement;
      const base = colourOf(root);
      // Cut only where it shows: a part scrolled away leaves what's over it (a header, a toolbar) be. Its corners are
      // round only while none is cut away.
      const whole = Math.abs(clip.w - rect.w) < 0.5 && Math.abs(clip.h - rect.h) < 0.5;
      const found = under(view, clip, whole ? radius : 0, base, view.previousElementSibling);
      for (const element of cut.keys()) if (!found.has(element)) mark(element, id, null);
      found.forEach((attributes, element) => mark(element, id, attributes));
      cut = found;
      // Behind its rounded corners, what's under the clipping element: the nearest cut outside it.
      const outside = [...found.keys()].find((element) => round && !round.contains(element) && element !== round && solid(colourOf(element)));
      const colour = channels(outside ? colourOf(outside) : base);
      to.show({ id, device, rect: [rect.x, rect.y, rect.w, rect.h], clip: [clip.x, clip.y, clip.w, clip.h], radius, turn: turn.current.turn, colour, base: channels(base), order });
      last = key;
      return true;
    };
    // Kept in line frame by frame while anything may move it, then idle once it's been still a moment.
    const frame = () => {
      frames = sync() ? 0 : frames + 1;
      running = frames < 20 ? requestAnimationFrame(frame) : 0;
    };
    const kick = () => {
      frames = 0;
      if (!running) running = requestAnimationFrame(frame);
    };
    const resized = new ResizeObserver(kick);
    if (canvas.current) resized.observe(canvas.current);
    const changed = new MutationObserver(kick);
    changed.observe(document.documentElement, { attributes: true, childList: true, subtree: true });
    const events = ["scroll", "resize", "transitionrun", "transitionstart", "animationstart", "visibilitychange"];
    for (const name of events) addEventListener(name, kick, { capture: true, passive: true });
    kick();
    kicked.current = kick;
    return () => {
      kicked.current = undefined;
      stopFailure();
      cancelAnimationFrame(running);
      resized.disconnect();
      changed.disconnect();
      for (const name of events) removeEventListener(name, kick, { capture: true });
      hide();
    };
  }, [device, canvas, turn, wanted, failed]);
  useEffect(() => kicked.current?.(), [again]);
}
