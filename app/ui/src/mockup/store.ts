// The session's visual mockups, pushed by Rust with each thread snapshot and delta frame.
import { useSyncExternalStore } from "react";

import type { Mockup } from "../../../shared/mockup";

const bySession = new Map<string, Mockup[]>();
const byId = new Map<string, Mockup>();
const listeners = new Set<() => void>();
let activeSession = "";

const notify = () => listeners.forEach((listener) => listener());
const subscribe = (listener: () => void) => (listeners.add(listener), () => void listeners.delete(listener));
const EMPTY: Mockup[] = [];

export function showMockups(session: string): void {
  activeSession = session;
  notify();
}

export function setMockups(session: string, list: Mockup[] | undefined): void {
  if (!list) return;
  bySession.set(session, list);
  for (const item of list) byId.set(item.id, item);
  notify();
}

/** Keeps an inline mockup record (including inherited mockups from a fork's parent) resolvable by id. */
export function rememberMockup(mockup: Mockup): void {
  const existing = byId.get(mockup.id);
  // An older copy (a stale row or a fork's parent) never overwrites a newer draw of the set.
  if (existing && (existing.at > mockup.at || (existing.at === mockup.at && existing.items.length === mockup.items.length))) return;
  byId.set(mockup.id, mockup);
  notify();
}

export function useSessionMockups(session: string): readonly Mockup[] {
  return useSyncExternalStore(subscribe, () => bySession.get(session || activeSession) ?? EMPTY);
}

export function useMockupById(session: string, id: string): Mockup | null {
  return useSyncExternalStore(subscribe, () => {
    const list = bySession.get(session || activeSession) ?? EMPTY;
    if (!id) return list.at(-1) ?? null;
    return list.find((item) => item.id === id) ?? byId.get(id) ?? null;
  });
}
