// What the tour draws [D3109]: the rest of the window dimmed and blurred round the part it lights, a ring in the stop's
// colour, the intro's mark beside it, a big line in the intro headline's motion and the progress dashes. All of it is
// placed by data attributes (theme.css's First-run tour) and moves by its transitions; the veil is cut round the part,
// so a click there reaches the app.
import { Fragment, useLayoutEffect, useState } from "react";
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

/** The step's part, measured again after it settles (the Library sliding in) and as it or the window resizes. */
export function useTarget(selector: string | undefined): Box | null {
  const [box, setBox] = useState<Box | null>(null);
  useLayoutEffect(() => {
    if (!selector) return setBox(null);
    const observer = new ResizeObserver(() => void measure());
    // Till it settles, a part not yet shown (the sidebar fading back as the Library shuts) keeps the last box.
    const measure = (settled = true) => {
      const element = shown(selector);
      if (element) observer.observe(element);
      if (element || settled) setBox(element && boxOf(element));
      return element;
    };
    let frame = 0;
    const look = () => void (!measure(false) && (frame = requestAnimationFrame(look)));
    look();
    const onResize = () => void measure();
    const settled = setTimeout(() => (cancelAnimationFrame(frame), measure()), 500);
    addEventListener("resize", onResize);
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(settled);
      observer.disconnect();
      removeEventListener("resize", onResize);
    };
  }, [selector]);
  return box;
}

/** The ring's box: the part with room round it. */
const ringOf = (box: Box | null): Box => (box ? { left: box.left - 4, top: box.top - 4, width: box.width + 8, height: box.height + 8, radius: box.radius + 4 } : { left: innerWidth / 2, top: innerHeight / 2, width: 0, height: 0, radius: 0 });

/** The window with a rounded hole at `r`, even-odd, so the veil dims and blurs everything else. */
function hole({ left: x, top: y, width: w, height: h, radius }: Box): string {
  const r = Math.min(radius, w / 2, h / 2);
  const arc = (toX: number, toY: number) => `A${r} ${r} 0 0 1 ${toX} ${toY}`;
  return `M0 0H${innerWidth}V${innerHeight}H0Z M${x + r} ${y}H${x + w - r}${arc(x + w, y + r)}V${y + h - r}${arc(x + w - r, y + h)}H${x + r}${arc(x, y + h - r)}V${y + r}${arc(x + r, y)}Z`;
}

/** Where the line goes: to the part's right (the sidebar's), or under it (above, when the part sits low). */
export type Side = "right" | "below";
export type Say = { left: number; top?: number; bottom?: number; centre?: boolean };

export function place(box: Box | null, side: Side): { mark: MarkAt; say: Say } {
  if (!box) return { mark: { x: innerWidth / 2, y: innerHeight / 2 - 70, size: 40 }, say: { left: innerWidth / 2, top: innerHeight / 2 - 30, centre: true } };
  const low = (y: number) => y > innerHeight * 0.6;
  // The line wraps in its max-width (theme.css) where a wide part leaves less room.
  const room = (left: number) => Math.min(left, innerWidth - 360);
  if (side === "right") {
    const y = box.top + Math.min(box.height / 2, 28);
    // Low parts (the sidebar's foot) take the mark above them, so the line clears the progress dashes.
    if (low(y)) {
      const x = box.left + box.width / 2;
      const above = box.top - 44;
      return { mark: { x, y: above, size: 40 }, say: { left: room(x + 36), bottom: Math.max(innerHeight - above - 24, 110) } };
    }
    const x = box.left + box.width + 32;
    return { mark: { x, y, size: 40 }, say: { left: room(x + 32), top: y - 24 } };
  }
  const x = box.left + 20;
  const up = low(box.top + box.height);
  const y = up ? box.top - 40 : box.top + box.height + 40;
  return { mark: { x, y, size: 40 }, say: up ? { left: room(x + 32), bottom: innerHeight - y - 24 } : { left: room(x + 32), top: y - 24 } };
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
  /** The tour steps aside while the app's own layer (the palette, a menu) is up. */
  aside: boolean;
  tint?: number;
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

export function Stage({ film, spot, veil, asking, aside, tint, mark, say, title, line, sayKey, stop, stops, onNext, onSkip }: StageProps) {
  const ring = ringOf(spot);
  return createPortal(
    <div role="dialog" aria-modal="false" aria-label="Tour" data-slot="tour" data-film={film} data-veil={(veil && !aside) || undefined} data-aside={aside || undefined} className="tour app-no-drag">
      {film && <div className="tour-ground" onClick={onNext} />}
      <div className="tour-veil" data-hole={hole(ring)} onClick={onNext} />
      {/* Shown, not asked: the whole window takes the click, the lit part too. */}
      {veil && !asking && !film && <div className="tour-catch" onClick={onNext} />}
      <div aria-hidden className="tour-ring" data-on={(veil && spot !== null) || undefined} data-tint={tint} data-left={ring.left} data-top={ring.top} data-width={ring.width} data-height={ring.height} data-r={ring.radius} />
      <div aria-hidden className="tour-mark" data-tint={tint} data-home={mark.home || undefined} data-x={mark.x} data-y={mark.y} data-size={mark.size}>
        <IntroMark clock={markClock} settled={false} loop still={reduced()} className="block size-full overflow-visible" />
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
  const rise = (selector: string, from: Keyframe, delay: number, duration = 900) =>
    [...document.querySelectorAll(selector)].map((element) => element.animate([{ opacity: 0, filter: "blur(6px)", ...from }, { opacity: 1, filter: "blur(0px)", transform: "none" }], { duration, delay, easing: ease, fill: "backwards" }));
  return [...rise('[data-slot="sidebar-panel"]', { transform: "translateX(-22px)" }, 0), ...rise(".content-card", { transform: "translateY(26px) scale(0.985)" }, 160), ...rise(".home-composer", { transform: "translateY(12px)" }, 1100, 700)];
}

/** Home's own mark kept out while the tour's stands on it, so the two never show at once. */
export const hideHomeMark = (ms: number) => homeMark()?.animate({ opacity: [0, 0] }, { duration: ms });
