import { useEffect, useSyncExternalStore } from "react";

import { runsMoved, scheduledStore, type ScheduledState } from "../../../shared/schedules";
import { closed } from "../../../shared/session/actions";
import { ask, type Row, useDaemonStatus, useRows } from "../daemon";
import { useRowsWord } from "../daemon-hooks";
import { failure } from "../session/composer";

export type { Given, ScheduledState } from "../../../shared/schedules";

/* This computer's schedules (shared/schedules.ts), read once Rust is there and again as its chats move. */

const kept = scheduledStore((args, done) => ask({ op: "run", args }, done), failure);

export const useScheduled = (): ScheduledState => useSyncExternalStore(kept.subscribe, kept.get);
export const scheduledNow = () => kept.get().schedules;
export const dismissFailed = kept.dismiss;
export const rereadScheduled = kept.reread;

/** Reads the schedules once Rust is there, again on focus, as sessions come and go (a run starts one) and as a run's chat moves. */
export function useScheduledFromRust(): void {
  const { daemon } = useDaemonStatus();
  const moved = useRowsWord(runsMoved);
  useEffect(() => {
    if (!daemon) return;
    kept.read();
    kept.pump();
    window.addEventListener("focus", rereadScheduled);
    return () => window.removeEventListener("focus", rereadScheduled);
  }, [daemon]);
  useEffect(() => void (daemon && rereadScheduled()), [moved]);
}

/** A schedule's run started this session. */
export const useScheduledRun = (session: string): boolean => useSyncExternalStore(kept.subscribe, () => kept.hasRun(session));

/** The schedules' runs waiting for you, and the chats setting one up that do. */
export function useWaitingRuns(): Row[] {
  const { schedules } = useScheduled();
  return useRows()?.filter((row) => row.mark === "needs" && !closed(row) && (row.scheduling || schedules?.some((each) => each.id === row.schedule))) ?? [];
}

export const { archive: archiveSchedule, add: addSchedule, edit: editSchedule, setOn: setScheduleOn, run: runSchedule, remove: deleteSchedule } = kept;
