import { useEffect, useState } from "react";

import { cx } from "../components/cx";
import { run as daemonRun } from "../onboarding/api";
import { CheckCircle, HandRaised, PauseCircle } from "../icons";
import { SidebarError, SidebarSpinner } from "../icons/sidebar";
import { Clock } from "../icons/source";
import { type SessionRow, statusWords } from "../sidebar/words";
import { peek } from "../../../shared/markdown";
import { atWords, endWords, firstRun, flagValue, runWords, SCHEDULE_STARTERS } from "../../../shared/scheduled";
import type { Schedule, ScheduleRun } from "../../../shared/schedules";

/* What a schedule and its runs are at, in plain words, from what Rust keeps of them and their chats' rows. */

export const textOf = (start: string[]) => flagValue(start, "--text") ?? "";
export const projectOf = (schedule: Schedule) => flagValue(schedule.start, "--project") ?? "";

/** A name from what it's asked to do: a starter's own, else its first words. */
export function nameOf(task: string): string {
  const starter = SCHEDULE_STARTERS.find((each) => each.prompt === task);
  if (starter) return starter.name;
  const words = (task.trim().split(/[.,:;\n]/)[0] ?? "").split(/\s+/).slice(0, 5).join(" ").replace(/( (the|a|an|of|on|in|at|and|to|that|what|for|with|from))+$/i, "");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export type End = "working" | "needs" | "failed" | "missed" | "stopped" | "done";
const ENDS: Record<End, string> = { working: "Running", needs: "Needs you", failed: "Failed", missed: "Missed", stopped: "Stopped", done: "Finished" };
export type Ran = { run: ScheduleRun; at: number; end: End; said: string; /** Its chat, while it's there. */ row?: SessionRow };

const endOf = (run: ScheduleRun, row: SessionRow | undefined): End => {
  if (run.error) return "failed";
  if (!run.ran) return "missed";
  if (run.how) return run.how === "done" ? "done" : run.how === "stopped" ? "stopped" : "failed";
  // Not over yet, or from before Rust kept how.
  if (row) return row.mark === "needs" ? "needs" : row.mark === "working" ? "working" : "done";
  return run.session ? "done" : "working";
};
const saidOf = (run: ScheduleRun, end: End, row: SessionRow | undefined): string =>
  run.error ?? (run.said ? peek(run.said) : null) ?? (end === "working" ? ((row && statusWords(row)) ?? "Starting") : end === "needs" ? "Waiting for your answer" : end === "missed" ? runWords(run) : run.how && run.how !== "done" ? endWords(run.how) : null) ?? row?.title ?? ENDS[end];

/** A schedule's runs, newest first. */
export const ranOf = (schedule: Schedule, rows: readonly SessionRow[] | null | undefined): Ran[] => {
  const seen = new Set<string>();
  return schedule.runs
    .map((run) => ({ run, at: run.ran ?? run.due }))
    .sort((a, b) => b.at - a.at)
    .map(({ run, at }) => {
      const row = rows?.find((each) => each.id === run.session);
      // The chat's row speaks for its last run alone.
      const newest = run.session !== undefined && !seen.has(run.session);
      if (run.session) seen.add(run.session);
      const end = newest || run.how ? endOf(run, row) : run.error ? "failed" : run.ran ? (run.session ? "done" : "working") : "missed";
      return { run, at, end, said: saidOf(run, end, newest ? row : undefined), row };
    });
};

export type State = { kind: "needs" | "working" | "paused" | "failed" | "missed" | "next"; words: string };
export function stateOf(schedule: Schedule, ran: Ran[], now: number): State {
  const last = ran[0];
  if (ran.some((each) => each.end === "needs")) return { kind: "needs", words: "Needs your answer" };
  if (ran.some((each) => each.end === "working")) return { kind: "working", words: "Running now" };
  if (!schedule.on || schedule.archived) return { kind: "paused", words: "Paused" };
  if (last?.end === "failed") return { kind: "failed", words: "Failed" };
  if (last?.end === "missed" && last.run.note !== "working") return { kind: "missed", words: last.run.note === "asleep" ? "Missed while asleep" : "Missed" };
  const next = schedule.next ?? firstRun(schedule.when, now);
  return { kind: "next", words: next === null ? "No run ahead" : `${ran.length ? "Next" : "First"} run ${atWords(next, now)}` };
}

const Spin = () => (
  <span className="inline-flex motion-safe:animate-row-spin">
    <SidebarSpinner className="size-icon-sm text-foreground" />
  </span>
);

/** Its state's words, a mark only where it isn't simply waiting for its time. */
export function StateLine({ state }: { state: State }) {
  const mark = {
    working: <Spin />,
    needs: <HandRaised className="size-icon-sm text-group-yellow" />,
    failed: <SidebarError className="size-icon-sm rotate-180 text-destructive" />,
    missed: <Clock className="size-icon-sm" />,
    paused: <PauseCircle className="size-icon-sm" />,
    next: null,
  }[state.kind];
  const loud = state.kind === "needs" || state.kind === "failed" || state.kind === "working";
  return (
    <span className={cx("flex min-w-0 items-center gap-1.5 text-xs", loud ? "text-foreground" : "text-quiet-foreground")}>
      {mark && (
        <span aria-hidden className="flex shrink-0">
          {mark}
        </span>
      )}
      <span className="truncate">{state.words}</span>
    </span>
  );
}

/** How a run ended, or that it hasn't. */
export function Mark({ end }: { end: End }) {
  const look = {
    working: <Spin />,
    needs: <HandRaised className="size-icon-sm text-group-yellow" />,
    failed: <SidebarError className="size-icon-sm rotate-180 text-destructive" />,
    missed: <Clock className="size-icon-sm text-muted-foreground" />,
    stopped: <PauseCircle className="size-icon-sm text-muted-foreground" />,
    done: <CheckCircle className="size-icon-sm text-group-green" />,
  }[end];
  return (
    <span role="img" aria-label={ENDS[end]} className="flex shrink-0 items-center justify-center">
      {look}
    </span>
  );
}
export const endName = (end: End) => ENDS[end];

/** What each of a schedule's chats holds on the computer: its size, and its unmerged work's name and files. */
export type Held = { chat: string; bytes: number; unmerged?: { name: string; files: number } };
/** Asked of Rust as the page opens and again as a run comes or ends; null till it says. */
export function useHeld(schedule: Schedule, fresh: boolean): Held[] | null {
  const [held, setHeld] = useState<Held[] | null>(null);
  const moved = `${schedule.id} ${schedule.runs.map((run) => `${run.session}:${run.how}`).join(" ")}`;
  useEffect(() => {
    if (fresh || !schedule.runs.some((run) => run.session)) return setHeld([]);
    let gone = false;
    daemonRun(["schedule", "holds", schedule.id]).then(
      (reply) => gone || setHeld((reply["chats"] as Held[] | undefined) ?? []),
      () => {},
    );
    return () => void (gone = true);
  }, [moved, fresh]);
  return held;
}
