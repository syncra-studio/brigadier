import { useEffect, useState } from "react";

import { cx } from "../components/cx";
import { run as daemonRun } from "../onboarding/api";
import { CheckCircle, HandRaised, PauseCircle } from "../icons";
import { SidebarError, SidebarSpinner } from "../icons/sidebar";
import { Clock } from "../icons/source";
import type { SessionRow } from "../sidebar/words";
import { type End, endName, type Held, type Ran as SharedRan, ranOf as runsOf, type State } from "../../../shared/scheduled";
import type { Schedule } from "../../../shared/schedules";

/* What a schedule and its runs are at, in plain words, from what Rust keeps of them and their chats' rows. */

export { endName, type End, type Held, nameOf, projectOf, type State, stateOf, textOf } from "../../../shared/scheduled";
export type Ran = SharedRan<SessionRow>;
/** A schedule's runs, newest first. */
export const ranOf = (schedule: Schedule, rows: readonly SessionRow[] | null | undefined): Ran[] => runsOf(schedule, rows);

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
    <span role="img" aria-label={endName(end)} className="flex shrink-0 items-center justify-center">
      {look}
    </span>
  );
}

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
