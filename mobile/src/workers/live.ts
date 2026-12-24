// A thread on a worker's page, the worker's or a review's, after the desktop's useLive (workers/live.tsx).
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { Frame } from "../../../app/shared/client";
import type { Session } from "../../../app/shared/thread";
import { ask, shownStream } from "../link";
import { followSide, lists, side, sideOlder } from "../mac/mac";

/** The desktop's 1.5 s, twice as long over the phone's link. */
const PEEK_MS = 3000;
/** How many rows further back a thread only read reaches at a time. */
const OLDER = 60;

/**
 * Session `id`'s thread: as the side has it while `follow` (the page follows one at a time), else Rust's snapshot, read
 * again as its row changes and as the computer is back, at most once per PEEK_MS; what it held stays meanwhile.
 * `error`: why the last read failed, till one works; `retry` reads it again; `older` gets the page before the first row.
 */
export function useLive(id: string, follow: boolean) {
  const followed = useSyncExternalStore(side.subscribe, () => (follow && side.get()?.id === id ? side.get() : null));
  const updated = useSyncExternalStore(lists.subscribe, () => (follow ? undefined : lists.get().rows.find((row) => row.id === id)?.updated));
  const conn = useSyncExternalStore(lists.subscribe, () => (lists.get().ready ? shownStream() : -1));
  const [error, setError] = useState<string>();
  const [, redraw] = useState(0);
  const kept = useRef<Session | null>(null);
  kept.current = followed?.session ?? kept.current;
  const last = useRef({ at: 0, asked: 0, shown: 0 });
  const peek = useCallback((back = 0) => {
    const asked = ++last.current.asked;
    last.current.at = Date.now();
    const held = kept.current;
    void ask({ op: "peek", session: id, ...(held && { from: Math.max(1, (held.before ?? 1) - back) }) })
      .catch(() => ({ ok: false, error: "closed" }) as Frame)
      .then((reply) => {
        // In the order asked: over a slow link the next is often asked before this one is in.
        if (asked < last.current.shown) return;
        last.current.shown = asked;
        if (reply.ok) kept.current = reply.session;
        // The stream ended first: it's read again once the computer is back.
        setError(reply.ok || reply.error === "closed" ? undefined : (reply.error ?? "error"));
        redraw((n) => n + 1);
      });
  }, [id]);
  useEffect(() => {
    if (follow || conn < 0) return;
    const timer = setTimeout(() => peek(), Math.max(0, last.current.at + PEEK_MS - Date.now()));
    return () => clearTimeout(timer);
  }, [follow, updated, conn, peek]);
  return {
    session: kept.current,
    error: follow ? followed?.error : error,
    retry: () => (follow ? followSide(id) : peek()),
    older: () => (follow ? sideOlder() : (peek(OLDER), true)),
  };
}
