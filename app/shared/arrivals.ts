// The rows that came under the rest since the list last drew, to fade in, in both apps.
import type { Line } from "./lines";

const DRAWN_MAX = 64;
/** Command ids already drawn as pending bubbles, so their real row takes their place without fading in again. */
const drawnPending = new Set<string>();
export function markSentDrawn(cid: string): void {
  if (!cid || drawnPending.has(cid)) return;
  drawnPending.add(cid);
  if (drawnPending.size > DRAWN_MAX) drawnPending.delete(drawnPending.values().next().value!);
}

/** Where in `now` the last row `was` also had is, -1 with none: the ends are looked at first, so only rows that moved cost a whole pass. */
export function lastHeld(was: readonly Line[], now: readonly Line[]): number {
  const end = was.at(-1)?.id;
  if (end === undefined) return -1;
  if (now.at(-1)?.id === end) return now.length - 1;
  if (now[was.length - 1]?.id === end) return was.length - 1;
  const had = new Set(was.map((line) => line.id));
  return now.findLastIndex((line) => had.has(line.id));
}

/** The rows that came under the rest since `was`, to fade in: none when none came, they took others' place (a group),
 * or they are a user message whose pending bubble was already on screen, or the header under it [D130]. */
export function cameUnder(was: readonly Line[], now: readonly Line[]): string[] {
  if (!was.length || now.length <= was.length) return [];
  const last = lastHeld(was, now);
  if (last < 0) return [];
  return now
    .slice(Math.max(last + 1, was.length))
    .filter((line) => !(line.type === "work" && drawnPending.has(line.turn.id)))
    .filter((line) => !(line.type === "item" && line.item.kind === "message" && line.item.role === "user" && line.item.cid && drawnPending.has(line.item.cid)))
    .map((line) => line.id);
}
