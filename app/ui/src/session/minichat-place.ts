// Where the minichats stand: one place for all of them, kept while the app runs. The card stands where it was dragged, or
// at its first place, the bottom centre; folded, it's a ball at a side edge. Placed by data attributes theme.css reads.
import { type PointerEvent, useEffect, useLayoutEffect, useRef, useSyncExternalStore } from "react";

import { SPRINGS, spring } from "../sidebar/motion";

/** `y`: the composer's fixed edge, its bottom, or its top with the thread under it (`down`). */
type Spot = { x: number; y: number; down: boolean };
type Place = { card: Spot | null; ball: { right: boolean; y: number; moved: boolean }; folded: number | null };

let place: Place = { card: null, ball: { right: true, y: 0, moved: false }, folded: null };
const listeners = new Set<() => void>();
const put = (next: Partial<Place>) => {
  place = { ...place, ...next };
  listeners.forEach((listener) => listener());
};
/** The ball opens again, for a chat asked for by its shortcut. */
export const unfoldMinichat = () => put({ folded: null });
const subscribe = (listener: () => void) => (listeners.add(listener), () => void listeners.delete(listener));

/** The margin kept to the tab's edges, which the card has inside its own box, above and below. */
const EDGE = 12;
/** This near its first place, the card settles back there. */
const NEAR = 48;
const SLOP = 4;
/** The ball's size in theme.css: measured while it folds, it would still be the card's. */
const BALL = 48;
const clamp = (value: number, least: number, most: number) => Math.max(least, Math.min(value, most));

/** An element drawn from where it was to where it is now. */
function glide(el: HTMLElement, was: DOMRect) {
  const now = el.getBoundingClientRect();
  const size = was.height === now.height ? [{}, {}] : [{ height: `${was.height}px` }, { height: `${now.height}px` }];
  el.animate([{ translate: `${was.left - now.left}px ${was.top - now.top}px`, ...size[0] }, { translate: "0 0", ...size[1] }], spring(SPRINGS.fold));
}

/** Caught while it still glides, it stops there and follows the pointer. */
const settle = (el: HTMLElement) => el.getAnimations().forEach((each) => each.cancel());

/** Follows the pointer from a press, past a few pixels: `start` once, then `move` by how far it went, then `drop`. */
function follow(event: PointerEvent<HTMLElement>, { start, move, drop }: { start: () => void; move: (dx: number, dy: number) => void; drop: () => void }) {
  if (event.button !== 0) return;
  const el = event.currentTarget;
  const { clientX, clientY, pointerId } = event;
  let going = false;
  const moved = (at: globalThis.PointerEvent) => {
    if (at.pointerId !== pointerId) return;
    const [dx, dy] = [at.clientX - clientX, at.clientY - clientY];
    if (!going && Math.hypot(dx, dy) < SLOP) return;
    if (!going) start();
    going = true;
    move(dx, dy);
  };
  const over = () => {
    el.removeEventListener("pointermove", moved);
    el.removeEventListener("lostpointercapture", over);
    if (going) drop();
  };
  // Held from the press on, so a live design under the pointer never takes it.
  el.setPointerCapture(pointerId);
  el.addEventListener("pointermove", moved);
  el.addEventListener("lostpointercapture", over);
}

