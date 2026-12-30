import { useEffect, useMemo, useState } from "react";

import { useDaemon, useDaemonStatus } from "../daemon";
import { Check, HandRaised, Moon, PauseCircle } from "../icons";
import { SidebarError, SidebarSpinner } from "../icons/sidebar";
import { run as daemonRun } from "../onboarding/api";
import { useProjects } from "../projects/projects";
import { useDeleting } from "../sessions/archive";
import { useShown } from "../sidebar/actions";
import { ProjectBadge } from "../sidebar/row";
import type { SessionRow } from "../sidebar/words";
import { type End, endName, type Held, type News, newsOf, projectOf, type Ran as SharedRan, ranOf, scheduleName } from "../../../shared/scheduled";
import type { Schedule } from "../../../shared/schedules";
import { useScheduled } from "./store";

/* What a schedule and its runs are at, from what Rust keeps of them and their chats' rows. */

export type Ran = SharedRan<SessionRow>;
/** A schedule with its runs, newest first, and its news while it has some. */
export type Brief = { each: Schedule; name: string; project: string; ran: Ran[]; news: News<SessionRow> | null; /** A run works or waits: another can't start. */ busy: boolean };

/** Every schedule with its runs; a run whose chat was deleted, or is being, went with it. Null till Rust says. */
export function useBriefs(): Brief[] | null {
  const { schedules } = useScheduled();
  const rows = useShown(useDaemon().rows as SessionRow[] | undefined);
  const gone = useDeleting();
  return useMemo(() => {
    const byId = new Map(rows?.map((row) => [row.id, row]));
    return (
      schedules?.map((each) => {
        const own = [...new Set(each.runs.map((run) => run.session))].flatMap((id) => (id && byId.get(id)) || []);
        const ran = ranOf(each, own).filter((one) => !one.run.session || (!gone.has(one.run.session) && (!rows || one.row || one.end === "working")));
        return { each, name: scheduleName(each), project: projectOf(each), ran, news: newsOf(ran), busy: ran.some((one) => !one.row?.archived && (one.end === "working" || one.end === "needs")) };
      }) ?? null
    );
  }, [schedules, rows, gone]);
}

/** Its project's badge, or that it has none. */
export function Badge({ project }: { project: string }) {
  const at = useProjects()?.find((each) => each.id === project);
  return <ProjectBadge id={at?.id} name={at?.name ?? null} icon={at?.icon} colour={at?.colour} />;
}

export const Spin = () => (
  <span className="inline-flex motion-safe:animate-row-spin">
    <SidebarSpinner className="size-icon-sm" />
  </span>
);

/** How a run ended, or that it hasn't. */
export function Mark({ end }: { end: End }) {
  const look = {
    working: <Spin />,
    needs: <HandRaised className="size-icon-md text-group-yellow" />,
    failed: <SidebarError className="size-icon-md rotate-180 text-destructive" />,
    missed: <Moon className="size-icon-sm text-faint-foreground" />,
    stopped: <PauseCircle className="size-icon-sm text-muted-foreground" />,
    done: <Check className="size-icon-sm text-muted-foreground" />,
  }[end];
  return (
    <span role="img" aria-label={endName(end)} className="flex size-4 shrink-0 items-center justify-center">
      {look}
    </span>
  );
}

/** What its chats hold on the computer, asked of Rust as it's drawn and again as a run comes or ends; null till it says. */
export function useHeld(schedule: Schedule): Held[] | null {
  const [held, setHeld] = useState<Held[] | null>(null);
  const moved = `${schedule.id} ${schedule.runs.map((run) => `${run.session}:${run.how}`).join(" ")}`;
  useEffect(() => {
    if (!schedule.runs.some((run) => run.session)) return setHeld([]);
    let gone = false;
    daemonRun(["schedule", "holds", schedule.id]).then(
      (reply) => gone || setHeld((reply["chats"] as Held[] | undefined) ?? []),
      () => {},
    );
    return () => void (gone = true);
  }, [moved]);
  return held;
}

/** When a schedule not saved yet would first run, as Rust says; asked again once that passes. */
export function useFirstRun(when: string | null): number | null {
  const [said, setSaid] = useState<{ when: string; next: number } | null>(null);
  const { daemon } = useDaemonStatus();
  useEffect(() => {
    if (!when || !daemon) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let live = true;
    const read = () =>
      void daemonRun(["schedule", "next", when]).then((reply) => {
        if (!live) return;
        setSaid({ when, next: reply.next });
        timer = setTimeout(read, Math.min(Math.max(reply.next - Date.now(), 1000), 2 ** 31 - 1));
      }, () => {});
    read();
    return () => ((live = false), clearTimeout(timer));
  }, [when, daemon]);
  return said && said.when === when ? said.next : null;
}
