import type { Mark } from "../rows";
import type { Going } from "./uncertain";

/** A send moves its row and flips it to working at the click, until Rust catches up. Queued messages move when delivered. */
export function sentRows(goingOf: (id: string) => readonly Going[]) {
  const moved = new Map<string, { at: number; cid?: string; gone?: number }>();
  /** A refused or queued send gives its row back immediately. */
  const dropped = (cid: string) => {
    for (const [id, each] of moved) if (each.cid === cid) moved.delete(id);
  };
  function of<R extends { id: string; sent: number; updated?: number; mark?: Mark }>(row: R): R {
    const sends = goingOf(row.id).filter((each) => each.kind === "send" && each.at);
    const live = sends.filter((each) => !each.stuck && !each.removing);
    const was = moved.get(row.id);
    const last = live.reduce<(typeof live)[number] | undefined>((a, b) => (a && a.at! >= b.at! ? a : b), undefined);
    if (last) moved.set(row.id, { at: last.at!, cid: last.cid });
    else if (sends.length > 0) moved.delete(row.id);
    else if (was && !was.gone) was.gone = Date.now();
    const now = moved.get(row.id);
    if (!now) return row;
    // A reply may precede its row: hold through the next index pass, but not a failed send forever.
    if (row.sent >= now.at || (now.gone && Date.now() - now.gone > 5000)) {
      moved.delete(row.id);
      return row;
    }
    return {
      ...row,
      sent: Math.max(row.sent, now.at),
      ...(row.updated !== undefined && { updated: Math.max(row.updated, now.at) }),
      ...("mark" in row && { mark: "working" as Mark }),
    };
  }
  return { dropped, of };
}
