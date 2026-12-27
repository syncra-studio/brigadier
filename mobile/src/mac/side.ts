// A second thread followed beside the open one, as the desktop's sideSource: a worker's page, its lead's still live.
import type { Frame } from "../../../app/shared/client";
import { store } from "../../../app/shared/store";
import type { Session } from "../../../app/shared/thread";
import { applyThreadFrame, mergePage } from "../../../app/shared/thread-merge";
import { linkOf, macNow } from "../link";
import { pieces } from "../pair/pair";
import { fast, since, snapshot, type Saved } from "./resume";

// A stream can already be shown while connecting. Only start() has seen sign-in finish.
export const signedStreams = new Map<string, number>();

/** A request to computer `pk`; 0 when it isn't connected, and the next sign-in starts over. */
export function send(pk: string, req: object, onReply: (f: Frame) => void): number {
  const link = linkOf(pk);
  if (link.streamNow() < 0 || signedStreams.get(pk) !== link.streamNow()) return 0;
  try {
    return link.request(req, onReply);
  } catch {
    return 0;
  }
}

/** `error`: why it can't be read, till it's followed again. */
export const side = store<{ id: string; session: Saved | null; error?: string } | null>(null);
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

export function followSide(id: string | null, mac = macNow(), fresh = false) {
  flush();
  const was = side.get();
  // Another thread, or another computer: the last watch ends where it was.
  if (sideRe && (!id || mac !== sideMac)) send(sideMac, { op: "thread_unwatch", side: true }, () => {});
  const session = !fresh && mac === sideMac && was?.id === id ? was.session : null;
  [sideMac, sideN, sideRe, olderRe] = [mac, undefined, 0, 0];
  side.set(id ? { id, session } : null);
  if (!id) return;
  const re = (sideRe = send(mac, { op: "thread", session: id, side: true, ...since(mac, session), ...(pieces(mac) && { pieces: true }) }, (reply) => {
    // The stream ended first: the next sign-in follows it again (`start`).
    if (re !== sideRe || mac !== sideMac || side.get()?.id !== id || reply.error === "closed") return;
    if (!reply.ok) return side.set({ id, session: side.get()?.session ?? null, error: reply.error ?? "error" });
    const next = snapshot(reply, session);
    if (!next) return followSide(id, mac, true);
    sideN = reply.n;
    side.set({ id, session: next });
  }));
}

export function applySide(frame: Frame) {
  const now = pending ?? side.get();
  if (!now || frame.thread !== now.id) return;
  if (frame.error) return (flush(), side.set({ id: now.id, session: now.session, error: frame.error }));
  if (frame.reset || (sideN !== undefined && frame.n !== sideN + 1)) return followSide(now.id, sideMac);
  if (!now.session || sideN === undefined) return;
  if (itemsAt !== now.session.items) itemAt = new Map(now.session.items.map((item, at) => [item.id, at]));
  const session = applyThreadFrame(now.session, frame, now.session.before ?? null, null, itemAt);
  if (!session) return followSide(now.id, sideMac, true);
  itemsAt = session.items;
  sideN = frame.n;
  const next: Saved = { ...session, n: frame.n };
  pending = { id: now.id, session: next };
  if (raf === null) raf = requestAnimationFrame(flush);
}

/** The page before the first row held, from the computer; false when there is none or one is on its way. */
export function sideOlder(): boolean {
  flush();
  const now = side.get();
  const before = now?.session?.before;
  if (!now || before == null || sideN === undefined || olderRe) return false;
  const [id, watching, mac] = [now.id, sideRe, sideMac];
  const re: number = (olderRe = send(mac, { op: "thread_older", session: id, before, ...(fast(mac) && { limit: 80 }) }, (reply) => {
    if (re !== olderRe || sideMac !== mac || sideRe !== watching) return;
    olderRe = 0;
    flush();
    const held = side.get();
    // Not one followed again meanwhile, whose rows it would no longer reach.
    if (!reply.ok || held?.id !== id || !held.session) return;
    side.set({ id, session: mergePage(held.session, reply, held.session.before ?? null, held.session.after ?? null).session });
  }));
  return olderRe !== 0;
}
