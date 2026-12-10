import { type FC, useContext, useState } from "react";

import { cx } from "../components/cx";
import { Spinner } from "../icons";
import { WorkerGlyph } from "../icons/worker-glyphs";
import { finished, lowerFirst, type Worker, WorkersPanel, waiting } from "./chip";
import { RowTime } from "./strip";

/*
 * The Agents tab's rail [D80]: its workers and its CLI's own subagents together, "Active · N" and "Done · N", a
 * page at a time, view only.
 */

/** The one tab and card for workers and subagents. */
export const AGENTS_LABEL = "Agents";

/**
 * One worker: its glyph (a subagent's outlined), its name and its time (how long it has worked, ticking, or how long
 * ago it finished); while at work, what it does now under its name. A click shows it beside the rail.
 */
const AgentRow: FC<{ worker: Worker; subagent: boolean; selected: boolean }> = ({ worker, subagent, selected }) => {
  const { open } = useContext(WorkersPanel);
  // Its review's line while it runs, in place of its own [D60].
  const now = worker.reviewing ? (worker.now ?? null) : finished(worker) ? (worker.note ?? null) : (worker.now ?? worker.word);
  return (
    <li className="flex min-w-0">
      <button
        type="button"
        data-worker-state={worker.kind}
        aria-label={`${subagent ? "Subagent" : "Worker"} ${worker.name} ${lowerFirst(worker.word)}`}
        aria-current={selected || undefined}
        title={`${subagent ? "Subagent" : "Worker"} · ${worker.word}`}
        onClick={() => open(worker.id)}
        className={cx("flex min-h-10 min-w-0 flex-1 cursor-pointer gap-2.5 rounded-control px-2 py-1.5 text-start transition-colors hover:bg-surface-under focus-visible:focus-ring", now ? "items-start" : "items-center", selected && "bg-surface-under")}
      >
        <WorkerGlyph id={worker.id} outline={subagent} className={cx("size-5", now && "mt-0.5")} />
        <span className="min-w-0 flex-1">
          <span className="flex min-h-6 items-center gap-1.5 text-sm">
            <span className="min-w-0 flex-1 truncate">{worker.name}</span>
            {!finished(worker) && !waiting(worker) && <Spinner className="size-3 shrink-0 animate-spin text-muted-foreground" />}
            <RowTime worker={worker} ago className="text-xs" />
          </span>
          {now && <span className="block truncate text-sm text-muted-foreground">{now}</span>}
        </span>
      </button>
    </li>
  );
};

/** One section of the list, a page at a time: the first `page` rows, then "Show N more" for the next page. */
function AgentSection({ title, workers, subagents, selected, page, trailing, empty, className }: {
  title: string;
  workers: readonly Worker[];
  subagents: ReadonlySet<string>;
  selected?: string;
  page: number;
  trailing?: string;
  empty?: string;
  className?: string;
}) {
  const [pages, setPages] = useState(1);
  if (workers.length === 0 && !empty) return null;
  const shown = workers.slice(0, page * pages);
  const hidden = workers.length - shown.length;
  return (
    <section className={cx("flex flex-col", className)}>
      <h3 className="mb-2 flex items-center gap-3 px-2 text-sm text-faint-foreground">
        <span className="flex-1">{`${title} · ${workers.length}`}</span>
        {trailing && <span className="text-xs tabular-nums">{trailing}</span>}
      </h3>
      {workers.length === 0 ? (
        <p className="px-2 py-1 text-sm text-faint-foreground">{empty}</p>
      ) : (
        <ul className="flex flex-col gap-1">
          {shown.map((worker) => (
            <AgentRow key={worker.id} worker={worker} subagent={subagents.has(worker.id)} selected={worker.id === selected} />
          ))}
        </ul>
      )}
      {hidden > 0 && (
        <button
          type="button"
          onClick={() => setPages(pages + 1)}
          className="ms-9 mt-1 cursor-pointer self-start rounded-control px-2 py-1 text-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:focus-ring"
        >
          Show {Math.min(hidden, page)} more
        </button>
      )}
    </section>
  );
}

/** Rows a section shows before "Show N more": 4 active and 10 done. */
const ACTIVE_PAGE = 4;
const DONE_PAGE = 10;

/**
 * The rail: every worker of the session and its CLI's own subagents (`subagents`, their ids), in the order given
 * (newest first), at work first, then finished; `selected` is the one shown beside it.
 */
export function WorkerList({ workers, subagents, selected }: { workers: readonly Worker[]; subagents: ReadonlySet<string>; selected?: string }) {
  const active = workers.filter((worker) => !finished(worker));
  const done = workers.filter(finished);
  const held = active.filter(waiting).length;
  return (
    <nav aria-label={AGENTS_LABEL} className="flex w-64 shrink-0 flex-col overflow-y-auto border-e border-divider px-2 py-4">
      <AgentSection
        title="Active"
        workers={active}
        subagents={subagents}
        selected={selected}
        page={ACTIVE_PAGE}
        trailing={held > 0 ? `${held} waiting` : undefined}
        empty={`No active ${AGENTS_LABEL.toLowerCase()}`}
      />
      <AgentSection title="Done" workers={done} subagents={subagents} selected={selected} page={DONE_PAGE} className="mt-6" />
    </nav>
  );
}
