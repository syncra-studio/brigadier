import { type FC, type ReactNode, useCallback, useContext, useEffect, useState } from "react";

import { RailItem } from "../components/composer/rail";
import { Button } from "../components/button";
import { cx } from "../components/cx";
import { ErrorLine } from "../components/error-line";
import { TooltipIconButton } from "../components/icon-button";
import { Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip";
import { ChevronRight, Cursor, PauseCircle, PlayCircle, StopCircle, Terminal, X } from "../icons";
import { WorkerGlyph } from "../icons/worker-glyphs";
import { type BackgroundProcess, processKey, ranFor } from "../panel/background";
import { Counts } from "../panel/source/rows";
import { duration, useSecond } from "../thread/words";
import { finished, onHand, reviewer, type Worker, WorkersPanel, waiting } from "./chip";
import { run } from "../onboarding/api";
import { appIcon } from "../browser/imports";
import { stopComputer } from "../settings/notices";
import type { Row } from "../daemon";
import { type Job, jobName } from "../../../shared/rows";
import { reviewingWords } from "../../../shared/workers";

/*
 * The Workers strip above the composer, never under it [D388], as the old app's WorkersStrip, StripRow, StopWorker
 * and RowTime: while workers run or wait, those only; finished ones leave it. A lone worker is its own row; more,
 * folded, are counted; open, one row each, Pause all (Resume all once all are paused) and End all [D3010, D3041, D94].
 * The agent CLI's own subagents follow while they run, each marked Subagent with an outlined glyph and no controls.
 */

/** The user's End, Pause or Resume of workers: Rust's `workers <id> stop|pause|resume`, rejecting with its error. */
type Act = (how: "stop" | "pause" | "resume", ids: readonly string[]) => Promise<unknown>;

/** Runs a daemon request from a button and keeps its error to show next to it, as the old app's useAction. */
function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = useCallback((action: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    action()
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : String(cause)))
      .finally(() => setBusy(false));
  }, []);
  return { busy, error, run };
}

// The old 24px controls kept the toolbar buttons' 10px corner.
const BUTTON = "shrink-0 rounded-icon-button text-row-foreground hover:text-foreground";

