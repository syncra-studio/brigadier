// Where a picture in picture snaps as it's dropped over the chat (places.tsx), and a bubble's size.

/** A bubble's circle, and its height with the name under it. */
export const BUBBLE = 72;
export const BUBBLE_TALL = 96;
/** How near one of its spots a dropped PiP snaps to it; anywhere else it stays where it's dropped. */
const PULL = 56;
export type Spot = { x: number; y: number };
/** Where a PiP of `w`×`h` snaps in the chat's area `room`, in the window's pixels: its four corners and four edges' middles. */
export function spotsIn(room: DOMRect, w: number, h: number, gap: number): Spot[] {
  const [l, r, t, b] = [room.left + gap, room.right - gap - w, room.top + gap, room.bottom - gap - h];
  const [x, y] = [(l + r) / 2, (t + b) / 2];
  return [{ x: l, y: t }, { x, y: t }, { x: r, y: t }, { x: l, y }, { x: r, y }, { x: l, y: b }, { x, y: b }, { x: r, y: b }];
}
export const nearest = (spots: Spot[], at: Spot) => spots.reduce<Spot | undefined>((best, each) => (Math.hypot(each.x - at.x, each.y - at.y) < (best ? Math.hypot(best.x - at.x, best.y - at.y) : PULL) ? each : best), undefined);
