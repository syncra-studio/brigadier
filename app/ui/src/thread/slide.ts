/**
 * What a turn adds to the thread slides into place instead of jumping there [D130]: transform and opacity only, through
 * the Web Animations API (no inline styles), each slide added onto one still under way; nothing under Reduce Motion.
 */

const SLIDE_MS = 180;
/** The jump to the end: an ease-out cubic over this long. */
const JUMP_MS = 260;
const EASE = "cubic-bezier(0.2, 0, 0, 1)";

/** Whether the browser can keep the view at the end by itself (the end snap). */
export const canSnap = () => CSS.supports("container-type", "scroll-state") && CSS.supports("scroll-snap-type", "block proximity");
export const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * `target` drawn `by` px off where it now is, sliding into place; more than `most` (a view) just jumps. Its parent clips
 * it only while it slides, so a slide never adds to what scrolls, and a row Virtua hasn't measured yet isn't cut off.
 */
export function slide(target: Element | null | undefined, by: number, most: number) {
  if (!target || Math.abs(by) < 1 || Math.abs(by) > most || reduced()) return;
  const clip = target.parentElement;
  clip?.toggleAttribute("data-sliding", true);
  const done = () => target.getAnimations().length || clip?.removeAttribute("data-sliding");
  target.animate([{ transform: `translateY(${by}px)` }, { transform: "translateY(0)" }], { duration: SLIDE_MS, easing: EASE, composite: "add" }).finished.then(done, done);
}

/** How far a slide under way draws `scroller`'s rows (its clip's first child) off their place. */
export function slid(scroller: Element) {
  const clip = scroller.firstElementChild;
  const rows = clip?.firstElementChild;
  return clip && rows ? rows.getBoundingClientRect().top - clip.getBoundingClientRect().top : 0;
}

/** A fold removes rows above the last reply at the same time as it adds the answer below.
 * Ease from the last visible row that survived, not from the list's change in height. */
export function foldSlide() {
  const seen = new Map<string, number>();
  return (el: HTMLElement | null, running: boolean) => {
    if (!el || reduced()) return seen.clear();
    if (!running && !seen.size) return;
    const rows = el.firstElementChild?.firstElementChild;
    if (!rows) return;
    const top = el.getBoundingClientRect().top + (running ? slid(el) : 0);
    let by = 0;
    if (running) seen.clear();
    for (const node of rows.querySelectorAll<HTMLElement>("[data-item]")) {
      const id = node.dataset.item!;
      const box = node.getBoundingClientRect();
      const y = box.top - top;
      if (running) {
        if (y < el.clientHeight && y + box.height > 0) seen.set(id, y);
      } else if (seen.has(id)) by = seen.get(id)! - y;
    }
    if (!running) {
      // The footer and then Virtua's corrected heights can resize twice before one paint.
      requestAnimationFrame(() => seen.clear());
      slide(rows, by, el.clientHeight);
    }
  };
}

/** The rows of these ids in `scroller`'s view fade in. */
export function fadeIn(scroller: Element, ids: readonly string[]) {
  if (reduced()) return;
  const bottom = scroller.getBoundingClientRect().bottom;
  for (const id of ids) {
    const row = scroller.querySelector(`[data-item="${CSS.escape(id)}"]`);
    if (row && row.getBoundingClientRect().top < bottom) row.animate([{ opacity: 0 }, {}], { duration: SLIDE_MS, easing: "ease-out" });
  }
}

/** `el` eased to its end from `from` px above it, until within `near` of it, then `done`; gives back its cancel. */
export function toEndEased(el: HTMLElement, from: number, near: number, done: () => void): () => void {
  const start = performance.now();
  let frame = 0;
  const step = (now: number) => {
    const a = Math.min(1, (now - start) / JUMP_MS);
    el.scrollTop = Math.max(0, el.scrollHeight - el.clientHeight - from * (1 - a) ** 3);
    if (a < 1 && el.scrollHeight - el.clientHeight - el.scrollTop > near) return void (frame = requestAnimationFrame(step));
    done();
  };
  frame = requestAnimationFrame(step);
  return () => cancelAnimationFrame(frame);
}
