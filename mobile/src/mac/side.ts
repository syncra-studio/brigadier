// A second thread followed beside the open one, as the desktop's sideSource: a worker's page, its lead's still live.
import type { Frame } from "../../../app/shared/client";
import { store } from "../../../app/shared/store";
import { applyThreadFrame, mergePage, type Session } from "../../../app/shared/thread";
import { linkOf, macNow } from "../link";

/** A request to computer `pk`; 0 when it isn't connected, and the next sign-in starts over. */
export function send(pk: string, req: object, onReply: (f: Frame) => void): number {
  try {
    return linkOf(pk).request(req, onReply);
  } catch {
    return 0;
  }
}

/** `error`: why it can't be read, till it's followed again. */
export const side = store<{ id: string; session: Session | null; error?: string } | null>(null);
let [sideMac, sideRe, sideN, olderRe] = ["", 0, undefined as number | undefined, 0];
// Each item's place, kept across pushes so a streamed token costs a lookup, and the push waiting for the next frame, as the open thread's.
let itemAt = new Map<string, number>();
let itemsAt: Session["items"] | null = null;
let pending: { id: string; session: Session } | null = null;
let raf: number | null = null;

function flush() {
  if (raf !== null) (cancelAnimationFrame(raf), (raf = null));
  if (pending) side.set(pending);
  pending = null;
}

/** Whether `frame` is a push of the followed thread's watch on computer `pk`. */
export const isSide = (pk: string, frame: Frame) => sideRe !== 0 && pk === sideMac && frame.watch === sideRe;
/** The computer the followed thread is on, while one is. */
export const sideMacNow = () => (side.get() ? sideMac : "");

export function followSide(id: string | null, mac = macNow()) {
  flush();
  const was = side.get();
  // Another thread, or another computer: the last watch ends where it was.
  if (sideRe && (!id || mac !== sideMac)) send(sideMac, { op: "thread_unwatch", side: true }, () => {});
  side.set(id ? { id, session: was?.id === id ? was.session : null } : null);
  [sideRe, olderRe] = [0, 0];
  if (!id) return;
  [sideMac, sideN] = [mac, undefined];
  const re = (sideRe = send(mac, { op: "thread", session: id, side: true }, (reply) => {
    // The stream ended first: the next sign-in follows it again (`start`).
    if (re !== sideRe || reply.error === "closed") return;
    if (!reply.ok) return side.set({ id, session: side.get()?.session ?? null, error: reply.error ?? "error" });
    sideN = reply.n;
    side.set({ id, session: reply.session });
  }));
}

export function applySide(frame: Frame) {
  const now = pending ?? side.get();
  if (!now) return;
  if (frame.error) return (flush(), side.set({ id: now.id, session: now.session, error: frame.error }));
  if (frame.reset || (sideN !== undefined && frame.n !== sideN + 1)) return followSide(now.id, sideMac);
  if (!now.session || sideN === undefined) return;
  if (itemsAt !== now.session.items) itemAt = new Map(now.session.items.map((item, at) => [item.id, at]));
  const session = applyThreadFrame(now.session, frame, now.session.before ?? null, null, itemAt);
  itemsAt = session.items;
  sideN = frame.n;
  pending = { id: now.id, session };
  if (raf === null) raf = requestAnimationFrame(flush);
}

/** The page before the first row held, from the computer; false when there is none or one is on its way. */
export function sideOlder(): boolean {
  flush();
  const now = side.get();
  const before = now?.session?.before;
  if (!now || before == null || sideN === undefined || olderRe) return false;
  const [id, watching] = [now.id, sideRe];
  const re: number = (olderRe = send(sideMac, { op: "thread_older", session: id, before }, (reply) => {
    if (re !== olderRe) return;
    olderRe = 0;
    flush();
    const held = side.get();
    // Not one followed again meanwhile, whose rows it would no longer reach.
    if (!reply.ok || sideRe !== watching || held?.id !== id || !held.session) return;
    side.set({ id, session: mergePage(held.session, reply, held.session.before ?? null, held.session.after ?? null).session });
  }));
  return olderRe !== 0;
}
