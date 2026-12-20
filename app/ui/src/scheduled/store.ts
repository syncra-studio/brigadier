import { useEffect, useSyncExternalStore } from "react";

import type { Schedule, Schedules, When } from "../../../shared/schedules";
import { ask, type Row, useDaemonStatus, useRows } from "../daemon";
import { useRowsWord } from "../daemon-hooks";
import { failure } from "../session/composer";

/*
 * The schedules as Rust keeps them (crates/cli/src/schedules.rs), read with `schedule list`: each add, edit, pause, run
 * and delete shows at once and reconciles by the answer's `rev`, as sidebar/pin-store.ts does. A new one shows under an
 * id of its own until Rust's answer names it.
 */

type Action = { args: string[]; change: (now: Schedule[]) => Schedule[]; out?: boolean; then?: (reply: Record<string, any>, before: Schedule[]) => void };
export type ScheduledState = { schedules: Schedule[] | null; error: string | null; failed: string | null };

let rev: number | null = null;
let rust: Schedule[] | null = null;
const pending: Action[] = [];
let state: ScheduledState = { schedules: null, error: null, failed: null };
// The sessions the schedules' runs started, for the sidebar's Clock on their rows.
let runs = new Set<string>();
// Rust doesn't say when a run is recorded, and a late or skipped one starts no session: read again just after the soonest.
let due: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => (listeners.add(listener), () => void listeners.delete(listener));

function draw(change: Partial<ScheduledState> = {}): void {
  state = { ...state, ...change, schedules: rust && pending.reduce((now, action) => action.change(now), rust) };
  runs = new Set((state.schedules ?? []).flatMap((each) => each.runs.flatMap((run) => (run.session ? [run.session] : []))));
  for (const listener of listeners) listener();
}

function land(reply: Partial<Schedules>): void {
  if (rev === null || (typeof reply.rev === "number" && reply.rev >= rev)) {
    rev = typeof reply.rev === "number" ? reply.rev : (rev ?? 0);
    if (Array.isArray(reply.schedules)) rust = reply.schedules;
  }
  clearTimeout(due);
  const soonest = Math.min(...(rust ?? []).flatMap((each) => (each.on && each.next !== null ? [each.next] : [])));
  if (soonest < Infinity) due = setTimeout(rereadScheduled, Math.min(Math.max(soonest + 6000 - Date.now(), 6000), 2 ** 31 - 1));
  draw({ error: null });
}

function read(): void {
  ask({ op: "run", args: ["schedule", "list"] }, (reply) => {
    if (reply.ok) land(reply);
    else if (reply.error !== "disconnected" && rust === null) draw({ error: failure(reply) });
  });
}

function pump(): void {
  const action = pending[0];
  if (!action || action.out) return;
  action.out = true;
  const before = rust ?? [];
  ask({ op: "run", args: ["schedule", ...action.args] }, (reply) => {
    if (pending[0] !== action) return;
    if (reply.error === "disconnected") return void (action.out = false);
    pending.shift();
    if (reply.ok) land(reply);
    else (draw({ failed: failure(reply) }), read());
    action.then?.(reply, before);
    pump();
  });
}

function act(action: Action): void {
  pending.push(action);
  draw({ failed: null });
  pump();
}

export const useScheduled = (): ScheduledState => useSyncExternalStore(subscribe, () => state);
export const scheduledNow = () => state.schedules;
export const dismissFailed = () => draw({ failed: null });
export const rereadScheduled = () => pending.length === 0 && read();

/** Reads the schedules once Rust is there, again on focus, as sessions come and go (a run starts one) and as a run's chat moves. */
export function useScheduledFromRust(): void {
  const { daemon } = useDaemonStatus();
  // A run starting, waiting or over changes its chat's row, and with it what Rust says came of it.
  const moved = useRowsWord((rows) =>
    rows ? `${rows.length}\n${rows.flatMap((row) => (row.schedule ? [`${row.id}:${row.mark}:${row.finished}`] : [])).join(" ")}` : "",
  );
  useEffect(() => {
    if (!daemon) return;
    read();
    pump();
    window.addEventListener("focus", rereadScheduled);
    return () => window.removeEventListener("focus", rereadScheduled);
  }, [daemon]);
  useEffect(() => void (daemon && rereadScheduled()), [moved]);
}

/** A schedule's run started this session. */
export const useScheduledRun = (session: string): boolean => useSyncExternalStore(subscribe, () => runs.has(session));

/** The schedules' runs waiting for you. */
export function useWaitingRuns(): Row[] {
  const { schedules } = useScheduled();
  return useRows()?.filter((row) => row.mark === "needs" && !row.archived && schedules?.some((each) => each.id === row.schedule)) ?? [];
}

const swap = (id: string, change: (each: Schedule) => Schedule) => (now: Schedule[]) => now.map((each) => (each.id === id ? change(each) : each));

/** `limit` and `decide` in minutes, 0 for none; left out, an edit keeps what it had. */
export type Given = { name: string; when: When; start: string[]; same?: boolean; limit?: number; decide?: number };

/** Adds one, shown at once; `done` has Rust's, or null with why it couldn't. */
export function addSchedule(given: Given, done?: (made: Schedule | null, error?: string) => void): void {
  const id = `new-${crypto.randomUUID()}`;
  act({
    args: ["add", JSON.stringify(given)],
    change: (now) => [...now, { id, on: true, next: null, runs: [], ...given, same: given.same ?? false, name: given.name || (given.start[given.start.indexOf("--text") + 1] ?? "") }],
    then: (reply, before) => done?.(reply.ok ? ((reply.schedules as Schedule[]).find((each) => !before.some((was) => was.id === each.id)) ?? null) : null, reply.ok ? undefined : failure(reply)),
  });
}

/** Archives one, out of the sidebar and never run, or brings it back. */
export const archiveSchedule = (id: string, archived: boolean) => act({ args: [archived ? "archive" : "unarchive", id], change: swap(id, (each) => ({ ...each, archived })) });

export const editSchedule = (id: string, given: Partial<Given>) => act({ args: ["edit", id, JSON.stringify(given)], change: swap(id, (each) => ({ ...each, ...given, name: given.name || each.name })) });
export const setScheduleOn = (id: string, on: boolean) => act({ args: [on ? "on" : "off", id], change: swap(id, (each) => ({ ...each, on, next: on ? each.next : null, archived: on ? false : each.archived })) });
export const runSchedule = (id: string) => act({ args: ["run", id], change: (now) => now });
export const deleteSchedule = (id: string) => act({ args: ["delete", id], change: (now) => now.filter((each) => each.id !== id) });
