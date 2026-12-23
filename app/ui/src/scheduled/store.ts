import { useEffect, useSyncExternalStore } from "react";

import { firstRun } from "../../../shared/scheduled";
import type { Schedule, Schedules, When } from "../../../shared/schedules";
import { closed } from "../../../shared/session/actions";
import { ask, type Row, useDaemonStatus, useRows } from "../daemon";
import { useRowsWord } from "../daemon-hooks";
import { failure } from "../session/composer";

/*
 * The schedules as Rust keeps them (crates/cli/src/schedules.rs), read with `schedule list`: each edit, pause, run and
 * delete shows at once and reconciles by the answer's `rev`, as sidebar/pin-store.ts does. A chat's agent adds one too
 * (`brigadier schedule add`), read with the list.
 */

type Action = { args: string[]; change: (now: Schedule[]) => Schedule[]; out?: boolean; edit?: { id: string; given: Partial<Given> } };
export type ScheduledState = { schedules: Schedule[] | null; error: string | null; failed: string | null; /** A change is on its way to Rust. */ saving: boolean };

let rev: number | null = null;
let rust: Schedule[] | null = null;
const pending: Action[] = [];
let state: ScheduledState = { schedules: null, error: null, failed: null, saving: false };
// The sessions the schedules' runs started, for the sidebar's Clock on their rows.
let runs = new Set<string>();
// Rust doesn't say when a run is recorded, and a late or skipped one starts no session: read again just after the soonest.
let due: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => (listeners.add(listener), () => void listeners.delete(listener));

function draw(change: Partial<ScheduledState> = {}): void {
  state = { ...state, ...change, saving: pending.length > 0, schedules: rust && pending.reduce((now, action) => action.change(now), rust) };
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
  ask({ op: "run", args: ["schedule", ...action.args] }, (reply) => {
    if (pending[0] !== action) return;
    if (reply.error === "disconnected") return void (action.out = false);
    pending.shift();
    if (reply.ok) land(reply);
    else (draw({ failed: failure(reply) }), read());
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
  // A chat's agent adds one (`brigadier schedule add`) in its turn: read again as any turn ends.
  const moved = useRowsWord((rows) =>
    rows ? `${rows.length}\n${rows.reduce((last, row) => Math.max(last, row.finished), 0)}\n${rows.flatMap((row) => (row.schedule ? [`${row.id}:${row.mark}:${row.finished}`] : [])).join(" ")}` : "",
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

/** The schedules' runs waiting for you, and the chats setting one up that do. */
export function useWaitingRuns(): Row[] {
  const { schedules } = useScheduled();
  return useRows()?.filter((row) => row.mark === "needs" && !closed(row) && (row.scheduling || schedules?.some((each) => each.id === row.schedule))) ?? [];
}

const swap = (id: string, change: (each: Schedule) => Schedule) => (now: Schedule[]) => now.map((each) => (each.id === id ? change(each) : each));

/** `limit` and `decide` in minutes, 0 for none; left out, an edit keeps what it had. */
export type Given = { name: string; when: When; start: string[]; same?: boolean; limit?: number; decide?: number };

/** Archives one, out of the sidebar and never run, or brings it back. */
export const archiveSchedule = (id: string, archived: boolean) => act({ args: [archived ? "archive" : "unarchive", id], change: swap(id, (each) => ({ ...each, archived })) });

/** Adds one under its own id, `after` the one it copies, else first. */
export const addSchedule = ({ id, name, on, when, start, same, limit = 0, decide = 0 }: Schedule, after?: string) =>
  act({
    args: ["add", JSON.stringify({ id, name, on, when, start, same, limit, decide }), ...(after ? ["--after", after] : [])],
    change: (now) => (now.some((each) => each.id === id) ? now : now.toSpliced(after ? now.findIndex((each) => each.id === after) + 1 : 0, 0, { id, name, on, when, start, same, limit, decide, next: on ? firstRun(when) : null, runs: [] })),
  });

let typing: ReturnType<typeof setTimeout> | undefined;
/** `typed`: more letters are likely on their way, so it waits a moment for them. One not sent yet takes the next change in. */
export function editSchedule(id: string, change: Partial<Given>, typed = false): void {
  const last = pending.at(-1);
  const joins = last?.edit?.id === id && !last.out;
  const given = joins ? { ...last!.edit!.given, ...change } : change;
  if (joins) pending.pop();
  pending.push({
    args: ["edit", id, JSON.stringify(given)],
    edit: { id, given },
    change: swap(id, (each) => ({ ...each, ...given, name: given.name || each.name, next: given.when && each.on ? firstRun(given.when) : each.next })),
  });
  draw({ failed: null });
  clearTimeout(typing);
  if (typed) typing = setTimeout(pump, 400);
  else pump();
}
export const setScheduleOn = (id: string, on: boolean) => act({ args: [on ? "on" : "off", id], change: swap(id, (each) => ({ ...each, on, next: on ? (each.next ?? firstRun(each.when)) : null, archived: on ? false : each.archived })) });
/** Shown as started till Rust says which chat it's in. */
export function runSchedule(id: string): void {
  const at = Date.now();
  act({ args: ["run", id], change: swap(id, (each) => ({ ...each, runs: [{ due: at, ran: at }, ...each.runs] })) });
}
/** With the chats its runs started; one with unmerged work stays unless it's in `unmerged`. */
export const deleteSchedule = (id: string, unmerged: string[]) => act({ args: ["delete", id, "--chats", ...unmerged.flatMap((chat) => ["--unmerged", chat])], change: (now) => now.filter((each) => each.id !== id) });
