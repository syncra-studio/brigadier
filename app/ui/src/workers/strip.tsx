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
import { BOARD_ROW } from "../mockup/board-card";
import { appIcon } from "../browser/imports";
import { stopComputer } from "../settings/notices";
import type { Row } from "../daemon";
import { type Job, jobName } from "../../../shared/rows";
import { ago, pauseResumeTargets, reviewingWords, stripWords } from "../../../shared/workers";

/*
 * The Workers strip above the composer, never under it [D388], as the old app's WorkersStrip, StripRow, StopWorker
 * and RowTime: while workers run or wait, those only; finished ones leave it. A lone worker is its own row; more,
 * folded, are counted; open, one row each, Pause all (Resume all once all are paused) and End all [D3010, D3041, D94].
 * The agent CLI's own subagents follow while they run, each marked Subagent with an outlined glyph and no controls.
 */

/** The user's End, Pause or Resume of workers: Rust's `workers <id> stop|pause|resume`, rejecting with its error. */
type Act = (how: "stop" | "pause" | "resume" | "land" | "retry" | "reset", ids: readonly string[]) => Promise<unknown>;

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

/** How long a worker has been at it, ticking; once finished, how long ago it last spoke with `ago`, else nothing. */
export function RowTime({ worker, ago: since = false, className }: { worker: Worker; ago?: boolean; className?: string }) {
  const done = finished(worker);
  const idleBoard = worker.id === BOARD_ROW && worker.kind !== "working";
  const shown = !idleBoard && (!done || (since && worker.lastAt !== undefined));
  const now = useSecond(shown);
  if (!shown) return null;
  return (
    <span className={cx("shrink-0 text-faint-foreground tabular-nums", className)}>
      {done ? ago(worker.lastAt ?? now, now) : duration(now - worker.startedAt)}
    </span>
  );
}

