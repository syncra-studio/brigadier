import { type Spring, spring } from "../sidebar/motion";
import type { Point } from "./peek";

/** What moves: the frame (the card with its buttons), the card in it, the buttons beside it and the backdrop. */
export type PeekParts = Record<"frame" | "card" | "bar" | "backdrop", HTMLElement>;

const OPEN: Spring = [0.245, 0.865];
const CLOSE: Spring = [0.225, 0.895];
/** With reduced motion Peek only fades. */
const FADE = { easing: "ease-out", duration: 300 };
/** How wide the card is where it was clicked, half as tall, and how far its buttons tuck behind it. */
const SPOT = 80;
const TUCK = 64;

/**
 * Peek's card springing out of `origin`, or back into it, its header staying at its top; `done` once it has. Closed
 * half open, it goes back from where it is. Its layout never changes: only transforms, clips and opacity move.
 */
export function movePeek(parts: PeekParts, origin: Point, open: boolean, done: () => void): void {
  const { frame, card, bar, backdrop } = parts;
  const still = !spring(OPEN).duration;
  const { offsetWidth: width, offsetHeight: height } = frame;
  const scale = Math.min(Math.max(SPOT / width, 0.04), 0.5);
  const cut = height - Math.min(height, width / 2);
  const x = origin.x - (frame.offsetLeft + width / 2);
  const y = origin.y - (frame.offsetTop + height / 2 - (cut / 2) * scale);
  const small = {
    frame: still ? { opacity: 0 } : { transform: `translate(${x}px, ${y}px) scale(${scale})`, opacity: open ? 1 : 0 },
    card: { clipPath: `inset(0px 0px ${cut}px 0px round 0px)` },
    // Behind the card's near edge, on its left where the app reads right to left.
    bar: { transform: `translateX(${bar.offsetLeft > 0 ? -TUCK : TUCK}px)` },
    backdrop: { opacity: 0 },
  };
  const full = {
    frame: still ? { opacity: 1 } : { transform: "translate(0px, 0px) scale(1)", opacity: 1 },
    card: { clipPath: `inset(0px 0px 0px 0px round ${getComputedStyle(card).borderTopLeftRadius})` },
    bar: { transform: "translateX(0px)" },
    backdrop: { opacity: 1 },
  };
  let from: Record<keyof PeekParts, Keyframe> = small;
  if (!open) {
    const { transform, opacity } = getComputedStyle(frame);
    const { clipPath } = getComputedStyle(card);
    from = {
      frame: still ? { opacity } : { transform, opacity },
      card: clipPath === "none" ? full.card : { clipPath },
      bar: { transform: getComputedStyle(bar).transform },
      backdrop: { opacity: getComputedStyle(backdrop).opacity },
    };
    for (const each of Object.values(parts)) for (const move of each.getAnimations()) move.cancel();
  }
  const to = open ? full : small;
  const names = still ? (["frame", "backdrop"] as const) : (["frame", "card", "bar", "backdrop"] as const);
  const moves = names.map((name) => {
    // The backdrop comes with the closing spring and goes with the opening one.
    const how = still ? FADE : spring((name === "backdrop") === open ? CLOSE : OPEN);
    return parts[name].animate([from[name], to[name]], { ...how, fill: open ? "none" : "forwards" });
  });
  // One cancelled, as the card closes half open, isn't done.
  void Promise.all(moves.map((each) => each.finished)).then(done, () => {});
}
