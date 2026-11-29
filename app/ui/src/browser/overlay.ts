// What shows over a tab an agent drives: its cursor named by what it does, the take-over shield and its glow, and the
// slot at the page's top for the pill that says who works here, with Stop and Take over (toolbar-parts.tsx's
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
const doings = new Map<string, string | null>();
const lit = new Map<string, number>();
let held = new Set<string>();
const listeners = new Set<() => void>();
function changed(): void {
  held = new Set(overlays.keys());
  for (const listener of listeners) listener();
}
const subscribe = (listener: () => void) => (listeners.add(listener), () => void listeners.delete(listener));
/** Whether an agent holds any of tabs `ids` now: a shield is up over it. */
export const useAgentHoldsAny = (ids: readonly string[]): boolean => useSyncExternalStore(subscribe, () => ids.some((id) => held.has(id)));
/** Whether an agent's shield is up over tab `id`: the user's wheels reach its page only as the shield passes them on. */
export const agentShields = (id: string): boolean => overlays.get(id)?.shielded === true;
/** How many times the user's click or key on tab `id`'s page asked for Take over: each one focuses it. */
export const useAgentLit = (id: string): number => useSyncExternalStore(subscribe, () => lit.get(id) ?? 0);
/** Where tab `id`'s pill goes while an agent holds it: a slot at its page's top, in the app; null when no one holds it. */
export const useAgentPillSlot = (id: string): HTMLDivElement | null => useSyncExternalStore(subscribe, () => overlays.get(id)?.pill ?? null);

/** The agent does `action` in tab `id` now, or nothing (null). */
export function agentDoing(id: string, action: string | null): void {
  doings.set(id, action);
  // The cursor says it, as Chrome's; before its first move it waits at the page's bottom left.
  const overlay = overlays.get(id);
  if (overlay && action) {
    const cursor = cursorOf(overlay, action);
    if (!overlay.at && overlay.placed) at(cursor, (overlay.at = { x: 24, y: overlay.placed.height - 48 }));
  }
  changed();
}

/** Take over, from the pill: the tab is the user's until they hand it back. */
export const takeOver = (id: string) => overlays.get(id)?.onUsed();
/** Stop, from the pill: the tab is the user's for good, as Take back. */
export const stopDriving = (id: string) => overlays.get(id)?.onStop();