/** The user's End for one worker while it works, waits or is paused: no confirm, its work stays on its branch. */
function StopWorker({ worker, act, busy = false }: { worker: Worker; act: Act; busy?: boolean }) {
  const stop = useAction();
  // The board's Stop ends its agents: only while they work or wait at a limit, not while the board waits on the user.
  if (!onHand(worker) || (worker.id === BOARD_ROW && worker.kind !== "working" && worker.kind !== "limit")) return null;
  const review = reviewer(worker);
  return (
    <>
      <TooltipIconButton
        tooltip={review ? "End review" : "End worker · its work stays on its branch"}
        aria-label={`End ${worker.name}`}
        data-slot="worker-stop"
        disabled={busy || stop.busy}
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
function PauseWorker({ worker, act, busy = false }: { worker: Worker; act: Act; busy?: boolean }) {
  const toggle = useAction();
  // At a limit nothing of it runs to pause; End still shows. Reviews and the Mockups board aren't paused.
  if (!onHand(worker) || worker.kind === "limit" || reviewer(worker) || worker.id === BOARD_ROW) return null;
  const paused = worker.kind === "paused";
  return (
    <>
      <TooltipIconButton
        tooltip={paused ? "Resume worker" : "Pause worker"}
        aria-label={`${paused ? "Resume" : "Pause"} ${worker.name}`}
        data-slot="worker-pause"
        data-state={paused ? "paused" : "running"}
        disabled={busy || toggle.busy}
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
function WorkerControls({ worker, review, act, busy = false }: { worker: Worker; review?: Worker; act: Act; busy?: boolean }) {
  return (
    <span data-slot="worker-controls" className="flex shrink-0 items-center">
      {review ? (
        <StopWorker worker={review} act={act} busy={busy} />
      ) : (
        <>
          <PauseWorker worker={worker} act={act} busy={busy} />
          <StopWorker worker={worker} act={act} busy={busy} />
        </>
      )}
    </span>
  );
}

/** A lone row's quiet hover: its words turn white under the pointer or the keyboard's focus. */
const BRIGHTENS = "group-hover/strip-row:text-foreground group-focus-visible/strip-row:text-foreground";

/**
 * One worker: `[g] Name · what it does · 1m 2s · +12 −3`: while it works its call at work, shimmering, else its
 * state. Opens its thread. A `lone` row has no hover fill: its words brighten instead, as a thread row's do. A `subagent`'s
 * reads "Subagent · ‹title› · ‹its step›" with its outlined glyph, and can't be paused or ended from here. While its
 * `review` runs it reads "Reviewing · ‹model›" and its X ends the review.
 */
const StripRow: FC<{ worker: Worker; review?: Worker; lone?: boolean; act: Act; busy?: boolean; subagent?: boolean; lines?: ReactNode }> = ({ worker, review: under, lone = false, act, busy = false, subagent = false, lines }) => {
  const { open } = useContext(WorkersPanel);
  // The Mockups board's row opens in place, to its directions or its build and review.
  const [opened, setOpened] = useState(false);
  const review = reviewer(worker);
  const working = worker.kind === "working" || Boolean(under);
  return (
    <li data-idle-board={worker.id === BOARD_ROW && worker.kind === "needsYou" ? "" : undefined}>
      <div className="flex min-w-0 items-start">
        <button
          type="button"
          data-slot="workers-strip-row"
          data-worker-state={worker.kind}
          aria-expanded={lines ? opened : undefined}
          onClick={() => (lines ? setOpened(!opened) : open(worker.id))}
          className={cx("group/strip-row flex min-w-0 flex-1 cursor-pointer flex-col items-stretch rounded-control px-2 text-start text-sm focus-visible:focus-ring", !lone && "hover:bg-fill-subtle")}
        >
          <span className="flex min-h-8 min-w-0 items-center gap-1.5">
            <WorkerGlyph id={worker.id} outline={subagent} className="size-4 shrink-0" />
            {(subagent || review) && (
              <>
                <span className={cx("shrink-0 text-tool-box-text", lone && BRIGHTENS)}>{subagent ? "Subagent" : "Review"}</span>
                <span aria-hidden className="text-row-object">·</span>
              </>
            )}
            <span className={cx("max-w-1/3 shrink-0 truncate text-tool-box-text", lone && BRIGHTENS)}>{worker.name}</span>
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
            {lines && <ChevronRight className="size-icon-sm shrink-0 text-row-chevron chevron-motion group-hover/strip-row:text-foreground group-aria-expanded/strip-row:rotate-90" />}
            <RowTime worker={worker} />
            {(worker.added ?? 0) + (worker.removed ?? 0) > 0 && <Counts added={worker.added ?? 0} removed={worker.removed ?? 0} />}
          </span>
        </button>
        {/* Level with the first line, however many lines the row has. */}
        <span className="flex h-8 shrink-0 items-center">
          {!subagent && <WorkerControls worker={worker} review={under} act={act} busy={busy} />}
        </span>
      </div>
      {opened && lines}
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
      <ErrorLine error={toggle.error ?? stop.error} className="px-2" />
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
  /** The Mockups board's row opened, under it. */
  boardLines?: ReactNode;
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

const Strip: FC<StripProps> = ({ workers, act, initiallyOpen = false, subagents = NONE, openSubagent = () => {}, background = NO_BG, onStopBackground, onOpenBackground, boardLines }) => {
  const [open, setOpen] = useState(initiallyOpen);
  const pause = useAction();
  const end = useAction();
  // A review of a worker here is in that worker's row; Pause all pauses workers at work or waiting, not under review.
  const { regular, reviewOf, ordered, resuming, toggled } = pauseResumeTargets(workers);
  const batchBusy = pause.busy || end.busy;
  const board = ordered.find((worker) => worker.id === BOARD_ROW);
  const stoppable = regular.filter((worker) => worker.id !== BOARD_ROW || worker.kind === "working" || worker.kind === "limit");
  const summary = [
    stripWords(ordered.filter((worker) => worker.id !== BOARD_ROW), subagents, background),
    board ? `${board.name} ${board.kind === "working" ? "working" : "waiting"}` : "",
  ].filter(Boolean).join(" · ");
  const rows = (lone = false) => (
    <>
      {ordered.map((worker) => (
        <StripRow key={worker.id} worker={worker} review={reviewOf.get(worker.id)} lone={lone} act={act} busy={batchBusy} lines={worker.id === BOARD_ROW ? boardLines : undefined} />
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
            <span className="min-w-0 truncate">{summary}</span>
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
                  disabled={batchBusy}
                  onClick={() => pause.run(() => act(resuming ? "resume" : "pause", toggled))}
                  className="text-row-foreground hover:text-foreground"
                />
              }
            >
              {resuming ? <PlayCircle /> : <PauseCircle />}
              {toggled.length === 1 ? (resuming ? "Resume" : "Pause") : resuming ? "Resume all" : "Pause all"}
            </TooltipTrigger>
            <TooltipContent side="top">{resuming ? "Resume every paused worker" : "Pause every worker running or waiting to run"}</TooltipContent>
          </Tooltip>
        )}
        {stoppable.length > 0 && (
          <TooltipIconButton
            tooltip={stoppable.length === 1 ? "End worker · its work stays on its branch" : "End all workers · their work stays on their branches"}
            aria-label={stoppable.length === 1 ? "End worker" : "End all workers"}
            data-slot="workers-end-all"
            disabled={batchBusy}
            onClick={() => end.run(() => act("stop", stoppable.map((worker) => worker.id)))}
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