/** "4m ago": how long since a finished worker's CLI last said anything. */
function ago(at: number, now: number): string {
  const minutes = Math.floor(Math.max(0, now - at) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h ago` : `${Math.floor(hours / 24)}d ago`;
}

/** How long a worker has been at it, ticking; once finished, how long ago it last spoke with `ago`, else nothing. */
export function RowTime({ worker, ago: since = false, className }: { worker: Worker; ago?: boolean; className?: string }) {
  const done = finished(worker);
  const shown = !done || (since && worker.lastAt !== undefined);
  const now = useSecond(shown);
  if (!shown) return null;
  return (
    <span className={cx("shrink-0 text-faint-foreground tabular-nums", className)}>
      {done ? ago(worker.lastAt ?? now, now) : duration(now - worker.startedAt)}
    </span>
  );
}

/** The user's End for one worker while it works, waits or is paused: no confirm, its work stays on its branch. */
function StopWorker({ worker, act }: { worker: Worker; act: Act }) {
  const stop = useAction();
  if (!onHand(worker)) return null;
  const review = reviewer(worker);
  return (
    <>
      <TooltipIconButton
        tooltip={review ? "End review" : "End worker · its work stays on its branch"}
        aria-label={`End ${worker.name}`}
        data-slot="worker-stop"
        disabled={stop.busy}
        onClick={(event) => {
          event.stopPropagation();
          stop.run(() => act("stop", [worker.id]));
        }}
        className={BUTTON}
      >
        <X />
      </TooltipIconButton>
      <ErrorLine error={stop.error} className="shrink-0" />
    </>
  );
}

/** The user's pause/resume toggle for one worker [D3041]: one "Paused …" or "Resumed …" line in the thread. */
function PauseWorker({ worker, act }: { worker: Worker; act: Act }) {
  const toggle = useAction();
  // At a limit nothing of it runs to pause; End still shows. Reviews aren't paused.
  if (!onHand(worker) || worker.kind === "limit" || reviewer(worker)) return null;
  const paused = worker.kind === "paused";
  return (
    <>
      <TooltipIconButton
        tooltip={paused ? "Resume worker" : "Pause worker"}
        aria-label={`${paused ? "Resume" : "Pause"} ${worker.name}`}
        data-slot="worker-pause"
        data-state={paused ? "paused" : "running"}
        disabled={toggle.busy}
        onClick={(event) => {
          event.stopPropagation();
          toggle.run(() => act(paused ? "resume" : "pause", [worker.id]));
        }}
        className={BUTTON}
      >
        {paused ? <PlayCircle /> : <PauseCircle />}
      </TooltipIconButton>
      <ErrorLine error={toggle.error} className="shrink-0" />
    </>
  );
}

/** A worker's pause/resume toggle and its End, side by side; while its `review` runs, only the review's End. */
function WorkerControls({ worker, review, act }: { worker: Worker; review?: Worker; act: Act }) {
  return (
    <span data-slot="worker-controls" className="flex shrink-0 items-center">
      {review ? (
        <StopWorker worker={review} act={act} />
      ) : (
        <>
          <PauseWorker worker={worker} act={act} />
          <StopWorker worker={worker} act={act} />
        </>
      )}
    </span>
  );
}

/** A lone row's quiet hover: its words turn white under the pointer or the keyboard's focus. */
const BRIGHTENS = "group-hover/strip-row:text-foreground group-focus-visible/strip-row:text-foreground";

/**
 * One worker: `[g] Name · what it does · 1m 2s · +12 −3`: while it works its call at work, shimmering, else its
 * state. Opens its thread. A `lone` row has no hover fill: its words brighten instead, as a thread row's do. A
 * mockup's (`onOpen`) has its own icon and Open for its tab, no time or counts [mockup-rebuild D46]. A `subagent`'s
 * reads "Subagent · ‹title› · ‹its step›" with its outlined glyph, and can't be paused or ended from here. While its
 * `review` runs it reads "Reviewing · ‹model›" and its X ends the review.
 */
const StripRow: FC<{ worker: Worker; review?: Worker; lone?: boolean; act: Act; icon?: ReactNode; onOpen?: () => void; busy?: boolean; subagent?: boolean }> = ({ worker, review: under, lone = false, act, icon, onOpen, busy, subagent = false }) => {
  const { open } = useContext(WorkersPanel);
  const review = reviewer(worker);
  // A mockup's at work as its record says, as its tab's spinner [mockup-rebuild D7].
  const working = busy ?? (worker.kind === "working" || Boolean(under));
  return (
    <li>
      <div className="flex min-w-0 items-start">
        <button
          type="button"
          data-slot="workers-strip-row"
          data-worker-state={worker.kind}
          onClick={() => (onOpen ? onOpen() : open(worker.id))}
          className={cx("group/strip-row flex min-w-0 flex-1 cursor-pointer flex-col items-stretch rounded-control px-2 text-start text-sm focus-visible:focus-ring", !lone && "hover:bg-fill-subtle")}
        >
          <span className="flex min-h-8 min-w-0 items-center gap-1.5">
            {icon ?? <WorkerGlyph id={worker.id} outline={subagent} className="size-4 shrink-0" />}
            {(subagent || review) && (
              <>
                <span className={cx("shrink-0 text-tool-box-text", lone && BRIGHTENS)}>{subagent ? "Subagent" : "Review"}</span>
                <span aria-hidden className="text-row-object">·</span>
              </>
            )}
            <span className={cx(onOpen ? "max-w-1/2" : "max-w-1/3", "shrink-0 truncate text-tool-box-text", lone && BRIGHTENS)}>{worker.name}</span>
            {worker.repos?.length ? (
              <>
                <span aria-hidden className="text-row-object">·</span>
                <span className="max-w-1/4 shrink-0 truncate text-row-foreground">{worker.repos.join(", ")}</span>
              </>
            ) : null}
            <span aria-hidden className="text-row-object">·</span>
            <span className={cx("min-w-0 flex-1 truncate", working ? "shimmer" : cx("text-row-foreground", lone && BRIGHTENS))}>
              {under ? reviewingWords(under) : working ? (worker.now ?? worker.word) : worker.word}
            </span>
            {!onOpen && <RowTime worker={worker} />}
            {!onOpen && (worker.added ?? 0) + (worker.removed ?? 0) > 0 && <Counts added={worker.added ?? 0} removed={worker.removed ?? 0} />}
          </span>
        </button>
        {/* Level with the first line, however many lines the row has. */}
        <span className="flex h-8 shrink-0 items-center">
          {onOpen && (
            <Button size="xs" variant="ghost" data-slot="mockup-strip-open" onClick={onOpen} className="text-row-foreground hover:text-foreground">
              Open
            </Button>
          )}
          {!subagent && <WorkerControls worker={worker} review={under} act={act} />}
        </span>
      </div>
    </li>
  );
};

/** A session's place at the computer: its row's `computerUse`, Rust's. */
type ComputerUse = NonNullable<Row["computerUse"]>;

/** Its step in words, or "Waiting for the computer · 1 ahead", "Paused", or "idle" between its calls. */
export const computerStep = (use: ComputerUse) =>
  use.state === "paused" || use.state === "idle" ? use.state : use.state === "queued" ? ["Waiting for the computer", use.ahead ? `${use.ahead} ahead` : ""].filter(Boolean).join(" · ") : use.step;

/**
 * While the session uses the computer, its one row [4.23]: `[cursor] App · window · Clicking Send · 1m 2s`, Pause
 * (Resume once paused), which holds its next calls, and Stop, the menu bar's, which ends its turn. `chat` names it.
 */
export function ComputerRow({ id, chat, use }: { id: string; chat: string; use: ComputerUse }) {
  const toggle = useAction();
  const stop = useAction();
  const now = useSecond(true);
  const paused = use.state === "paused";
  const step = computerStep(use);
  // The app's own icon, main's cached lookup; the cursor till it comes, or where it has none.
  const [icon, setIcon] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setIcon(null);
    if (use.path) void appIcon(use.path).then((url) => live && setIcon(url), () => {});
    return () => void (live = false);
  }, [use.path]);
  return (
    <ul data-slot="computer-strip" className="flex flex-col px-1 py-1">
      <li className="flex min-h-8 min-w-0 items-center gap-1.5 px-2 text-sm" data-slot="computer-strip-row" data-state={use.state}>
        {icon ? <img src={icon} alt="" className="size-4 shrink-0" /> : <Cursor className="size-4 shrink-0 text-row-foreground" />}
        <span className="max-w-1/3 shrink-0 truncate text-tool-box-text">{use.app || "Computer use"}</span>
        {use.window && (
          <>
            <span aria-hidden className="text-row-object">·</span>
            <span className="max-w-1/3 shrink-0 truncate text-row-foreground">{use.window}</span>
          </>
        )}
        <span aria-hidden className="text-row-object">·</span>
        <span className={cx("min-w-0 flex-1 truncate", use.state === "running" ? "shimmer" : "text-row-foreground")}>{step.charAt(0).toUpperCase() + step.slice(1)}</span>
        {use.since > 0 && <span className="shrink-0 text-faint-foreground tabular-nums">{duration(now - use.since)}</span>}
        <span className="flex h-8 shrink-0 items-center">
          <TooltipIconButton
            tooltip={paused ? "Resume computer use" : "Pause computer use · its next step waits"}
            aria-label={`${paused ? "Resume" : "Pause"} computer use in “${chat}”`}
            data-slot="computer-pause"
            data-state={paused ? "paused" : "running"}
            disabled={toggle.busy}
            onClick={() => toggle.run(() => run(["computer", paused ? "resume" : "pause", id]))}
            className={BUTTON}
          >
            {paused ? <PlayCircle /> : <PauseCircle />}
          </TooltipIconButton>
          <TooltipIconButton
            tooltip={`Stop “${chat}”`}
            aria-label={`Stop “${chat}”`}
            data-slot="computer-stop"
            disabled={stop.busy}
            onClick={() => stop.run(() => stopComputer(id))}
            className={BUTTON}
          >
            <X />
          </TooltipIconButton>
        </span>
      </li>
      <ErrorLine error={toggle.error} className="px-2" />
    </ul>
  );
}

/** One active background command, plain process, or CLI watch/monitor in the Live work strip. */
function BackgroundStripRow({ job, lone = false, onStop, onOpen }: { job: BackgroundProcess; lone?: boolean; onStop?: (job: BackgroundProcess) => void; onOpen?: (job: BackgroundProcess) => void }) {
  const { open } = useContext(WorkersPanel);
  const watch = job.pid === 0;
  const label = jobName(job) || (watch ? "Watching in background" : "Running in background");
  const now = useSecond(Boolean(job.pid || job.started));
  const time = ranFor(job, now);
  return (
    <li>
      <div className="flex min-w-0 items-start">
        <button
          type="button"
          data-slot="background-strip-row"
          title={job.owner ? `${label} · ${job.owner.name}` : label}
          onClick={() => (job.owner ? open(job.owner.id) : onOpen?.(job))}
          className={cx("group/strip-row flex min-w-0 flex-1 cursor-pointer flex-col items-stretch rounded-control px-2 text-start text-sm focus-visible:focus-ring", !lone && "hover:bg-fill-subtle")}
        >
          {/* A command reads apart from a worker: the Terminal icon, its command in mono, muted, never shimmering. */}
          <span className="flex min-h-8 min-w-0 items-center gap-1.5">
            <Terminal className="size-4 shrink-0 text-row-foreground" />
            <span className={cx("min-w-0 flex-1 truncate text-muted-foreground", !watch && "font-mono", lone && BRIGHTENS)}>{label}</span>
            {time && <span className="shrink-0 text-faint-foreground tabular-nums">{time}</span>}
            {job.owner && <span className="max-w-20 shrink-0 truncate text-faint-foreground">{job.owner.name}</span>}
          </span>
        </button>
        {job.pid > 0 && onStop && (
          <span className="flex h-8 shrink-0 items-center">
            <TooltipIconButton
              tooltip="Stop"
              aria-label={`Stop ${label}`}
              data-slot="background-stop"
              onClick={(event) => {
                event.stopPropagation();
                onStop(job);
              }}
              className={BUTTON}
            >
              <StopCircle />
            </TooltipIconButton>
          </span>
        )}
      </div>
    </li>
  );
}

/** "2 workers working · 1 waiting · 1 review · 2 subagents working · 1 watch · 1 background command": zeros are left out. */
function stripWords(workers: readonly Worker[], subagents: readonly Pick<Worker, "word">[] = [], background: readonly Pick<Job, "pid">[] = []): string {
  const regular = workers.filter((worker) => !reviewer(worker));
  const reviews = workers.filter(reviewer);
  const stuck = subagents.filter((subagent) => subagent.word === "Waiting").length;
  const helpers = ([[subagents.length - stuck, "working"], [stuck, "waiting"]] as const).filter(([count]) => count > 0);
  const held = regular.filter(waiting).length;
  const paused = regular.filter((worker) => worker.kind === "paused").length;
  const reviewHeld = reviews.filter(waiting).length;
  const reviewCounts = ([[reviews.length - reviewHeld, ""], [reviewHeld, "waiting"]] as const).filter(([count]) => count > 0);
  const watches = background.filter((job) => job.pid === 0).length;
  const commands = background.length - watches;
  const counts = [
    [regular.length - held - paused, "working"],
    [held, "waiting"],
    [paused, "paused"],
  ] as const;
  return [
    ...counts
      .filter(([count]) => count > 0)
      .map(([count, word], index) => (index === 0 ? `${count} ${count === 1 ? "worker" : "workers"} ${word}` : `${count} ${word}`)),
    ...reviewCounts.map(([count, word], index) => (index === 0 ? `${count} ${count === 1 ? "review" : "reviews"}${word ? ` ${word}` : ""}` : `${count} ${word}`)),
    ...helpers.map(([count, word], index) => (index === 0 ? `${count} ${count === 1 ? "subagent" : "subagents"} ${word}` : `${count} ${word}`)),
    ...(watches > 0 ? [`${watches} ${watches === 1 ? "watch" : "watches"}`] : []),
    ...(commands > 0 ? [`${commands} ${commands === 1 ? "background command" : "background commands"}`] : []),
  ].join(" · ");
}

type StripProps = {
  workers: readonly Worker[];
  act: Act;
  initiallyOpen?: boolean;
  /** The session's subagents still running, oldest first, after the workers; `openSubagent` opens one's view. */
  subagents?: readonly Worker[];
  openSubagent?: (id: string) => void;
  /** Active background commands, plain processes, and CLI watches/monitors for this session and its active workers. */
  background?: readonly BackgroundProcess[];
  onStopBackground?: (job: BackgroundProcess) => void;
  onOpenBackground?: (job: BackgroundProcess) => void;
  /** The session's own place at the computer, its row first [4.23]. */
  computer?: ReactNode;
};

/**
 * The strip, from the session's live work: workers and reviews still on hand, running subagents, and active background
 * commands or watches; nothing when none are. A card of the composer rail, as the old ComposerStatusSlot's.
 */
export const WorkersStrip: FC<StripProps> = (props) => {
  const others = props.workers.some(onHand) || Boolean(props.subagents?.length) || Boolean(props.background?.length);
  if (!others && !props.computer) return null;
  return (
    <RailItem label="Live work">
      <div data-slot="composer-status-slot">
        {props.computer}
        {others && <Strip {...props} />}
      </div>
    </RailItem>
  );
};

const NONE: readonly Worker[] = [];
const NO_BG: readonly BackgroundProcess[] = [];

const Strip: FC<StripProps> = ({ workers, act, initiallyOpen = false, subagents = NONE, openSubagent = () => {}, background = NO_BG, onStopBackground, onOpenBackground }) => {
  const [open, setOpen] = useState(initiallyOpen);
  const pause = useAction();
  const end = useAction();
  const live = workers.filter(onHand).toSorted((a, b) => a.startedAt - b.startedAt);
  const regular = live.filter((worker) => !reviewer(worker));
  // A review of a worker here is in that worker's row; one of anything else keeps its own.
  const reviewOf = new Map(live.filter((worker) => regular.some((each) => each.id === worker.reviews)).map((worker) => [worker.reviews!, worker]));
  const reviews = live.filter((worker) => reviewer(worker) && !reviewOf.has(worker.reviews!));
  const ordered = [...regular, ...reviews];
  // Pause all pauses workers at work or waiting, not under review; once none is left, Resume all resumes the paused.
  const pausable = regular.filter((worker) => worker.kind !== "paused" && worker.kind !== "limit" && !reviewOf.has(worker.id)).map((worker) => worker.id);
  const paused = regular.filter((worker) => worker.kind === "paused").map((worker) => worker.id);
  const resuming = pausable.length === 0;
  const toggled = resuming ? paused : pausable;
  const rows = (lone = false) => (
    <>
      {ordered.map((worker) => (
        <StripRow key={worker.id} worker={worker} review={reviewOf.get(worker.id)} lone={lone} act={act} />
      ))}
      {/* A subagent opens its own read-only view, as the Subagents card's. */}
      <WorkersPanel.Provider value={{ open: (id) => id && openSubagent(id) }}>
        {subagents.map((worker) => (
          <StripRow key={worker.id} worker={worker} lone={lone} act={act} subagent />
        ))}
      </WorkersPanel.Provider>
      {background.length > 0 && ordered.length + subagents.length > 0 && <li role="separator" className="mx-2 my-1 border-t border-border" />}
      {background.map((job) => (
        <BackgroundStripRow key={processKey(job)} job={job} lone={lone} onStop={onStopBackground} onOpen={onOpenBackground} />
      ))}
    </>
  );
  // One shows as itself; two or more fold into a count.
  if (ordered.length + subagents.length + background.length === 1) {
    return (
      <ul data-slot="workers-strip" className="flex flex-col px-1 py-1">
        {rows(true)}
      </ul>
    );
  }
  const glyphs = [...ordered, ...subagents].slice(0, 4);
  return (
    <div data-slot="workers-strip" data-state={open ? "open" : "closed"} className="group flex flex-col px-1 py-1">
      <div className="flex min-h-8 items-center gap-1">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="group/toggle flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-control px-2 py-1 text-start text-sm text-row-foreground hover:text-foreground focus-visible:focus-ring"
        >
          <span className="flex shrink-0 items-center gap-1">
            {glyphs.map((worker, at) => (
              <WorkerGlyph key={worker.id} id={worker.id} outline={at >= ordered.length} className="size-4" />
            ))}
            {background.length > 0 && glyphs.length < 4 && <Terminal className="size-4 text-row-foreground" />}
          </span>
          {/* Its chevron right after the words, in a 24px box: right while closed, down open. */}
          <span className="flex min-w-0 items-center">
            <span className="min-w-0 truncate">{stripWords(ordered, subagents, background)}</span>
            <span aria-hidden className="flex size-icon-button-sm shrink-0 items-center justify-center">
              <ChevronRight
                data-slot="workers-strip-chevron"
                className="size-icon-sm text-row-chevron chevron-motion group-hover/toggle:text-foreground group-focus-visible/toggle:text-foreground group-aria-expanded/toggle:rotate-90"
              />
            </span>
          </span>
        </button>
        {toggled.length > 0 && (
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  size="xs"
                  variant="ghost"
                  data-slot="workers-pause-all"
                  data-state={resuming ? "paused" : "running"}
                  disabled={pause.busy}
                  onClick={() => pause.run(() => Promise.all(toggled.map((id) => act(resuming ? "resume" : "pause", [id]))))}
                  className="text-row-foreground hover:text-foreground"
                />
              }
            >
              {resuming ? <PlayCircle /> : <PauseCircle />}
              {resuming ? "Resume all" : "Pause all"}
            </TooltipTrigger>
            <TooltipContent side="top">{resuming ? "Resume every paused worker" : "Pause every worker running or waiting to run"}</TooltipContent>
          </Tooltip>
        )}
        {regular.length > 0 && (
          <TooltipIconButton
            tooltip="End all workers · their work stays on their branches"
            aria-label="End all workers"
            data-slot="workers-end-all"
            disabled={end.busy}
            onClick={() => end.run(() => act("stop", regular.map((worker) => worker.id)))}
            className={BUTTON}
          >
            <X />
          </TooltipIconButton>
        )}
      </div>
      <ErrorLine error={pause.error ?? end.error} className="px-2" />
      {open && (
        <ul className="flex max-h-queue-max flex-col overflow-y-auto">{rows()}</ul>
      )}
    </div>
  );
};
