import { type FC, type ReactNode, useContext } from "react";

import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../components/collapsible";
import { Chevron, DETAIL, ROW, STEPS, TOGGLE } from "../components/thread/activity-row";
import { cx } from "../components/cx";
import { useKept } from "../thread/kept";
import { Chat, PauseCircle, PlayCircle, Spinner, StopCircle } from "../icons";
import { WorkerGlyph } from "../icons/worker-glyphs";
import { AgentKindTag, Glyphs, type Worker, WorkerName, WorkersPanel } from "./chip";
import type { Part } from "../../../shared/team-words";
import { batchSplit, moreWords, nameJoin, stillRunning, teamStepVerb } from "../../../shared/workers";

/*
 * How workers show in the thread: sentences in the row recipe of the work, never cards [D3010]. One row per batch
 * ("Retry backoff and Progress bar started working" [D103]) and what the lead did to them ("Messaged Retry
 * backoff", "You ended Retry backoff"); every name opens its worker.
 */

/**
 * A row that opens to its detail, as the thread's OpeningRow, but on a div as the old ThreadActivity was, so the
 * worker and session names inside it stay buttons of their own.
 */
export function OpeningLine({ keep, children, detail }: { keep: string; children: ReactNode; detail: ReactNode }) {
  const [open, setOpen] = useKept(keep);
  return (
    <Collapsible open={open} onOpenChange={setOpen} className="flex min-w-0 flex-col">
      <CollapsibleTrigger nativeButton={false} render={<div />} className={cx(ROW, TOGGLE)}>
        {children}
        <Chevron />
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className={DETAIL}>{detail}</div>
      </CollapsibleContent>
    </Collapsible>
  );
}

/** What a worker was told, in a quiet box. */
const QuietBrief: FC<{ children: ReactNode }> = ({ children }) => (
  <div data-slot="tool-card" className="flex flex-col rounded-control bg-code-surface text-tool-box-text">
    <div className="max-h-60 overflow-auto px-3 pt-2 pb-2">
      <div className="text-sm wrap-break-word whitespace-pre-wrap select-text">{children}</div>
    </div>
  </div>
);

/**
 * "A", "A and B", "A, B and C"; past three, "A, B and 4 more", the more opening the Workers list. Names are task
 * titles, so a sentence never makes them possessive.
 */
const Names: FC<{ workers: readonly Worker[]; glyph?: boolean }> = ({ workers, glyph = false }) => {
  const { open } = useContext(WorkersPanel);
  const { named, more } = batchSplit(workers);
  const parts: ReactNode[] = named.map((worker) => <WorkerName key={worker.id} worker={worker} glyph={glyph} />);
  if (more > 0) {
    parts.push(
      <button key="more" type="button" className="cursor-pointer rounded-control hover:text-foreground focus-visible:focus-ring" onClick={() => open(null)}>
        {moreWords(more)}
      </button>,
    );
  }
  return (
    <>
      {parts.map((part, index) => (
        <span key={index} className="min-w-0">
          {nameJoin(index, parts.length)}
          {part}
        </span>
      ))}
    </>
  );
};

const Said: FC<{ parts: readonly Part[] }> = ({ parts }) => (
  <span className="min-w-0 truncate">
    {parts.map(({ name, words, time }, at) => (
      <span key={at}>
        {at > 0 && ", "}
        {name} {words}
        {time && <span className="text-row-object tabular-nums"> · {time}</span>}
      </span>
    ))}
  </span>
);

/**
 * Workers or subagents started together, one row per batch [D103]: their glyphs and "A and B started working",
 * each one's end in its place as it comes. Opened, a row each with how it went, which opens that one in its tab
 * [D81, D175]. One worker is that one row, opening it: nothing to sum up. `tag`: they are Brigadier's workers.
 */
