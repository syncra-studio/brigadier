import { useEffect, useState } from "react";

import { Button } from "../components/button";
import { TooltipIconButton } from "../components/icon-button";
import { StateDot } from "../components/state-dot";
import { showToast } from "../components/toast";
import { type Row, useRow } from "../daemon";
import { Terminal } from "../icons";
import { WorkerGlyph } from "../icons/worker-glyphs";
import { Clock } from "../landing/icons";
import { errorText, run } from "../onboarding/api";
import { duration, useSecond } from "../thread/words";
import { onHand, type Worker } from "../workers/chip";
import { useFamily } from "../workers/live";
import { openTab } from "../shell/tab-store";
import { CardLine } from "./card-faces";
import { openBackgroundHistory } from "./open";
import { Line } from "./source/rows";
import type { Job } from "./types";
import { BACKGROUND_WORDS, isQuietService, jobName as nameOf, jobPorts as portsOf, startedAt, stopArgs } from "../../../shared/rows";

/** A running process or watch: the session it belongs to, and its worker, null for the session itself. */
export type BackgroundProcess = Job & { session: string; owner: Worker | null };

export const processKey = (job: Pick<BackgroundProcess, "session" | "pid" | "start_us" | "task">) =>
  `${job.session}.${job.pid}.${job.start_us}.${job.task ?? ""}`;
/** What a CLI runs in the background with no process of its own, as a row: no pid, so no Stop. */
export const watchesOf = (row: Row | undefined): Job[] =>
  (row?.watches ?? []).map(({ started, ...watch }) => ({ ...watch, ...(started === null ? {} : { started }), pid: 0, start_us: 0, ports: [], apps: [] }));
/**
 * A job that opened several apps is a row each, and one for the ports none of them listens on.
 * shortcut: that one's Stop ends the job, its apps too; upgrade if a job with both shows.
 */
const rowsOf = (job: BackgroundProcess): BackgroundProcess[] =>
  job.apps.length < 2
    ? [job]
    : [...job.apps.map((app) => ({ ...job, ...app, apps: [app] })), { ...job, apps: [], ports: job.ports.filter((port) => !job.apps.some((app) => app.ports.includes(port))) }];
/** How long it has run; a watch whose start isn't known, nothing. */
export const ranFor = (job: Job, now: number) => (job.pid || job.started ? duration(now - startedAt(job)) : "");

/** Stops a background process or `!` command via the daemon. */
const stopBackgroundJob = (job: BackgroundProcess): Promise<void> =>
  run(stopArgs(job.session, job)).then(() => {});

/**
 * Optimistic stopping for background processes: a stopped row goes at once, Rust's row confirms it, and a failed
 * stop brings it back with a toast.
 */
export function useBackgroundStop(all: readonly BackgroundProcess[]) {
  const [stopping, setStopping] = useState<ReadonlySet<string>>(new Set());
  // A stopped row Rust no longer has is forgotten: started again under the same process, it shows again.
  const there = all.map(processKey).join("\n");
  useEffect(() => {
    const keys = new Set(there ? there.split("\n") : []);
    setStopping((was) => ([...was].every((key) => keys.has(key)) ? was : new Set([...was].filter((key) => keys.has(key)))));
  }, [there]);
  const jobs = all.filter((job) => !stopping.has(processKey(job)));
  const stop = (job: BackgroundProcess) => {
    const key = processKey(job);
    setStopping((was) => new Set(was).add(key));
    void stopBackgroundJob(job).catch((cause: unknown) => {
      setStopping((was) => new Set([...was].filter((each) => each !== key)));
      showToast(`Couldn't stop ${nameOf(job) || "background process"}: ${errorText(cause)}`, { tone: "error" });
    });
  };
  return { jobs, stop };
}

/**
 * The card's Servers and apps [D145, D73, D105]: quiet services (servers with ports, open apps, test copies) left
 * running by the session and its workers, with their worker, port, time and Stop. What a finished worker left isn't
 * the user's to clear: Rust ends it. Ephemeral background commands and CLI watches live in the Live work strip above
 * the composer. No section until something has run; once one has, the session's or a worker's,
 * its line keeps the clock that opens their Background history [D200].
 */
export function BackgroundCard({ owner }: { owner: string }) {
  const row = useRow(owner);
  const family = useFamily(owner);
  const all: BackgroundProcess[] = [
    ...(row?.background ?? []).map((job) => ({ ...job, session: owner, owner: null })),
    ...family.filter(({ worker }) => onHand(worker)).flatMap(({ worker, row }) => (row.background ?? []).map((job) => ({ ...job, session: row.id, owner: worker }))),
  ]
    .flatMap(rowsOf)
    .filter(isQuietService);
  const { jobs, stop } = useBackgroundStop(all);
  const now = useSecond(jobs.length > 0);
  const ran = row?.background_ran || family.some((each) => each.row.background_ran);
  if (jobs.length === 0 && !ran) return null;
  return (
    <CardLine
      id="background"
      icon={<Terminal />}
      label={BACKGROUND_WORDS.services}
      sum={jobs.length > 0 ? `${jobs.length} running` : "None running"}
      action={
        ran && (
          <TooltipIconButton tooltip={BACKGROUND_WORDS.history} size="icon-xs" className="text-muted-foreground hover:text-foreground" onClick={() => openBackgroundHistory(owner)}>
            <Clock />
          </TooltipIconButton>
        )
      }
      items={jobs}
      named={(job) => [nameOf(job), ...portsOf(job), job.owner?.name].join(" ")}
      row={(job) => {
        const port = job.ports[0];
        return (
          <Line
            key={processKey(job)}
            icon={job.owner ? <WorkerGlyph id={job.owner.id} /> : <StateDot tone="ready" />}
            title={`${nameOf(job)}\n${[...portsOf(job), job.owner?.name ?? "This chat"].join(", ")}`}
            end={[port, ranFor(job, now)].filter(Boolean).join(" · ")}
            onClick={port === undefined ? undefined : () => openTab(owner, "browser", `http://localhost:${port}`)}
            action={
              job.pid > 0 && (
                <Button variant="soft" size="xs" aria-label={`Stop ${nameOf(job)}`} onClick={() => stop(job)}>
                  Stop
                </Button>
              )
            }
          >
            {nameOf(job)}
            {job.owner && <span className="text-muted-foreground"> · {job.owner.name}</span>}
          </Line>
        );
      }}
      after={jobs.length === 0 && <p className="px-2 py-1 text-label text-muted-foreground">Nothing is running now</p>}
    />
  );
}
