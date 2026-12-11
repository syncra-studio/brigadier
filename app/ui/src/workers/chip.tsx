import { createContext, type FC, useContext } from "react";

import { cx } from "../components/cx";
import { Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip";
import { WorkerGlyph } from "../icons/worker-glyphs";
import type { WorkerStateKind } from "../../../shared/rows";
import { UNKNOWN_WORKER } from "../../../shared/workers";

/*
 * A worker named anywhere in the conversation, as the old app's WorkerChip, WorkerName and Glyphs: its chip (glyph
 * and name in a pill, which opens it in the Workers tab), its name as a button, and a sentence's glyphs [D3010].
 * Drawn only: Rust will hand each worker's state word, its live line and its times [D3029].
 */

export type { WorkerStateKind } from "../../../shared/rows";

/** One worker as the UI draws it. `word` is its state in a word or two ("Needs you", "Limit until 15:10"). */
export type Worker = {
  id: string;
  name: string;
  kind: WorkerStateKind;
  word: string;
  /** Rust's state for its session: its live line goes by it [D170]. */
  state?: string;
  /** What it does right now while it works ("Running pnpm build", "Thinking…"), else its state word. */
  now?: string;
  startedAt: number;
  /** When its CLI last said anything, for a finished one's "4m ago". */
  lastAt?: number;
  /** When its log last changed: a held block's quiet clock starts again [D552]. */
  heardAt?: number;
  added?: number;
  removed?: number;
  /** The provider adapter's id ("claude", "codex", ...), for its mark in the Agents header. */
  backend?: string;
  model?: string;
  brief?: string;
  /** What routing picked for it [D3018]. */
  receipt?: string;
  /** What its review does now, or did, or why it didn't run. */
  review?: string;
  /** Its review runs: its line is the row's one line [D60]. */
  reviewing?: boolean;
  /** A reviewer: the worker it reviews [D48]. */
  reviews?: string;
  /** What its parent asked for, where that isn't what ran [D2037]. */
  asked?: string;
  /** Why it runs on that, in a line [D2037]. */
  why?: string;
  /** A folder chat's worker: the repos it claimed [D494]. */
  repos?: string[];
  /** Rust's line under its name in the list, finished or not [D384]. */
  note?: string;
};

export { finished, lowerFirst, onHand, reviewer } from "../../../shared/workers";

/** Whether it waits rather than works: for the user, a limit to reset, or the message that continues it. */
export const waiting = (worker: Worker) => worker.kind === "needsYou" || worker.kind === "limit" || worker.kind === "cliEnded";

/** Opens a worker in its tab: `null` for the list [D81]. */
export const WorkersPanel = createContext<{ open: (id: string | null) => void }>({ open: () => {} });

/**
 * A worker named in a line: its glyph and name in a pill that truncates a long name, shows it whole with its
 * state on hover, and opens it in its tab. An unknown worker reads "a worker".
 */
export function WorkerChip({ worker, label, className }: {
  worker: Worker | null;
  label?: string;
  className?: string;
}) {
  const { open } = useContext(WorkersPanel);
  if (!worker) return <span className="shrink-0">{UNKNOWN_WORKER}</span>;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            data-slot="worker-chip"
            onClick={() => open(worker.id)}
            className={cx(
              "inline-flex h-control-xs max-w-56 min-w-0 shrink cursor-pointer items-center gap-1.5 rounded-capsule border border-border bg-worker-chip ps-2 pe-2.5 align-middle text-sm leading-normal text-foreground transition-colors hover:bg-muted focus-visible:focus-ring",
              className,
            )}
          />
        }
      >
        <WorkerGlyph id={worker.id} className="size-icon-sm animate-glyph-in motion-reduce:animate-none" />
        <span className="min-w-0 truncate">{label ?? worker.name}</span>
      </TooltipTrigger>
      <WorkerTip worker={worker} />
    </Tooltip>
  );
}

/** The chip's tip: its whole name over its state, small and muted. */
function WorkerTip({ worker }: { worker: Worker }) {
  return (
    <TooltipContent side="top">
      <span className="flex flex-col gap-0.5">
        <span className="wrap-break-word">{worker.name}</span>
        <span className="text-xs text-muted-foreground">{worker.word}</span>
      </span>
    </TooltipContent>
  );
}

/**
 * A worker's name as a button that opens its thread, with its glyph unless the sentence shows the glyphs up front.
 * The one way a worker is named in the thread, the live line and the strip.
 */
export const WorkerName: FC<{ worker: Worker | null; glyph?: boolean }> = ({ worker, glyph = true }) => {
  const { open } = useContext(WorkersPanel);
  if (!worker) return <span className="shrink-0">{UNKNOWN_WORKER}</span>;
  return (
    <button
      type="button"
      data-slot="worker-name"
      onClick={(event) => {
        event.stopPropagation();
        open(worker.id);
      }}
      title={`Open ${worker.name}`}
      className="inline-flex max-w-full min-w-0 cursor-pointer items-center gap-1 rounded-control align-bottom text-strip-foreground hover:text-foreground focus-visible:focus-ring"
    >
      {glyph && <WorkerGlyph id={worker.id} className="size-icon-xs shrink-0" />}
      <span className="min-w-0 truncate">{worker.name}</span>
    </button>
  );
};

/** The Workers and Subagents rail's and header's kind tag: filled for a worker, outlined for a subagent. */
export function AgentKindTag({ subagent = false, className }: { subagent?: boolean; className?: string }) {
  return (
    <span
      data-slot="agent-kind-tag"
      className={cx(
        "inline-flex h-4.25 shrink-0 items-center rounded-badge px-1.5 text-2xs leading-none font-medium",
        subagent ? "border border-border text-faint-foreground" : "bg-fill text-muted-foreground",
        className,
      )}
    >
      {subagent ? "Subagent" : "Worker"}
    </span>
  );
}

/** The glyphs of a sentence's workers, up front: one each, the first four, 2 apart [D103]. */
export const Glyphs: FC<{ workers: readonly Worker[] }> = ({ workers }) => (
  <span aria-hidden className="inline-flex shrink-0 items-center gap-0.5">
    {workers.slice(0, 4).map((worker) => (
      <WorkerGlyph key={worker.id} id={worker.id} className="size-4" />
    ))}
  </span>
);