export const BatchRow: FC<{ keep: string; workers: readonly Worker[]; parts: readonly Part[]; own: (worker: Worker) => Part; tag?: boolean }> = ({ keep, workers, parts, own, tag = false }) => {
  const [open, setOpen] = useKept(keep);
  const { open: show } = useContext(WorkersPanel);
  const [only] = workers;
  if (!only) return null;
  const many = workers.length > 1;
  return (
    <div data-slot="task-row" className="flex min-w-0 flex-col">
      <button type="button" title={many ? undefined : `Open ${only.name}`} aria-expanded={many ? open : undefined} onClick={() => (many ? setOpen(!open) : show(only.id))} className={cx(ROW, TOGGLE)}>
        <Glyphs workers={workers} />
        <Said parts={parts} />
        {tag && <AgentKindTag />}
        {many && <Chevron />}
      </button>
      {many && open && (
        <div className={STEPS}>
          {workers.map((worker) => (
            <button key={worker.id} type="button" title={`Open ${worker.name}`} onClick={() => show(worker.id)} className={cx(ROW, TOGGLE)}>
              <WorkerGlyph id={worker.id} className="size-4 shrink-0" />
              <Said parts={[own(worker)]} />
            </button>
          ))}
        </div>
      )}
    </div>
  );
};

/** A row of the lead managing its team: "Messaged Retry backoff", "You ended Retry backoff". */
type TeamStep =
  | { type: "messaged"; byUser: boolean; worker: Worker; text?: string }
  | { type: "stopped"; byUser: boolean; rewound?: boolean; workers: readonly Worker[] }
  | { type: "paused" | "resumed"; workers: readonly Worker[] };

export const TeamStepRow: FC<{ keep: string; step: TeamStep }> = ({ keep, step }) => {
  let icon: ReactNode;
  let line: ReactNode;
  let detail: ReactNode = undefined;
  switch (step.type) {
    case "messaged":
      icon = <Chat aria-hidden className="size-4 shrink-0" />;
      line = <>{teamStepVerb(step)} <WorkerName worker={step.worker} /></>;
      detail = step.text ? <QuietBrief>{step.text}</QuietBrief> : undefined;
      break;
    case "stopped":
      // The user's own End says so on the row. Ending reads "Ended" (D199).
      icon = <StopCircle aria-hidden className="size-4 shrink-0" />;
      line = <>{teamStepVerb(step)} <Names workers={step.workers} glyph /></>;
      break;
    // The user's Pause and Resume [D3041].
    case "paused":
      icon = <PauseCircle aria-hidden className="size-4 shrink-0" />;
      line = <>{teamStepVerb(step)} <Names workers={step.workers} glyph /></>;
      break;
    case "resumed":
      icon = <PlayCircle aria-hidden className="size-4 shrink-0" />;
      line = <>{teamStepVerb(step)} <Names workers={step.workers} glyph /></>;
      break;
  }
  const words = <span className="flex min-w-0 items-center gap-1 truncate">{line}</span>;
  if (!detail) {
    return (
      <div data-slot="orchestrator-step" data-kind={step.type} className={ROW}>
        {icon}
        {words}
      </div>
    );
  }
  return (
    <OpeningLine keep={keep} detail={detail}>
      {icon}
      {words}
    </OpeningLine>
  );
};

/** Stop ended the parent's turn only: its workers run on, one click away from ending too [D3009, D3011]. */
export const StillRunningRow: FC<{ workers: readonly Worker[]; stopping?: boolean; onStop: () => void }> = ({ workers, stopping = false, onStop }) => (
  <div data-slot="workers-still-running" aria-busy={stopping || undefined} className={ROW}>
    {stopping ? <Spinner className="size-4 shrink-0 motion-safe:animate-spin" /> : <Glyphs workers={workers} />}
    <span className="min-w-0 truncate">
      {stillRunning(workers.length)}
      <span aria-hidden className="text-row-object"> · </span>
      <button type="button" onClick={onStop} disabled={stopping} className="cursor-pointer rounded-control text-strip-foreground hover:text-foreground focus-visible:focus-ring disabled:cursor-not-allowed disabled:opacity-disabled">
        {stopping ? "Stopping…" : "Stop them"}
      </button>
    </span>
  </div>
);
