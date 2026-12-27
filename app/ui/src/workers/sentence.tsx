import { type FC, type ReactNode, useContext } from "react";

import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../components/collapsible";
import { Chevron, DETAIL, ROW, STEPS, TOGGLE } from "../components/thread/activity-row";
import { cx } from "../components/cx";
import { useKept } from "../thread/kept";
import { Chat, Spinner } from "../icons";
import { WorkerGlyph } from "../icons/worker-glyphs";
import { Glyphs, type Worker, WorkerName, WorkersPanel } from "./chip";
import { batchNames, batchWords, messagedVerb, outcomeWords as outcome, stillRunning } from "../../../shared/workers";

/*
 * How workers show in the thread: sentences in the row recipe of the work, never cards [D3010]. One row per batch
 * ("Retry backoff and Progress bar started working" [D103]), one as they are paused, resumed or ended, and what they
 * were told ("Messaged Retry backoff"); each opens its worker.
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
 * Workers or subagents started together, one row per batch [D103]: their glyphs and "A and B started working",
 * "… finished" once all are, "A and B paused" as they are held. Opened, a row each with how it went, which opens that
 * one in its tab [D81, D175]. One worker is that one row, opening it: nothing to sum up.
 */
export const BatchRow: FC<{ keep: string; workers: readonly Worker[]; words?: string }> = ({ keep, workers, words = `${batchNames(workers)} ${batchWords(workers)}` }) => {
  const [open, setOpen] = useKept(keep);
  const { open: show } = useContext(WorkersPanel);
  const [only] = workers;
  if (workers.length === 1)
    return (
      <button type="button" data-slot="task-row" title={`Open ${only!.name}`} onClick={() => show(only!.id)} className={cx(ROW, TOGGLE)}>
        <Glyphs workers={workers} />
        <span className="min-w-0 truncate">{words}</span>
      </button>
    );
  return (
    <div data-slot="task-row" className="flex min-w-0 flex-col">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className={cx(ROW, TOGGLE)}>
        <Glyphs workers={workers} />
        <span className="min-w-0 truncate">{words}</span>
        <Chevron />
      </button>
      {open && (
        <div className={STEPS}>
          {workers.map((worker) => (
            <button key={worker.id} type="button" title={`Open ${worker.name}`} onClick={() => show(worker.id)} className={cx(ROW, TOGGLE)}>
              <WorkerGlyph id={worker.id} className="size-4 shrink-0" />
              <span className="min-w-0 truncate">
                {worker.name} {outcome(worker)}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
};

/** "Messaged Retry backoff", opened to what it was told. */
export const MessagedRow: FC<{ keep: string; byUser: boolean; worker: Worker; text?: string }> = ({ keep, byUser, worker, text }) => {
  const line = (
    <>
      <Chat aria-hidden className="size-4 shrink-0" />
      <span className="flex min-w-0 items-center gap-1 truncate">
        {messagedVerb(byUser)} <WorkerName worker={worker} />
      </span>
    </>
  );
  if (!text) return <div data-slot="orchestrator-step" data-kind="messaged" className={ROW}>{line}</div>;
  return <OpeningLine keep={keep} detail={<QuietBrief>{text}</QuietBrief>}>{line}</OpeningLine>;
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
