import { useEffect, useState } from "react";

import { TooltipIconButton } from "../components/icon-button";
import { showToast } from "../components/toast";
import { type Row, useRow } from "../daemon";
import { StopCircle, Terminal } from "../icons";
import { WorkerGlyph } from "../icons/worker-glyphs";
import { Clock } from "../landing/icons";
import { errorText, run } from "../onboarding/api";
import { duration, useSecond } from "../thread/words";
import { onHand, type Worker } from "../workers/chip";
import { useFamily } from "../workers/live";
import { CardSection } from "./card";
import { openBackgroundHistory } from "./open";
import { Line, Rows } from "./source/rows";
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
 * running by the session and its workers, with their owner, hover time and Stop. What a finished worker left isn't
 * the user's to clear: Rust ends it. Ephemeral background commands and CLI watches live in the Live work strip above
 * the composer. No section until something has run; once one has, the session's or a worker's,
 * its title keeps the clock that opens their Background history [D200].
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
  const stopButton = (job: BackgroundProcess) => (
    <TooltipIconButton tooltip="Stop" aria-label={`Stop ${nameOf(job)}`} size="icon-xs" className="text-muted-foreground hover:text-foreground" onClick={() => stop(job)}>
      <StopCircle />
    </TooltipIconButton>
  );
  return (
    <CardSection
      title={BACKGROUND_WORDS.title}
      fold="background"
      count={jobs.length}
      foldedSummary={jobs.length === 0 ? "None running" : `${jobs.length} running`}
      end={
        ran && (
          <TooltipIconButton tooltip={BACKGROUND_WORDS.history} size="icon-xs" className="text-muted-foreground hover:text-foreground" onClick={() => openBackgroundHistory(owner)}>
            <Clock />
          </TooltipIconButton>
        )
      }
    >
      {jobs.length === 0 ? (
        <Line icon={<Terminal className="text-faint-foreground" />} className="text-muted-foreground">
          Nothing running
        </Line>
      ) : (
        <Rows items={jobs} fold={3}>
          {(job) => (
            <Line
              key={processKey(job)}
              icon={job.owner ? <WorkerGlyph id={job.owner.id} /> : <Terminal className="text-muted-foreground" />}
              title={`${nameOf(job)}\n${[...portsOf(job), job.owner?.name ?? "This chat"].join(", ")}`}
              end={<span className="max-w-20 truncate text-xs">{job.owner?.name ?? "This chat"}</span>}
              action={
                <span className="flex items-center gap-1.5 text-xs text-muted-foreground tabular-nums">
                  {ranFor(job, now)}
                  {job.pid > 0 && stopButton(job)}
                </span>
              }
            >
              <span className="flex min-w-0">
                <span className="truncate">{nameOf(job)}</span>
                {portsOf(job).length > 0 && <span className="max-w-3/4 shrink-0 truncate whitespace-pre text-muted-foreground tabular-nums"> · {portsOf(job).join(", ")}</span>}
              </span>
            </Line>
          )}
        </Rows>
      )}
    </CardSection>
  );
}