/** `active`: its tab is the one shown. `shown`, `bar`: whether the card and the tab's bar are drawn, as each moves where the card goes. A hidden tab's chat catches up once shown: Chromium crashes when its thread restyles there. */
export function useMinichatPlace(open: boolean, active: boolean, shown: boolean, bar: boolean) {
  const tab = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const ball = useRef<HTMLButtonElement>(null);
  const dragging = useRef(false);
  /** The open chat's height away from its first place, kept till it closes. */
  const tall = useRef<number | null>(null);
  /** What had the keyboard as the chat was folded here. */
  const keyboard = useRef<HTMLElement | null>(null);
  const turned = useRef<"mouse" | "keys" | null>(null);
  const seen = useRef(place.folded);
  const folded = useSyncExternalStore(subscribe, () => (active ? place.folded : seen.current));
  seen.current = folded;

  /** How far the visible card stands in from its box's sides, past the margin it keeps. */
  const inset = () => {
    const composer = card.current!.querySelector("[data-slot=composer]");
    return composer ? composer.getBoundingClientRect().left - card.current!.getBoundingClientRect().left + parseFloat(getComputedStyle(composer).paddingLeft) - EDGE : 0;
  };
  const stand = (left: number, edge: { top: number } | { bottom: number }) => {
    const el = card.current!;
    el.dataset.left = String(left);
    delete el.dataset.top;
    delete el.dataset.bottom;
    if ("top" in edge) el.dataset.top = String(edge.top);
    else el.dataset.bottom = String(edge.bottom);
  };
  /** The tab's size, the chat's `height` in it ending over a bar that stays at the tab's foot. */
  const room = () => {
    const { clientWidth: width, clientHeight: whole } = tab.current!;
    return { width, whole, height: tab.current!.querySelector<HTMLElement>(":scope > [data-minichat-bar]")?.offsetTop ?? whole };
  };
  const most = () => Math.min(room().height * 0.7, 640);
  const setTall = (next: number) => {
    tall.current = next;
    card.current!.dataset.tall = String(next);
  };

  /** Puts the card and the ball where they belong, wholly inside the tab. */
  const fit = () => {
    const el = card.current;
    if (!active || !el || !tab.current || dragging.current) return;
    const { width, whole, height } = room();
    if (!width || !height) return;
    const spot = place.card;
    el.toggleAttribute("data-down", !!spot?.down);
    if (!open || !spot) tall.current = null;
    if (!spot) {
      for (const name of ["left", "top", "bottom", "tall"]) if (el.dataset[name] !== undefined) delete el.dataset[name];
    } else {
      if (open) setTall(Math.min(tall.current ?? Math.max(spot.down ? height - spot.y : spot.y, 320), most()));
      // Its own size first, then where that fits.
      el.dataset.left ??= "0";
      const pad = inset();
      const left = clamp(spot.x, -pad, width - el.offsetWidth + pad);
      const tallest = el.offsetHeight;
      if (spot.down) stand(left, { top: clamp(spot.y, 0, Math.max(0, height - tallest)) });
      else stand(left, { bottom: whole - clamp(spot.y, Math.min(tallest, height), height) });
    }
    const round = ball.current!;
    round.dataset.left = String(place.ball.right ? width - BALL - EDGE : EDGE);
    round.dataset.top = String(clamp(place.ball.y, EDGE, whole - BALL - EDGE));
  };
  const latest = useRef(fit);
  latest.current = fit;

  const inTab = (el: HTMLElement) => {
    const [box, at] = [tab.current!.getBoundingClientRect(), el.getBoundingClientRect()];
    return { left: at.left - box.left, top: at.top - box.top, width: at.width, height: at.height };
  };
  /** The spot of a card standing there; its thread opens to where there's more room, and an open one stays as it is. */
  const spotAt = ({ left, top, height }: { left: number; top: number; height: number }): Spot => {
    const down = open ? card.current!.hasAttribute("data-down") : top + height / 2 < room().height / 2;
    return { x: left, y: down ? top : top + height, down };
  };

  const wasOpen = useRef(open);
  useLayoutEffect(() => {
    latest.current();
    // Its thread fades in as it's opened here, not each time its tab comes back.
    if (!open || !active) delete card.current?.dataset.opening;
    else if (!wasOpen.current && card.current) card.current.dataset.opening = "";
    // Closed again, it may stand where the other side has more room.
    if (active && wasOpen.current && !open && place.card && card.current) put({ card: spotAt(inTab(card.current)) });
    wasOpen.current = open;
  }, [open, active, folded, shown, bar]);
  useEffect(() => {
    const again = () => latest.current();
    const sizes = new ResizeObserver(again);
    sizes.observe(tab.current!);
    if (card.current) sizes.observe(card.current);
    listeners.add(again);
    return () => {
      sizes.disconnect();
      listeners.delete(again);
    };
  }, []);

  const home = () => {
    if (!place.card) return;
    const was = card.current!.getBoundingClientRect();
    put({ card: null });
    glide(card.current!, was);
  };

  const dragCard = (event: PointerEvent<HTMLElement>) => {
    const el = card.current!;
    const atHome = !place.card;
    let from = inTab(el);
    let pad = 0;
    let far = 0;
    const move = (dx: number, dy: number) => {
      far = Math.hypot(dx, dy);
      const { width, height } = room();
      stand(clamp(from.left + dx, -pad, width - from.width + pad), { top: clamp(from.top + dy, 0, height - from.height) });
    };
    follow(event, {
      start: () => {
        dragging.current = true;
        el.dataset.dragging = "";
        settle(el);
        pad = inset();
        const was = from.height;
        if (open) setTall(tall.current ?? most());
        stand(from.left, { top: from.top });
        from = { ...from, height: el.offsetHeight };
        // The whole height it has at its first place eases to the one it's carried at.
        if (was !== from.height) el.animate([{ height: `${was}px` }, { height: `${from.height}px` }], spring(SPRINGS.fold));
      },
      move,
      drop: () => {
        dragging.current = false;
        delete el.dataset.dragging;
        const at = { ...inTab(el), height: from.height };
        const { width, height } = room();
        // An open chat is shorter in the hand than at its first place, so a small move from there counts too.
        const near = (atHome && far < NEAR) || (Math.abs(at.left - (width - at.width) / 2) < NEAR && Math.abs(at.top + at.height - height) < NEAR);
        const was = el.getBoundingClientRect();
        put({ card: near ? null : spotAt(at) });
        if (near) glide(el, was);
      },
    });
  };

  const dragged = useRef(false);
  const dragBall = (event: PointerEvent<HTMLElement>) => {
    const el = ball.current!;
    const from = inTab(el);
    dragged.current = false;
    follow(event, {
      start: () => {
        dragging.current = dragged.current = true;
        el.dataset.dragging = "";
        settle(el);
      },
      move: (dx, dy) => {
        const { width, whole } = room();
        el.dataset.left = String(clamp(from.left + dx, EDGE, width - from.width - EDGE));
        el.dataset.top = String(clamp(from.top + dy, EDGE, whole - from.height - EDGE));
      },
      drop: () => {
        dragging.current = false;
        delete el.dataset.dragging;
        const at = inTab(el);
        const was = el.getBoundingClientRect();
        put({ ball: { right: at.left + at.width / 2 >= room().width / 2, y: at.top, moved: true } });
        glide(el, was);
      },
    });
  };

  /** The one surface between the card and the ball, drawn by the ball. */
  const morph = (shut: boolean) => {
    const how = spring(SPRINGS.fold);
    settle(ball.current!);
    const [round, box, el] = [ball.current!.getBoundingClientRect(), card.current!.getBoundingClientRect(), card.current!];
    const side = inset() + EDGE;
    // Shown though it's the card's turn, and past the pointer, so its tip waits for the ball.
    const drawn = { visibility: "visible", pointerEvents: "none" };
    const wide = { translate: `${box.left + side - round.left}px ${box.top + EDGE - round.top}px`, width: `${box.width - 2 * side}px`, height: `${box.height - 2 * EDGE}px`, borderRadius: "var(--radius-composer)", ...drawn };
    const small = { translate: "0 0", width: `${round.width}px`, height: `${round.height}px`, borderRadius: `${round.width / 2}px`, ...drawn };
    ball.current!.animate(shut ? [wide, small] : [small, { ...wide, offset: 0.7, opacity: 1 }, { ...wide, opacity: 0 }], how);
    for (const child of ball.current!.children) child.animate({ opacity: shut ? [0, 1] : [1, 0, 0] }, how);
    if (!shut) el.animate({ opacity: [0, 0, 1] }, how);
  };

  const fold = (keys: boolean) => {
    const at = inTab(card.current!);
    const active = document.activeElement;
    keyboard.current = !keys && active instanceof HTMLElement && card.current!.contains(active) ? active : null;
    turned.current = keys ? "keys" : "mouse";
    put({ folded: Date.now(), ball: { right: at.left + at.width / 2 >= room().width / 2 - 1, y: at.top + at.height - EDGE - BALL, moved: false } });
    morph(true);
  };
  const unfold = () => {
    const at = inTab(ball.current!);
    const { width, whole } = room();
    const down = at.top + at.height / 2 < whole / 2;
    turned.current = "keys";
    tall.current = null;
    // Left where it folded to, the chat goes back where it was; carried off, it opens by the ball.
    put({ folded: null, ...(place.ball.moved && { card: { x: place.ball.right ? width : -width, y: down ? at.top - EDGE : at.top + at.height + EDGE, down } }) });
    morph(false);
  };
  // The keyboard goes along, once what takes it is drawn.
  useLayoutEffect(() => {
    const how = turned.current;
    turned.current = null;
    if (!how) return;
    if (folded === null) (keyboard.current?.isConnected ? keyboard.current : card.current!.querySelector<HTMLElement>("[data-slot=composer-field] [contenteditable]"))?.focus({ preventScroll: true });
    else if (how === "keys") ball.current!.focus({ preventScroll: true });
  }, [folded]);

  return { tab, card, ball, folded, home, dragCard, dragBall, fold, unfold, dragged };
}
