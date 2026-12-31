import { useEffect, useReducer, useRef } from "react";

import type { Row } from "../daemon";

export type { Mark, Reset } from "../../../shared/rows";
import type { Mark, Reset } from "../../../shared/rows";

/** What a sidebar row draws: the daemon's row, its mark and the facts behind it [D65, D173]. */
export type SessionRow = {
  id: string;
  title: string;
  /** The fold's state, the fact behind the mark; only ever shown through its words here. */
  state: string;
  /** What the state is about, as Rust says: a question's text, `{approval: id}`, a limit's message… */
  reason?: unknown;
  mark: Mark;
  /** When a usage limit resets (ms), if its CLI said; null otherwise [D74]. */
  resets: number | null;
  /** Its carry-on at the reset, or why it won't go by itself [C34, C54]. */
  reset?: Reset | null;
  /** The daemon's own switch of its limit is due or under way (proposed) [C6, D51]. */
  switching?: boolean;
  /** The user's last send, else when the session was made (ms): the list's order. */
  sent: number;
  /** Its last activity, the user's or an agent's (ms): View's other order [D655]. */
  updated?: number;
  /** When a turn last ended (ms); later than the user last saw it, the row is unread. */
  finished: number;
  /** Its project's id; null for a session from before projects. */
  project: string | null;
  /** Its labels' names, in the order given [D3101, D3103]. */
  labels?: string[];
} & Pick<Row, "space" | "within" | "pinned" | "snoozed" | "placed" | "touched" | "archived" | "lifecycle" | "forkOf" | "folder" | "schedule" | "scheduling" | "worker" | "ask" | "running" | "holding" | "workersBusy" | "workerNeeds" | "workerBg" | "background" | "watches">;

export type Project = { id: string; name: string; folder: string; icon?: string | null; colour?: number | null };

;
export { hueOf, projectInitials, statusWords } from "../../../shared/rows";
import { resetAhead, statusWords } from "../../../shared/rows";
import { RESET_POLL_MS } from "../../../shared/sidebar";

/** statusWords for a row left on screen: it draws again until the limit's reset time has passed [D379]. */
export function useStatusWords(row: SessionRow): string | null {
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const ahead = resetAhead(row.resets);
  useEffect(() => {
    if (!ahead) return;
    // A poll, not one timeout to the reset: timers don't run while the Mac sleeps.
    const timer = setInterval(redraw, RESET_POLL_MS);
    return () => clearInterval(timer);
  }, [ahead]);
  return statusWords(row);
}

function sameVal(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => sameVal(v, b[i]));
  const ak = Object.keys(a as Record<string, unknown>);
  if (ak.length !== Object.keys(b as Record<string, unknown>).length) return false;
  return ak.every((k) => Object.hasOwn(b, k) && sameVal((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

/** Whether two session rows draw the same in the sidebar and tab bar (ignoring stream-tick fields). */
export function sameSidebarRow(a: SessionRow, b: SessionRow): boolean {
  if (a === b) return true;
  const lhs = a as Record<string, unknown>;
  const rhs = b as Record<string, unknown>;
  let seen = 0;
  for (const key of Object.keys(lhs)) {
    if (key === "updated" || key === "items") continue;
    if (!Object.hasOwn(rhs, key) || !sameVal(lhs[key], rhs[key])) return false;
    seen++;
  }
  let other = 0;
  for (const key of Object.keys(rhs)) if (key !== "updated" && key !== "items") other++;
  return seen === other;
}

/** `row`, the same object while it draws the same. */
export function useSameRow(row: SessionRow | undefined): SessionRow | undefined {
  const last = useRef(row);
  if (!row || !last.current || !sameSidebarRow(last.current, row)) last.current = row;
  return last.current;
}
