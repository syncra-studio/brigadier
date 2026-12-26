// What shows over a tab an agent drives: its cursor named by what it does, the take-over shield and its glow, and the
// slot at the page's bottom, clear of a site's own header and menus, for the pill that says who works here, with Stop and Take over (toolbar-parts.tsx's
// AgentPill), as Claude in Chrome's [D894 D902]. Drawn in the app, never in the page: the page
// can't see it, and a picture of the page doesn't have it.
//
// The shield is the only way the user's input is told from the agent's. Debugger input is trusted to the page and
// runs through the same paths as a real click, so nothing can tell them apart after the fact. A plain element above
// the page takes the user's click or key and adds the pill's Take over, so nothing is taken silently
// [D779]; the wheel still scrolls the page. The agent's input goes under it. The layer lies under #root like the
// pages, so the app's own menus stay above it, and it is a sibling of the tab layer so the page layer's children
// stay exactly the pages. Where each part shows is in data attributes the theme reads (theme.css's
// #brigadier-agent-layer), with the cursor's fixed colours: it lies over any site.
import { useSyncExternalStore } from "react";

import { tabAnywhere, tabsOf } from "../shell/tab-store";
import { onHoleSync, surfaceCorners } from "./hole";
import type { BrowserBounds } from "./layer";

type Overlay = {
  frame: HTMLDivElement;
  pill: HTMLDivElement;
  cursor: HTMLDivElement | null;
  name: HTMLSpanElement | null;
  at: { x: number; y: number } | null;
  placed: BrowserBounds | null;
  shielded: boolean;
  onUsed: () => void;
  onStop: () => void;
  onWheel: (at: { x: number; y: number; deltaX: number; deltaY: number }) => void;
};

const overlays = new Map<string, Overlay>();
let layer: HTMLDivElement | null = null;

/**
 * What the app shows of a driven tab (its pill, the tab bar's group, its cursor's words): which tabs an agent holds,
 * what it does in each now, and how often the user's click on its page asked for Take over.
 */
const doings = new Map<string, string>();
const resting = new Map<string, ReturnType<typeof setTimeout>>();
const lit = new Map<string, number>();
let held = new Set<string>();
const listeners = new Set<() => void>();
function changed(): void {
  held = new Set(overlays.keys());
  for (const listener of listeners) listener();
}
const subscribe = (listener: () => void) => (listeners.add(listener), () => void listeners.delete(listener));
/** Hears which tabs agents hold, at each change. */
export const onHoldsChanged = (listener: (held: ReadonlySet<string>) => void) => subscribe(() => listener(held));
/** Whether an agent holds any of tabs `ids` now: a shield is up over it. */
export const useAgentHoldsAny = (ids: readonly string[]): boolean => useSyncExternalStore(subscribe, () => ids.some((id) => held.has(id)));
/** Whether an agent's shield is up over tab `id`: the user's wheels reach its page only as the shield passes them on. */
export const agentShields = (id: string): boolean => overlays.get(id)?.shielded === true;
/** How many times the user's click or key on tab `id`'s page asked for Take over: each one focuses it. */
export const useAgentLit = (id: string): number => useSyncExternalStore(subscribe, () => lit.get(id) ?? 0);
/** Where tab `id`'s pill goes while an agent holds it: a slot at its page's bottom, in the app; null when no one holds it. */
export const useAgentPillSlot = (id: string): HTMLDivElement | null => useSyncExternalStore(subscribe, () => overlays.get(id)?.pill ?? null);
/** What the agent does in tab `id` now ("Clicking"), while it holds it; null once it rests between its steps. */
export const useAgentDoing = (id: string): string | null => useSyncExternalStore(subscribe, () => (held.has(id) ? (doings.get(id) ?? null) : null));

/** The agent does `action` in tab `id` now, or nothing (null): its last one stays a second, so quick calls in a row don't blink. */
export function agentDoing(id: string, action: string | null): void {
  clearTimeout(resting.get(id));
  resting.delete(id);
  if (!action) {
    if (!doings.has(id)) return;
    resting.set(id, setTimeout(() => (resting.delete(id), doings.delete(id), changed()), 1000));
    return;
  }
  const same = doings.get(id) === action;
  doings.set(id, action);
  // The cursor says it, as Chrome's; before its first move it waits at the page's bottom left.
  const overlay = overlays.get(id);
  if (overlay) {
    const cursor = cursorOf(id, overlay, action);
    if (!overlay.at && overlay.placed) moveTo(overlay, cursor, { x: 24, y: overlay.placed.height - 48 });
  }
  if (!same) changed();
}

