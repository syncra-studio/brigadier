import { followLayout } from "./follow";
import { type BrowserBounds, setModal } from "./layer";

/**
 * A Browser tab's page lies beneath the app's own page (layer.ts). The app cuts a hole in itself where each
 * page shows, so the page shows through, while its menus, tooltips, popovers and dialogs, which render at the
 * end of the body outside the cut app, draw above the live page. Clicks in a hole reach its page, unless a
 * menu, popover or dialog is open, which takes every click over a page (a click beside a menu closes it).
 */

/** App layers that take every click over a page while they are open; includes popovers (SiteInfo, Autofill) so clicking the page dismisses them. */
const MODAL = "[role=dialog], [role=alertdialog], [role=menu], [role=listbox]:not(:empty), [data-slot=popover-content]";

/** A popover that leaves the page live around it, taking clicks only on itself. */
const ABOVE = "[data-above-page]";

/** Where each tab's page shows now, by tab. */
const holes = new Map<string, BrowserBounds>();
let stopFollowing: (() => void) | null = null;
let cut = "";
let sent: boolean | null = null;
/** The cut's shape: the theme clips #root to it while a page shows (theme.css's data-page-beneath). */
let shape: SVGPathElement | null = null;

/**
 * Whether an open layer of the app takes clicks: any menu, popover or dialog, not one above the page
 * (`data-above-page`, such as a page's question for the camera).
 */
function modalOpen(layers: Iterable<Element>): boolean {
  for (const layer of layers) {
    if (layer.matches(ABOVE) || layer.querySelector(ABOVE) || layer.closest(ABOVE)) continue;
    return true;
  }
  return false;
}

export type CornerRadii = { tl: number; tr: number; br: number; bl: number };

const syncListeners = new Set<() => void>();
/** Runs `listener` whenever the page hole's surface geometry updates (resize, sidebar fold, DevTools dock). */
export function onHoleSync(listener: () => void): () => void {
  syncListeners.add(listener);
  return () => void syncListeners.delete(listener);
}

type Surface = { top: number; left: number; right: number; bottom: number; radius: number };

/** Which corners of `bounds` lie flush on the `[data-slot=page-surface]` it is in and should carry its corner radius. */
export function surfaceCorners(bounds: BrowserBounds, surfaces = surfaceEdges()): CornerRadii {
  const surface = surfaces.find((each) => bounds.x > each.left - 1 && bounds.x + bounds.width < each.right + 1 && bounds.y > each.top - 1 && bounds.y + bounds.height < each.bottom + 1) ?? surfaces[0];
  if (!surface || surface.radius <= 0) return { tl: 0, tr: 0, br: 0, bl: 0 };
  const right = bounds.x + bounds.width;
  const bottom = bounds.y + bounds.height;
  const onTop = Math.abs(bounds.y - surface.top) < 1;
  const onBottom = Math.abs(bottom - surface.bottom) < 1;
  const onLeft = Math.abs(bounds.x - surface.left) < 1;
  const onRight = Math.abs(right - surface.right) < 1;
  const r = surface.radius;
  return {
    tl: onTop && onLeft ? r : 0,
    tr: onTop && onRight ? r : 0,
    br: onBottom && onRight ? r : 0,
    bl: onBottom && onLeft ? r : 0,
  };
}

/**
 * The app's clip: the whole window but the holes, as a path whose window runs one way and each
 * hole the other. Where two holes overlap (Peek over a tab's page) the second would fill the first
 * again, so what they share runs the window's way once more. Any corner flush on the page
 * surface's own corner follows its curve, so the app's corner caps stay and the page sits in the
 * surface instead of poking out square.
 */
