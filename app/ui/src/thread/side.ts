// A second thread followed beside the open one (`side`): a note's chat or a worker, its replies streaming in while the
// session's thread stays the open one. The one asked for last is followed; the others show their kept rows.
import { applyThreadFrame, mergePage } from "../../../shared/thread-merge";
import { ask, isLinked, keep, left, send } from "../daemon";
import type { Session } from "./item";
import type { Source } from "./thread";

const sides = new Map<() => void, string>();
let side: string | undefined;
let sideSession: Session | null = null;
let sideRe = 0;
let sideN: number | undefined;
// Why the followed chat can't be read (`not_found`: it's gone), and whether an older page is on its way.
let sideError: string | null = null;
let sideOlder = false;
// Each item's place, kept across pushes so a streamed token costs a lookup, and the frame its pushes wait for, as the open thread's.
let itemAt = new Map<string, number>();
let itemsAt: Session["items"] | null = null;
let sideFrame = 0;
function tell(): void {
  sideFrame = 0;
  for (const listener of sides.keys()) listener();
}
function setSide(next: Session | null, error: string | null = null, coalesce = false): void {
  sideSession = next;
  sideError = error;
  if (coalesce) return void (sideFrame ||= requestAnimationFrame(tell));
  if (sideFrame) cancelAnimationFrame(sideFrame);
  tell();
}
/** The session followed now, if any. */
export const sideNow = (): string | undefined => side;
export function followSide(): void {
  sideN = undefined;
  if (sideError) setSide(sideSession);
  if (!isLinked()) return;
  sideRe = side ? send({ op: "thread", session: side, side: true, pieces: true }) : 0;
  if (!side) send({ op: "thread_unwatch", side: true });
}
/** The connection dropped: the next snapshot starts it again. */
export const dropSide = () => void (sideN = undefined);
function pickSide(): void {
  const want = [...sides.values()].at(-1);
  if (want === side) return;
  if (side && sideSession) keep(side, sideSession);
  side = want;
  setSide(want ? (left.get(want) ?? null) : null);
  followSide();
}
/** A push of the followed thread's watch; false when it isn't one. */
export function applySide(frame: Record<string, any>): boolean {
  if (!side || frame.watch !== sideRe) return false;
  if (frame.reset || (sideN !== undefined && frame.n !== sideN + 1)) return (followSide(), true);
  if (frame.error) return (setSide(sideSession, frame.error), true);
  if (!sideSession || sideN === undefined) return true;
  sideN = frame.n;
  if (itemsAt !== sideSession.items) itemAt = new Map(sideSession.items.map((item, at) => [item.id, at]));
  const next = applyThreadFrame(sideSession, frame, sideSession.before ?? null, null, itemAt);
  if (!next) return (followSide(), true);
  itemsAt = next.items;
  setSide(next, null, true);
  return true;
}
/** The answer to the followed thread's watch; false when it isn't one. */
export function sideReply(frame: Record<string, any>): boolean {
  if (!side || frame.re !== sideRe) return false;
  if (!frame.ok) return (setSide(sideSession, frame.error ?? "error"), true);
  sideN = frame.n;
  setSide(frame.session);
  return true;
}
/** A session's thread followed beside the open one while it's read, as a view's source; with `follow` off, its kept rows.
 *  `error`: why it can't be read, till `retry` follows it again. */
export const sideSource = (id: string, follow = true): Source & { error(): string | null; retry(): void } => ({
  subscribe(listener) {
    if (!follow) return () => {};
    sides.set(listener, id);
    pickSide();
    return () => (sides.delete(listener), pickSide());
  },
  get: () => (side === id ? sideSession : (left.get(id) ?? null)),
  error: () => (side === id ? sideError : null),
  retry: () => void (side === id && followSide()),
  older() {
    const before = side === id ? sideSession?.before : null;
    if (sideOlder || before == null || sideN === undefined) return;
    sideOlder = true;
    const re = sideRe;
    ask({ op: "thread_older", session: id, before }, (frame) => {
      sideOlder = false;
      // Not one followed again meanwhile (another chat, a reconnect), whose rows it would no longer reach.
      if (side !== id || sideRe !== re || !sideSession || !frame.ok) return;
      setSide(mergePage(sideSession, frame, sideSession.before ?? null, sideSession.after ?? null).session);
    });
  },
});