/** Take over, from the pill: the tab is the user's until they hand it back. */
export const takeOver = (id: string) => overlays.get(id)?.onUsed();
/** Stop, from the pill: the tab is the user's for good, as Take back. */
export const stopDriving = (id: string) => overlays.get(id)?.onStop();

export function installAgentOverlays(): void {
  layer = document.createElement("div");
  layer.id = "brigadier-agent-layer";
  document.getElementById("brigadier-tab-layer")?.after(layer);
  onHoleSync(() => {
    for (const overlay of overlays.values()) placeFrame(overlay);
  });
  // The keyboard can't reach a page under a shield by Tab or by anything else in the app: the shield takes it.
  document.addEventListener("focusin", (event) => {
    if (!(event.target instanceof HTMLElement) || event.target.tagName !== "WEBVIEW") return;
    const tab = event.target.dataset.tab;
    const overlay = tab ? overlays.get(tab) : undefined;
    if (overlay?.shielded) overlay.frame.focus({ preventScroll: true });
  });
}

/** Puts `element` at `x`, `y` of its parent. */
function at(element: HTMLElement, { x, y }: { x: number; y: number }): void {
  element.dataset.x = String(x);
  element.dataset.y = String(y);
}

/** Room the cursor's longest name takes to its right, and the name below it (theme.css's .brigadier-agent-name). */
const NAME_ROOM = { width: 200, height: 36 };

/** The cursor stands at `to`, its name on the side of it the page has room for. */
function moveTo(overlay: Overlay, cursor: HTMLElement, to: { x: number; y: number }): void {
  overlay.at = to;
  at(cursor, to);
  cursor.toggleAttribute("data-flip", overlay.placed !== null && to.x > overlay.placed.width - NAME_ROOM.width && to.x > overlay.placed.width / 2);
  cursor.toggleAttribute("data-up", overlay.placed !== null && to.y > overlay.placed.height - NAME_ROOM.height);
}

const setData = (el: HTMLElement, key: string, value: string) => {
  if (el.dataset[key] !== value) el.dataset[key] = value;
};

function placeFrame({ frame, placed }: Overlay): void {
  const shown = placed !== null;
  if (frame.hasAttribute("data-shown") !== shown) frame.toggleAttribute("data-shown", shown);
  if (!placed) return;
  setData(frame, "left", String(placed.x));
  setData(frame, "top", String(placed.y));
  setData(frame, "width", String(placed.width));
  setData(frame, "height", String(placed.height));
  const { tl, tr, br, bl } = surfaceCorners(placed);
  setData(frame, "tl", String(tl));
  setData(frame, "tr", String(tr));
  setData(frame, "br", String(br));
  setData(frame, "bl", String(bl));
}

const syncGroupColor = (id: string, element: HTMLElement) => {
  const found = tabAnywhere(id);
  const color = found?.tab.driver ? tabsOf(found.owner).groups[found.tab.driver]?.color : undefined;
  if (color) setData(element, "groupColor", color);
  else if ("groupColor" in element.dataset) delete element.dataset.groupColor;
};

/** A driven tab's overlay: `onUsed` hears Take over, `onStop` Stop, `onWheel` the user's scrolling. */
export function raiseShield(id: string, page: HTMLElement, bounds: BrowserBounds | null, onUsed: () => void, onWheel: Overlay["onWheel"], onStop: () => void): void {
  let overlay = overlays.get(id);
  if (!overlay) {
    const frame = document.createElement("div");
    frame.className = "brigadier-agent-frame";
    frame.tabIndex = -1;
    frame.dataset.agentTab = id;
    const pill = document.createElement("div");
    pill.className = "brigadier-agent-pill";
    frame.append(pill);
    overlay = { frame, pill, cursor: null, name: null, at: null, placed: bounds, shielded: false, onUsed, onWheel, onStop };
    overlays.set(id, overlay);
    const own = overlay;
    // The user's click or key on the page doesn't reach it: pulses and focuses the pill's Take over button. A shortcut is the app's.
    const take = (event: Event) => {
      if (!own.shielded || pill.contains(event.target as Node) || (event instanceof KeyboardEvent && (event.metaKey || event.ctrlKey))) return;
      event.preventDefault();
      event.stopPropagation();
      lit.set(id, (lit.get(id) ?? 0) + 1);
      changed();
    };
    frame.addEventListener("pointerdown", take);
    frame.addEventListener("keydown", take);
    frame.addEventListener("wheel", (event) => {
      if (!own.shielded) return;
      const rect = frame.getBoundingClientRect();
      own.onWheel({ x: event.clientX - rect.left, y: event.clientY - rect.top, deltaX: event.deltaX, deltaY: event.deltaY });
    }, { passive: true });
    layer?.append(frame);
    changed();
  }
  syncGroupColor(id, overlay.frame);
  overlay.onUsed = onUsed;
  overlay.onWheel = onWheel;
  overlay.onStop = onStop;
  overlay.placed = bounds;
  placeFrame(overlay);
  overlay.shielded = true;
  overlay.frame.toggleAttribute("data-shielded", true);
  // The keyboard was in the page: its first key is the user's too, so the shield holds it from here.
  if (document.activeElement === page) overlay.frame.focus({ preventScroll: true });
}

