import type { Mark } from "../rows";
import type { Going } from "./uncertain";

type Sent = { id: string; sent: number; updated?: number; mark?: Mark; placed?: number | null; snoozed?: number | null; queue?: { paused?: boolean; items: readonly { id: string }[] } | null };

/** A send moves its row and flips it to working at the click, until Rust catches up. One added to the queue moves when delivered. */
export function sentRows(goingOf: (id: string) => readonly Going[]) {
  const moved = new Map<string, { at: number; cid?: string; gone?: number; placed?: number | null }>();
  /** A refused send gives its row back immediately. */
  const dropped = (cid: string) => {
    for (const [id, each] of moved) if (each.cid === cid) moved.delete(id);
  };
  function of<R extends Sent>(row: R): R {
    const sends = goingOf(row.id).filter((each) => each.kind === "send" && each.at);
    const live = sends.filter((each) => !each.stuck && !each.removing);
    const was = moved.get(row.id);
    const last = live.reduce<(typeof live)[number] | undefined>((a, b) => (a && a.at! >= b.at! ? a : b), undefined);
    if (last) moved.set(row.id, { at: last.at!, cid: last.cid, placed: was?.cid === last.cid ? was.placed : row.placed });
    else if (sends.length > 0) moved.delete(row.id);
    else if (was && !was.gone) was.gone = Date.now();
    const now = moved.get(row.id);
    if (!now) return row;
    // One Rust queued instead keeps its place while it waits there for the work it goes after.
    const queue = row.queue?.items.some((each) => each.id === now.cid) ? row.queue : null;
    const waits = queue && row.mark === "working";
    // A reply may precede its row: hold through the next index pass, but not a failed send forever.
    if (row.sent >= now.at || (now.gone && (queue?.paused || (!waits && Date.now() - now.gone > 5000)))) {
      moved.delete(row.id);
      return row;
    }
    return {
      ...row,
      sent: Math.max(row.sent, now.at),
      ...(row.updated !== undefined && { updated: Math.max(row.updated, now.at) }),
      ...("mark" in row && { mark: "working" as Mark }),
      // As Rust's: a send takes it out of where a drag put it, till a later drag.
      ...(row.placed != null && row.placed === now.placed && { placed: null }),
      // And ends its snooze.
      ...(row.snoozed != null && { snoozed: null }),
    };
  }
  return { dropped, of };
}