export function installAgentOverlays(): void {
  layer = document.createElement("div");
  layer.id = "brigadier-agent-layer";
  document.getElementById("brigadier-tab-layer")?.after(layer);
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

function placeFrame({ frame, placed }: Pick<Overlay, "frame" | "placed">): void {
  frame.toggleAttribute("data-shown", placed !== null);
  if (!placed) return;
  frame.dataset.left = String(placed.x);
  frame.dataset.top = String(placed.y);
  frame.dataset.width = String(placed.width);
  frame.dataset.height = String(placed.height);
}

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
    // The user's click or key on the page doesn't reach it: the pill's Take over shows, one more press away.
    const take = (event: Event) => {
      if (!own.shielded || pill.contains(event.target as Node)) return;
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
 * `fade` keeps a still copy of the pill and the glow fading out for half a second, as Chrome's [D909].
 */
export function dropOverlay(id: string, fade = false): void {
  const overlay = overlays.get(id);
  if (!overlay) return;
  if (fade && overlay.frame.hasAttribute("data-shown") && !stillMotion()) {
    const ghost = overlay.frame.cloneNode(true) as HTMLDivElement;
    ghost.toggleAttribute("data-fading", true);
    overlay.frame.after(ghost);
    setTimeout(() => ghost.remove(), 500);
  }
  overlay.frame.remove();
  overlays.delete(id);
  lit.delete(id);
  changed();
}

export function placeOverlay(id: string, bounds: BrowserBounds | null): void {
  const mark = marks.get(id);
  if (mark) placeFrame({ frame: mark.frame, placed: bounds });
  const overlay = overlays.get(id);
  if (!overlay) return;
  overlay.placed = bounds;
  placeFrame(overlay);
}

const stillMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

const ARROW = `<svg width="20" height="22" viewBox="0 0 20 22" aria-hidden="true"><path d="M2 1.5 L2 17.5 L6.4 13.6 L9.3 20 L12.2 18.7 L9.4 12.4 L15.4 12.2 Z"/></svg>`;

/** The agent's arrow and its words' chip, last in `frame`. */
function newCursor(frame: HTMLDivElement): { cursor: HTMLDivElement; name: HTMLSpanElement } {
  const cursor = document.createElement("div");
  cursor.className = "brigadier-agent-cursor";
  cursor.dataset.agentCursor = "";
  cursor.innerHTML = ARROW;
  const name = document.createElement("span");
  name.className = "brigadier-agent-name";
  cursor.append(name);
  frame.append(cursor);
  return { cursor, name };
}

function cursorOf(overlay: Overlay, label: string): HTMLDivElement {
  const made = overlay.cursor && overlay.name ? { cursor: overlay.cursor, name: overlay.name } : newCursor(overlay.frame);
  Object.assign(overlay, made);
  made.name.textContent = label;
  return made.cursor;
}

const transformAt = ({ x, y }: { x: number; y: number }) => `translate(${x - 2}px, ${y - 1}px)`;

/**
 * The cursor glides to `to`, a point of the page, and this answers when it is there. Behind its tab the page shows
 * nothing, so nothing is waited for. Timed by the clock: a hidden window runs no animation to its end.
 */
export function glideTo(id: string, label: string, to: { x: number; y: number }): Promise<void> {
  const overlay = overlays.get(id);
  if (!overlay) return Promise.resolve();
  const cursor = cursorOf(overlay, doings.get(id) ?? label);
  const from = overlay.at ?? { x: (overlay.placed?.width ?? 0) / 2, y: (overlay.placed?.height ?? 0) * 0.15 };
  overlay.at = to;
  at(cursor, to);
  if (!overlay.placed) return Promise.resolve();
  if (stillMotion()) return Promise.resolve();
  // The same feel as the archive's agent_cursor: quick for a near control, unhurried across the page.
  const ms = Math.min(620, Math.max(220, 220 + Math.hypot(to.x - from.x, to.y - from.y) * 0.55));
  cursor.animate([{ transform: transformAt(from) }, { transform: transformAt(to) }], { duration: ms, easing: "cubic-bezier(0.22, 0.8, 0.24, 1)" });
  return new Promise((resolve) => setTimeout(resolve, ms + 40));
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

/** A mockup variant's agent's cursor where its page last changed, with no shield: its tab stays the user's [D2066]. */
type Mark = { frame: HTMLDivElement; cursor: HTMLDivElement; name: HTMLSpanElement; quiet: number };
const marks = new Map<string, Mark>();
const RING = { in: 200, hold: 400, out: 300 };

/**
 * The page of tab `id`, shown at `bounds`, changed at `box` (the app's px): the agent's cursor glides there named by
 * `label`, and a ring shows what changed. The cursor goes after a few quiet seconds; nothing runs between changes.
 */
export function drewAt(id: string, label: string, box: BrowserBounds, bounds: BrowserBounds): void {
  const to = { x: box.x + Math.min(box.width / 2, 40), y: box.y + Math.min(box.height / 2, 20) };
  // An agent driving the tab has its own cursor there: that one glides, no second one.
  const driven = overlays.get(id);
  if (driven) {
    marks.get(id)?.frame.remove();
    marks.delete(id);
    void glideTo(id, label, to);
    ring(driven.frame, box);
    return;
  }
  let mark = marks.get(id);
  if (!mark) {
    const frame = document.createElement("div");
    frame.className = "brigadier-agent-frame brigadier-agent-mark";
    // Before its first glide it waits at the page's bottom left, as a driven tab's.
    const { cursor, name } = newCursor(frame);
    at(cursor, { x: 24, y: bounds.height - 48 });
    layer?.append(frame);
    mark = { frame, cursor, name, quiet: 0 };
    marks.set(id, mark);
  }
  const own = mark;
  placeFrame({ frame: own.frame, placed: bounds });
  own.name.textContent = label;
  at(own.cursor, to);
  window.clearTimeout(own.quiet);
  own.quiet = window.setTimeout(() => (own.frame.remove(), marks.delete(id)), 4000);
  ring(own.frame, box);
}

/** A ring round `box` in `frame`: in 200ms, held 400ms, out 300ms. */
function ring(frame: HTMLDivElement, box: BrowserBounds): void {
  if (stillMotion()) return;
  const element = document.createElement("div");
  element.className = "brigadier-agent-ring";
  for (const [k, v] of Object.entries(box)) element.dataset[k] = String(Math.round(v));
  frame.prepend(element);
  const all = RING.in + RING.hold + RING.out;
  element.animate([{ opacity: 0 }, { opacity: 1, offset: RING.in / all }, { opacity: 1, offset: (RING.in + RING.hold) / all }, { opacity: 0 }], { duration: all }).finished.finally(() => element.remove());
}
