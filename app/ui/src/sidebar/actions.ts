import { useEffect, useReducer, useSyncExternalStore } from "react";

import { laidOver, sessionActions } from "../../../shared/session/actions";
import { showToast } from "../components/toast";
import { ask } from "../daemon";
import { goingOf, uncertain } from "../session/uncertain";
import type { SessionRow } from "./words";

/* Pin, label, rename, seen, archive and restore, shown at once and settled by Rust, as the phone's [D30, D40, D58]. */
const actions = sessionActions(
  (args) => new Promise((done) => ask({ op: "run", args }, done)),
  (words, error) => showToast(words, error ? { tone: "error" } : undefined),
);
export const { pin, label, archive, restore, rename, seen } = actions;

/*
 * A send on its way moves its row at once [D30]: the click's time stands for Rust's `sent` until the log has the
 * message. Rust's reply can come before its row does, so it holds 5 s past the send's own end, a full index pass,
 * and no longer: a send that came to nothing lets the row go back. A queued message moves it when it's delivered.
 */
const moved = new Map<string, { at: number; gone?: number }>();
function sentNow(row: SessionRow): SessionRow {
  const sends = goingOf(row.id).filter((each) => each.kind === "send" && each.at);
  const live = sends.filter((each) => !each.stuck && !each.removing);
  const was = moved.get(row.id);
  if (live.length > 0) moved.set(row.id, { at: Math.max(...live.map((each) => each.at!)) });
  else if (sends.length > 0) moved.delete(row.id);
  else if (was && !was.gone) was.gone = Date.now();
  const now = moved.get(row.id);
  if (!now) return row;
  if (row.sent >= now.at || (now.gone && Date.now() - now.gone > 5000)) {
    moved.delete(row.id);
    return row;
  }
  return { ...row, sent: now.at, ...(row.updated !== undefined && { updated: Math.max(row.updated, now.at) }) };
}

/** The rows as they show: Rust's, with each action still going laid over in order, and a send on its way. */
export function useShown(list: SessionRow[] | undefined): SessionRow[] | undefined {
  const pending = useSyncExternalStore(actions.queues.subscribe, actions.queues.get);
  const [, sent] = useReducer((count: number) => count + 1, 0);
  useEffect(() => {
    const stop = uncertain.subscribe(sent);
    return () => void stop();
  }, []);
  useEffect(() => actions.caught(list), [list]);
  return laidOver(list, pending)?.map(sentNow);
}