function clipPath(
  width: number,
  height: number,
  cuts: Iterable<BrowserBounds>,
  surfaces: Surface[],
): string {
  let path = `M0 0H${width}V${height}H0Z`;
  const before: BrowserBounds[] = [];
  for (const cut of cuts) {
    for (const other of before) path += sharedPath(cut, other, surfaces);
    before.push(cut);
    const { x, y, width: w, height: h } = cut;
    const bottom = y + h;
    const right = x + w;
    const { tl, tr, br, bl } = surfaceCorners(cut, surfaces);
    path += tl ? `M${x + tl} ${y}A${tl} ${tl} 0 0 0 ${x} ${y + tl}` : `M${x} ${y}`;
    path += bl ? `V${bottom - bl}A${bl} ${bl} 0 0 0 ${x + bl} ${bottom}` : `V${bottom}`;
    path += br ? `H${right - br}A${br} ${br} 0 0 0 ${right} ${bottom - br}` : `H${right}`;
    path += tr ? `V${y + tr}A${tr} ${tr} 0 0 0 ${right - tr} ${y}Z` : `V${y}Z`;
  }
  return path;
}

/** What two holes share, run the window's way. */
function sharedPath(a: BrowserBounds, b: BrowserBounds, surfaces: Surface[]): string {
  const [x, y] = [Math.max(a.x, b.x), Math.max(a.y, b.y)];
  const [right, bottom] = [Math.min(a.x + a.width, b.x + b.width), Math.min(a.y + a.height, b.y + b.height)];
  if (right <= x || bottom <= y) return "";
  const { tl, tr, br, bl } = surfaceCorners({ x, y, width: right - x, height: bottom - y }, surfaces);
  return `M${x + tl} ${y}H${right - tr}A${tr} ${tr} 0 0 1 ${right} ${y + tr}V${bottom - br}A${br} ${br} 0 0 1 ${right - br} ${bottom}H${x + bl}A${bl} ${bl} 0 0 1 ${x} ${bottom - bl}V${y + tl}A${tl} ${tl} 0 0 1 ${x + tl} ${y}Z`;
}

/** Each visible page surface's edges and corner radius (a split shows several), read from the surface itself. */
function surfaceEdges(): Surface[] {
  const found: Surface[] = [];
  for (const element of document.querySelectorAll("[data-slot=page-surface]")) {
    const { top, left, right, bottom, width, height } = element.getBoundingClientRect();
    if (width <= 0 || height <= 0) continue;
    found.push({ top, left, right, bottom, radius: parseFloat(getComputedStyle(element).borderBottomRightRadius) || 0 });
  }
  return found;
}

/** An SVG clip, since the theme can't take a path from an attribute; nonzero is its default rule. */
function makeShape(): SVGPathElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.id = "brigadier-hole-svg";
  svg.setAttribute("aria-hidden", "true");
  const clip = document.createElementNS("http://www.w3.org/2000/svg", "clipPath");
  clip.id = "brigadier-hole";
  clip.setAttribute("clipPathUnits", "userSpaceOnUse");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  clip.append(path);
  svg.append(clip);
  document.body.append(svg);
  return path;
}

function sync() {
  const shown = holes.size > 0;
  const clip = shown ? clipPath(window.innerWidth, window.innerHeight, holes.values(), surfaceEdges()) : "";
  if (clip !== cut) {
    cut = clip;
    shape ??= makeShape();
    shape.setAttribute("d", clip);
    document.documentElement.toggleAttribute("data-page-beneath", shown);
    for (const listener of syncListeners) listener();
  }
  const modal = shown && modalOpen(document.querySelectorAll(MODAL));
  if (modal !== sent) {
    sent = modal;
    setModal(modal);
  }
}

/** The tab's page shows at `bounds` (in the window), or no longer shows (`null`). */
export function showPage(id: string, bounds: BrowserBounds | null) {
  if (bounds) holes.set(id, bounds);
  else holes.delete(id);
  // Same frame as the page's own move. Menus open and floating controls move between placements,
  // and the window resizes: heard for as long as a page shows.
  sync();
  if (holes.size > 0) stopFollowing ??= followLayout(() => [document.documentElement], sync);
  else {
    stopFollowing?.();
    stopFollowing = null;
  }
}
