// What the tour draws [D3109]: the rest of the window dimmed and blurred round the part it lights, a ring in the stop's
// colour, the intro's mark beside it, a big line in the intro headline's motion and the progress dashes. All of it is
// placed by data attributes (theme.css's First-run tour) and moves by its transitions; the veil is cut round the part,
// so a click there reaches the app.
import { Fragment, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { IntroMark } from "./mark";

export type Box = { left: number; top: number; width: number; height: number; radius: number };
/** Where the mark sits: its centre and size, and whether it's on Home's own mark (it takes the page's ink there). */
export type MarkAt = { x: number; y: number; size: number; home?: boolean };

const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

// The mark's colours, as the intro lights it: from `lights()` they sweep in left to right, hold, and drain to white.
let litAt = -1e9;
const markClock = () => Math.min((performance.now() - litAt) / 1000, 4);
export const lights = () => void (litAt = performance.now());

/** Home's own mark, by its greeting. */
export const homeMark = () => document.querySelector("h1:has(+ .home-composer) > svg");

export function boxOf(element: Element): Box {
  const { left, top, width, height } = element.getBoundingClientRect();
  const style = getComputedStyle(element);
  const radius = parseFloat(style.borderTopLeftRadius) || 0;
  if (radius) return { left, top, width, height, radius };
  // A plain wrapper (the composer's): ring what shows, inside its padding, with its rounded card's corners.
  const [l, r, t, b] = [style.paddingLeft, style.paddingRight, style.paddingTop, style.paddingBottom].map((pad) => parseFloat(pad) || 0);
  const corners = [...element.children].filter((child) => child.getBoundingClientRect().width > 0).map((child) => parseFloat(getComputedStyle(child).borderTopLeftRadius) || 0);
  return { left: left + l, top: top + t, width: width - l - r, height: height - t - b, radius: Math.max(0, ...corners) };
}

/** The part a step lights: the first match on screen and drawn (the folded sidebar keeps its full rows, unseen). */
function shown(selector: string): Element | null {
  return (
    [...document.querySelectorAll(selector)].find((found) => {
      const box = found.getBoundingClientRect();
      return box.width > 0 && box.height > 0 && box.right > 0 && box.bottom > 0 && box.left < innerWidth && box.top < innerHeight && !clipped(found, box) && found.checkVisibility({ opacityProperty: true, visibilityProperty: true });
    }) ?? null
  );
}

/** Scrolled or cut out of sight by a box around it that clips, as the sidebar's list scrolled down. */
function clipped(found: Element, box: DOMRect): boolean {
  // Not body: its overflow is the viewport's, checked above, and its own box can be empty.
  for (let up = found.parentElement; up && up !== document.body; up = up.parentElement) {
    const { overflow, overflowY } = getComputedStyle(up);
    if (overflow === "visible") continue;
    const clip = up.getBoundingClientRect();
    // A list that scrolls must show the part whole; a box that only clips (the folded sidebar), some of it.
    const whole = overflowY === "auto" || overflowY === "scroll";
    if (whole ? box.top < clip.top - 1 || box.bottom > clip.bottom + 1 : box.bottom <= clip.top || box.top >= clip.bottom) return true;
    if (box.right <= clip.left || box.left >= clip.right) return true;
  }
  return false;
}

const sameBox = (a: Box | null, b: Box | null) =>
  a === b || (a !== null && b !== null && a.left === b.left && a.top === b.top && a.width === b.width && a.height === b.height && a.radius === b.radius);

/** The step's part once it rests (`ready`): waits out the closing light, then checks till it holds still (the Library
 * done sliding, the sidebar back), then follows it as it or the window resizes. Not shown by then, `box` is null; "" is no part. */
export function useTarget(selector: string | undefined): { box: Box | null; ready: boolean } {
  const [state, setState] = useState<{ box: Box | null; ready: boolean }>({ box: null, ready: false });
  useLayoutEffect(() => {
    setState({ box: null, ready: false });
    if (selector === undefined) return;
    const begun = performance.now();
    const follow = () => {
      const element = selector ? shown(selector) : null;
      const box = element && boxOf(element);
      setState((prev) => (prev.ready && sameBox(prev.box, box) ? prev : { box, ready: true }));
    };
    const observer = new ResizeObserver(follow);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let last = "";
    let still = 0;
    const look = () => {
      timer = undefined;
      const element = selector ? shown(selector) : null;
      // Its children too: the Library's rail and pane slide inside a box that stands still.
      const key = element
        ? [element, ...element.children]
            .flatMap((each) => {
              const at = each.getBoundingClientRect();
              return [at.left, at.top, at.width, at.height];
            })
            .map((each) => Math.round(each * 2))
            .join()
        : "";
      still = key === last ? still + 1 : 0;
      last = key;
      const waited = performance.now() - begun;
      // The old light out first; a part not in the window isn't waited for, one coming never past a moment and a half.
      const none = !selector || !document.querySelector(selector);
      if (((element ? still >= 2 : none) && waited >= 350) || waited >= 1500) {
        const box = element && boxOf(element);
        if (element) observer.observe(element);
        addEventListener("resize", follow);
        setState({ box, ready: true });
      } else timer = setTimeout(look, 50);
    };
    // Skip per-frame layout reads while the old light closes (220 ms); two 50 ms polls confirm stillness by ~350 ms.
    timer = setTimeout(look, 240);
    return () => {
      if (timer !== undefined) clearTimeout(timer);
      observer.disconnect();
      removeEventListener("resize", follow);
    };
  }, [selector]);
  return state;
}

/** The ring's box: the part with room round it. */
/** The ring 4px round its part, kept a pixel inside the window for a part that touches its edge (the Library). */
function ringOf(box: Box | null): Box {
  if (!box) return { left: innerWidth / 2, top: innerHeight / 2, width: 0, height: 0, radius: 0 };
  const left = Math.max(box.left - 4, 1);
  const top = Math.max(box.top - 4, 1);
  return { left, top, width: Math.min(box.left + box.width + 4, innerWidth - 1) - left, height: Math.min(box.top + box.height + 4, innerHeight - 1) - top, radius: box.radius + 4 };
}

/** The window with a rounded hole at `r`, even-odd, so the veil dims and blurs everything else. */
function hole({ left: x, top: y, width: w, height: h, radius }: Box): string {
  const r = Math.min(radius, w / 2, h / 2);
  const arc = (toX: number, toY: number) => `A${r} ${r} 0 0 1 ${toX} ${toY}`;
  return `M0 0H${innerWidth}V${innerHeight}H0Z M${x + r} ${y}H${x + w - r}${arc(x + w, y + r)}V${y + h - r}${arc(x + w - r, y + h)}H${x + r}${arc(x, y + h - r)}V${y + r}${arc(x + r, y)}Z`;
}

/** Where the line goes: to the part's right (the sidebar's), or under it (above, when the part sits low). */
export type Side = "right" | "below";
export type Say = { left: number; top?: number; bottom?: number; centre?: boolean };

export function place(box: Box | null, side: Side): { spot: Box | null; mark: MarkAt; say: Say } {
  if (!box) return { spot: null, mark: { x: innerWidth / 2, y: innerHeight / 2 - 70, size: 40 }, say: { left: innerWidth / 2, top: innerHeight / 2 - 30, centre: true } };
  const low = (y: number) => y > innerHeight * 0.6;
  // The line wraps in its max-width (theme.css) where a wide part leaves less room.
  const room = (left: number) => Math.min(left, innerWidth - 360);
  if (side === "right") {
    const y = box.top + Math.min(box.height / 2, 28);
    // Low parts (the sidebar's foot) take the mark above them, so the line clears the progress dashes.
    if (low(y)) {
      const x = box.left + box.width / 2;
      const above = box.top - 44;
      return { spot: box, mark: { x, y: above, size: 40 }, say: { left: room(x + 36), bottom: Math.max(innerHeight - above - 24, 110) } };
    }
    const x = box.left + box.width + 32;
    // No room beside a tall part (the Library on a narrow window): light all but its foot, the line under it.
    if (x + 372 > innerWidth && box.height > innerHeight / 2) {
      const spot = { ...box, height: Math.max(innerHeight - 210 - box.top, 0) };
      const under = spot.top + spot.height + 40;
      return { spot, mark: { x: box.left + 24, y: under, size: 40 }, say: { left: box.left + 56, top: under - 24 } };
    }
    return { spot: box, mark: { x, y, size: 40 }, say: { left: room(x + 32), top: y - 24 } };
  }
  const x = box.left + 20;
  const up = low(box.top + box.height);
  const y = up ? box.top - 40 : box.top + box.height + 40;
  return { spot: box, mark: { x, y, size: 40 }, say: up ? { left: room(x + 32), bottom: innerHeight - y - 24 } : { left: room(x + 32), top: y - 24 } };
}

/** A line's words, each blurring in after the one before, as the intro's headline does. */
const words = (text: string, from = 0) =>
  text.split(" ").map((word, index) => (
    <Fragment key={index}>
      <span className="tour-word" data-i={from + index}>
        {word}
      </span>{" "}
    </Fragment>
  ));

export type StageProps = {
  /** The opening film's moment: the intro's ground with the mark out, then lit, then the window waking under it. */
  film?: "dark" | "lit" | "wake";
  /** The lit part, null for none; the veil and ring show only with `veil`. */
  spot: Box | null;
  veil: boolean;
  /** A step the user does: the lit part takes clicks, and Next shows. */
  asking: boolean;
  tint?: number;
  /** True only while the mark's ten-colour sweep plays (opening film and ending); stops keep it still. */
  lit?: boolean;
  mark: MarkAt;
  say: Say | null;
  title?: string;
  line?: string;
  /** The words' key: a new one blurs them in afresh. */
  sayKey: string;
  stop: number | null;
  stops: { tint: number }[];
  onNext: () => void;
  onSkip: () => void;
};

export function Stage({ film, spot, veil, asking, tint, lit, mark, say, title, line, sayKey, stop, stops, onNext, onSkip }: StageProps) {
  // The light never travels: the last part's goes out where it is, the next comes up on its own part; a part that
  // resizes is followed exactly. Keep the hole static on the veil and fade a patch over it (compositor-only opacity)
  // rather than animating clip-path: path() over a full-window backdrop-filter every frame.
  const [held, setHeld] = useState<{ spot: Box; tint?: number } | null>(() => (spot ? { spot, tint } : null));
  if (spot && (spot !== held?.spot || tint !== held?.tint)) setHeld({ spot, tint });
  else if (!spot && held && (!veil || say)) setHeld(null);
  const shownBox = spot ?? held?.spot ?? null;
  const ring = ringOf(shownBox);
  const ringTint = spot ? tint : held?.tint;
  const patchRef = useRef<HTMLDivElement>(null);
  const was = useRef(spot);
  useLayoutEffect(() => {
    const from = was.current;
    was.current = spot;
    if (reduced() || Boolean(from) === Boolean(spot)) return;
    patchRef.current?.animate({ opacity: spot ? [1, 0] : [0, 1] }, { duration: spot ? 700 : 220, easing: "cubic-bezier(0.22, 1, 0.36, 1)" });
  }, [spot]);
  return createPortal(
    <div role="dialog" aria-modal="false" aria-label="Tour" data-slot="tour" data-film={film} data-veil={veil || undefined} className="tour app-no-drag">
      {film && <div className="tour-ground" onClick={onNext} />}
      <div className="tour-veil" data-hole={shownBox ? hole(ring) : undefined} onClick={onNext} />
      {shownBox && <div ref={patchRef} aria-hidden className="tour-patch" data-shut={!spot || undefined} data-left={ring.left} data-top={ring.top} data-width={ring.width} data-height={ring.height} data-r={ring.radius} />}
      {/* Shown, not asked: the whole window takes the click, the lit part too. */}
      {veil && !asking && !film && <div className="tour-catch" onClick={onNext} />}
      <div aria-hidden className="tour-ring" data-on={(veil && spot !== null) || undefined} data-tint={ringTint} data-left={ring.left} data-top={ring.top} data-width={ring.width} data-height={ring.height} data-r={ring.radius} />
      <div aria-hidden className="tour-mark" data-tint={tint} data-home={mark.home || undefined} data-x={mark.x} data-y={mark.y} data-size={mark.size}>
        <IntroMark clock={markClock} settled={false} loop keepRunning still={reduced() || !lit} className="block size-full overflow-visible" />
      </div>
      {say && title && (
        <div key={sayKey} aria-live="polite" className="tour-say" data-plain={!veil || undefined} data-centre={say.centre || undefined} data-left={say.left} data-top={say.top} data-bottom={say.bottom}>
          <p className="tour-title">{words(title)}</p>
          {line && <p className="tour-line">{line}</p>}
        </div>
      )}
      {stop !== null && (
        <div className="tour-foot">
          {stops.map((each, index) => (
            <i key={index} data-tint={index === stop ? each.tint : undefined} data-done={index < stop || undefined} />
          ))}
          <span className="tour-hint">→ next · esc skip</span>
          <button type="button" className="tour-skip" onClick={onSkip}>
            Skip
          </button>
          {asking && (
            <button type="button" className="tour-next" onClick={onNext}>
              Next
            </button>
          )}
        </div>
      )}
    </div>,
    document.body,
  );
}

/** The opening's moves on the app itself: the sidebar slides in, the card rises, Home's composer comes up; all can be cut short. */
export function wake(): Animation[] {
  if (reduced()) return [];
  const ease = "cubic-bezier(0.22, 1, 0.36, 1)";
  // Opacity and transform only: filter: blur() on the whole sidebar and content card forces a full-window offscreen raster pass each frame.
  const rise = (selector: string, from: Keyframe, delay: number, duration = 900) =>
    [...document.querySelectorAll(selector)].map((element) => element.animate([{ opacity: 0, ...from }, { opacity: 1, transform: "none" }], { duration, delay, easing: ease, fill: "backwards" }));
  return [...rise('[data-slot="sidebar-panel"]', { transform: "translateX(-22px)" }, 0), ...rise(".content-card", { transform: "translateY(26px) scale(0.985)" }, 160), ...rise(".home-composer", { transform: "translateY(12px)" }, 1100, 700)];
}

/** Home's own mark kept out while the tour's stands on it, so the two never show at once. */
export const hideHomeMark = (ms: number) => homeMark()?.animate({ opacity: [0, 0] }, { duration: ms });
