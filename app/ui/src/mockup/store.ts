// The mockups the open thread shows, as Rust pushed them with its snapshot and after each write [mockup-rebuild D7]:
// the tab, its icon, the chat row and the cards all read these, never a poll.
import { useSyncExternalStore } from "react";

import type { Mockup } from "../../../shared/mockup";

/** Each session's mockups as last pushed, kept so a cached thread opened while disconnected still shows its own. */
const lists = new Map<string, Map<string, Mockup>>();
let mockups = new Map<string, Mockup>();
/** The session they came with; null till its thread's snapshot is in. */
let shownIn: string | null = null;
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => (listeners.add(l), () => listeners.delete(l));

/** Session `session`'s mockups, whole, as Rust sent them. */
export function setMockups(session: string, list: Mockup[] | undefined): void {
  lists.set(session, new Map((list ?? []).flatMap((m) => (m.worker ? [[m.worker, m] as const] : []))));
  showMockups(session);
}

/** The thread of `session` opens: its last pushed mockups show till its snapshot's come, none if never pushed. */
export function showMockups(session: string): void {
  const kept = lists.get(session);
  mockups = kept ?? new Map();
  shownIn = kept ? session : null;
  listeners.forEach((l) => l());
}

/** Session `owner`'s tab showed worker `wid`'s mockup up to `news`: shown at once, till Rust's next push says so too. */
export function markSeen(owner: string, wid: string, news: number): void {
  const m = mockups.get(wid);
  if (!m) return;
  const others = m.sessions.filter((s) => s.id !== owner);
  const role = m.lead === owner ? "lead" : "reuse";
  mockups = new Map(mockups).set(wid, { ...m, sessions: [...others, { id: owner, role, seen: news }] });
  if (shownIn) lists.set(shownIn, mockups);
  listeners.forEach((l) => l());
}

/** Worker `wid`'s mockup as Rust has it now; null till the thread is in, or when there is none (or no `wid`). */
export const useMockup = (wid: string): Mockup | null => useSyncExternalStore(subscribe, () => mockups.get(wid) ?? null);

/** The thread's mockups are in and none is worker `wid`'s: it was deleted before its record was kept. */
export const useGone = (wid: string): boolean => useSyncExternalStore(subscribe, () => shownIn !== null && !mockups.has(wid));

/** Every mockup the open thread shows, by worker: the worker chips word theirs as the tab does. */
export const useMockups = (): ReadonlyMap<string, Mockup> => useSyncExternalStore(subscribe, () => mockups);
