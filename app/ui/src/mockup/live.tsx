// A mockup as Rust has it (`mockup <wid>`, relay/mockup/tab.rs), read live for its tab group's label and tabs, each
// variant's bar, and its row in the chat with Open [D2055, D2066, D560].
import { useEffect, useSyncExternalStore } from "react";

import { useThread } from "../daemon";
import { showToast } from "../components/toast";
import { daemonRun, failure } from "../session/composer";
import { busy, type Mockup, ready as allIn, stopped, type Variant } from "../../../shared/mockup";
import { type MockupMoment, MockupRow } from "./row";

export { variantName } from "../../../shared/mockup";

// shortcut: polled every 1.5 s while shown, as Rust pushes no mockup change; push it with the rows if the poll shows.
const POLL_MS = 1500;
const mockups = new Map<string, Mockup | null>();
const watchers = new Map<string, { n: number; timer: number }>();
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => (listeners.add(l), () => void listeners.delete(l));

/** Reads worker `wid`'s mockup again now: after a Send or Use, so its bar follows at once. */
export function poll(wid: string) {
  void daemonRun(["mockup", wid]).then((reply) => {
    // The link down says nothing of the mockup: it stays as last read.
    if (reply.error === "disconnected") return;
    const next = reply.ok === false ? null : (reply as unknown as Mockup);
    if (JSON.stringify(next) === JSON.stringify(mockups.get(wid))) return;
    mockups.set(wid, next);
    listeners.forEach((l) => l());
  });
}

function watch(wid: string) {
  const w = watchers.get(wid);
  if (w) w.n += 1;
  else {
    poll(wid);
    watchers.set(wid, { n: 1, timer: window.setInterval(() => poll(wid), POLL_MS) });
  }
  return () => {
    const now = watchers.get(wid);
    if (now && --now.n === 0) {
      window.clearInterval(now.timer);
      watchers.delete(wid);
    }
  };
}

/**
 * The mockup any of `wids` (its variants' workers) draws, as Rust has it now, read by the first not known gone, so
 * every tab and row of one mockup shares one read; null till read, or when none is there.
 */
export function useMockup(...wids: string[]): Mockup | null {
  const wid = useSyncExternalStore(subscribe, () => wids.find((w) => w && mockups.get(w) !== null) ?? "");
  useEffect(() => (wid ? watch(wid) : undefined), [wid]);
  return useSyncExternalStore(subscribe, () => mockups.get(wid) ?? null);
}

/** Worker `worker`'s variant of the mockup its tab group `group` is of. */
export function useVariant(group: string | undefined, worker: string | undefined): Variant | null {
  const mockup = useMockup(...(group && worker ? [group, worker] : []));
  return mockup?.variants.find((v) => v.worker === worker) ?? null;
}

/** Brings the mockup's tab group to the front of `owner`'s tabs, those closed back: the user's Open. */
export function openMockup(owner: string, worker: string) {
  void daemonRun(["mockup", worker, "open", owner]).then((reply) => reply.ok === false && showToast(failure(reply), { tone: "error" }));
}

/** The chat row's moment, from where the mockup is now. */
function momentOf(mockup: Mockup | null, count: number): MockupMoment {
  if (!mockup) return { kind: "drawing", count };
  if (mockup.picked && mockup.real) return { kind: "built", letter: mockup.picked };
  if (mockup.picked) return mockup.building ? { kind: "picked", letter: mockup.picked } : { kind: "built", letter: mockup.picked };
  if (stopped(mockup)) return { kind: "stopped" };
  if (allIn(mockup)) return { kind: "ready", round: null, open: true };
  const doing = mockup.variants.find((v) => v.drawing && v.doing)?.doing;
  return busy(mockup) ? { kind: "drawing", count: mockup.count, doing } : { kind: "waiting" };
}

/** Where the round a note started is now: drawn once its variants are past it or one was picked, as the row outlives it. */
function noteRound(mockup: Mockup | null, on: string[], round: number): "drawing" | "drawn" | "stopped" {
  if (!mockup) return "drawing";
  if (mockup.picked) return "drawn";
  const of = mockup.variants.filter((v) => on.includes(v.letter));
  if (of.length && of.every((v) => v.round > round || (v.round === round && v.drawn))) return "drawn";
  return of.length && of.every((v) => v.stopped) ? "stopped" : "drawing";
}

/**
 * "Plan card mockup · drawing 3 variants · Open" in the lead's chat, "Plan card mockup ready · pick one with Use, or
 * leave a note · Open" once its variants are in, or a send of the user's note, "You → Plan card mockup · 1 note on B ·
 * round 2 drawing"; Open brings its tab group to the front.
 */
export function LiveMockupRow({ worker, workers, count, on, round }: { worker: string; workers?: string[] | null; count: number; on?: string[] | null; round?: number | null }) {
  const owner = useThread()?.id ?? "";
  const all = workers?.length ? workers : [worker];
  const mockup = useMockup(...all);
  // Every one read, and not there: its workers were deleted, so there's nothing to open.
  const gone = useSyncExternalStore(subscribe, () => all.every((w) => mockups.get(w) === null));
  const moment: MockupMoment = round ? { kind: "notes", count, on: on ?? [], round, now: noteRound(mockup, on ?? [], round) } : gone ? { kind: "deleted" } : momentOf(mockup, count);
  return <MockupRow title={mockup?.title} moment={moment} live={!round && busy(mockup)} onOpen={gone ? undefined : () => openMockup(owner, mockup?.variants[0]?.worker ?? worker)} />;
}