/**
 * The shield goes and the cursor with it: the tab is the user's now, or no one drives it. When the agent lets go,
 * `fade` keeps a still copy of the pill and the glow fading out briefly, never intercepting clicks [D909].
 */
export function dropOverlay(id: string, fade = false): void {
  const overlay = overlays.get(id);
  clearTimeout(resting.get(id));
  resting.delete(id);
  doings.delete(id);
  if (!overlay) return;
  if (fade && overlay.frame.hasAttribute("data-shown") && !stillMotion()) {
    const ghost = overlay.frame.cloneNode(true) as HTMLDivElement;
    ghost.toggleAttribute("data-fading", true);
    overlay.frame.after(ghost);
    setTimeout(() => ghost.remove(), 380);
  }
  overlay.frame.remove();
  overlays.delete(id);
  lit.delete(id);
  changed();
}

export function placeOverlay(id: string, bounds: BrowserBounds | null): void {
  const overlay = overlays.get(id);
  if (!overlay) return;
  overlay.placed = bounds;
  placeFrame(overlay);
}

const stillMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

const ARROW = `<svg width="20" height="22" viewBox="0 0 20 22" aria-hidden="true"><path d="M2 1.5 L2 17.5 L6.4 13.6 L9.3 20 L12.2 18.7 L9.4 12.4 L15.4 12.2 Z"/></svg>`;

function cursorOf(id: string, overlay: Overlay, label: string): HTMLDivElement {
  if (!overlay.cursor) {
    const cursor = document.createElement("div");
    cursor.className = "brigadier-agent-cursor";
    cursor.dataset.agentCursor = "";
    cursor.innerHTML = ARROW;
    const name = document.createElement("span");
    name.className = "brigadier-agent-name";
    cursor.append(name);
    overlay.frame.append(cursor);
    overlay.cursor = cursor;
    overlay.name = name;
  }
  if (overlay.name) overlay.name.textContent = label;
  // Named in its group's colour, as its tab's cursor in the strip [mockup-rebuild D17].
  const found = tabAnywhere(id);
  const color = found?.tab.driver ? tabsOf(found.owner).groups[found.tab.driver]?.color : undefined;
  if (color) overlay.cursor.dataset.groupColor = color;
  return overlay.cursor;
}

const transformAt = ({ x, y }: { x: number; y: number }) => `translate(${x - 2}px, ${y - 1}px)`;

/**
 * The cursor glides to `to`, a point of the page, and this answers when it is there. Behind its tab the page shows
 * nothing, so nothing is waited for. Timed by the clock: a hidden window runs no animation to its end.
 */
export async function glideTo(id: string, label: string, to: { x: number; y: number }): Promise<void> {
  const overlay = overlays.get(id);
  if (!overlay) return;
  const cursor = cursorOf(id, overlay, doings.get(id) ?? label);
  const from = overlay.at ?? { x: (overlay.placed?.width ?? 0) / 2, y: (overlay.placed?.height ?? 0) * 0.15 };
  const still = !overlay.placed || document.hidden || stillMotion();
  // Keeping the guest awake can also keep its host's document visible while the window is hidden.
  const visible = !still && await window.brigadierShell.agent({ call: "windowVisible" }).catch(() => false);
  // Moved only as the glide begins, or it shows at its end for a frame first.
  moveTo(overlay, cursor, to);
  if (!visible || !overlay.placed || !cursor.isConnected) return;
  // The same feel as the archive's agent_cursor: quick for a near control, unhurried across the page.
  const ms = Math.min(300, 120 + Math.hypot(to.x - from.x, to.y - from.y) * 0.3);
  cursor.animate([{ transform: transformAt(from) }, { transform: transformAt(to) }], { duration: ms, easing: "cubic-bezier(0.22, 0.8, 0.24, 1)" });
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** The press shows where the cursor is. */
export function pressAt(id: string): void {
  const overlay = overlays.get(id);
  if (!overlay?.at || !overlay.placed || stillMotion()) return;
  const ring = document.createElement("div");
  ring.className = "brigadier-agent-press";
  at(ring, overlay.at);
  overlay.frame.append(ring);
  ring.animate([{ transform: "scale(0.4)", opacity: 0.9 }, { transform: "scale(1.3)", opacity: 0 }], { duration: 320, easing: "ease-out" }).finished.finally(() => ring.remove());
}
