import { type FC, useContext, useState } from "react";

import { cx } from "../components/cx";
import { TooltipIconButton } from "../components/icon-button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "../components/menu";
import { Check, Filter, Spinner } from "../icons";
import { Globe } from "../icons/thread";
import { WorkerGlyph } from "../icons/worker-glyphs";
import { selectTab, useTabs } from "../shell/tab-store";
import { AgentKindTag, finished, lowerFirst, onHand, type Worker, WorkersPanel, waiting } from "./chip";
import { RowTime } from "./strip";

/*
 * The Agents tab's rail [D80]: its workers and its CLI's own subagents together, "Active · N" and "Done · N", a
 * page at a time, view only, with a 40px header aligned to the detail view's header and a quiet kind filter.
 */

/** The one tab and card for workers and subagents. */
export const AGENTS_LABEL = "Agents";

type KindFilter = "all" | "workers" | "subagents";
const FILTERS: readonly { value: KindFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "workers", label: "Workers" },
  { value: "subagents", label: "Subagents" },
];
const CHECK = <Check className="size-icon-md" />;

/**
 * One worker: its glyph (a subagent's outlined), its name, its time (how long it has worked, ticking, or how long
 * ago it finished), and its Worker/Subagent tag beside what it does now. A click shows it beside the rail.
 */
const AgentRow: FC<{ owner: string; worker: Worker; subagent: boolean; selected: boolean }> = ({ owner, worker, subagent, selected }) => {
  const { open } = useContext(WorkersPanel);
  // Its latest browser tab, in its own group of the session's strip.
  const page = useTabs(owner).tabs.findLast((tab) => tab.driver === worker.id)?.id;
  // Its review's line while it runs, in place of its own [D60].
  const now = worker.reviewing ? (worker.now ?? null) : !onHand(worker) ? (worker.note ?? null) : (worker.now ?? worker.word);
  const isWaiting = waiting(worker) || (subagent && worker.word === "Waiting");
  return (
    <li className="flex min-w-0">
      <button
        type="button"
        data-worker-state={worker.kind}
        aria-label={`${subagent ? "Subagent" : "Worker"} ${worker.name} ${lowerFirst(worker.word)}`}
        aria-current={selected || undefined}
        title={`${subagent ? "Subagent" : "Worker"} · ${worker.word}`}
        onClick={() => open(worker.id)}
        className={cx("flex min-h-10 min-w-0 flex-1 cursor-pointer items-start gap-2.5 rounded-control px-2 py-1.5 text-start transition-colors hover:bg-surface-under focus-visible:focus-ring", selected && "bg-surface-under")}
      >
        <WorkerGlyph id={worker.id} outline={subagent} className="mt-0.5 size-5" />
        <span className="min-w-0 flex-1">
          <span className="flex min-h-5.5 items-center gap-1.5 text-sm">
            <span className="min-w-0 flex-1 truncate">{worker.name}</span>
            {!finished(worker) && !isWaiting && <span className="inline-flex shrink-0 motion-safe:animate-row-spin"><Spinner className="size-3 text-muted-foreground" /></span>}
            <RowTime worker={worker} ago className="text-xs" />
          </span>
          <span className="mt-0.5 flex min-w-0 items-center gap-1.5">
            <AgentKindTag subagent={subagent} />
            {now && <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{now}</span>}
          </span>
        </span>
      </button>
      {page && (
        <TooltipIconButton tooltip="Show its browser tab" look="toolbar" size="icon-sm" className="self-center" onClick={(event) => { event.stopPropagation(); selectTab(owner, page); }}>
          <Globe />
        </TooltipIconButton>
      )}
    </li>
  );
};

/** One section of the list, a page at a time: the first `page` rows, then "Show N more" for the next page. */
function AgentSection({ owner, title, workers, subagents, selected, page, trailing, empty, className }: {
  owner: string;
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
      <h3 className="mb-2 flex items-center gap-3 px-2 text-label text-faint-foreground">
        <span className="flex-1">{`${title} · ${workers.length}`}</span>
        {trailing && <span className="text-xs tabular-nums">{trailing}</span>}
      </h3>
      {workers.length === 0 ? (
        <p className="px-2 py-1 text-label text-faint-foreground">{empty}</p>
      ) : (
        <ul className="flex flex-col gap-1">
          {shown.map((worker) => (
            <AgentRow key={worker.id} owner={owner} worker={worker} subagent={subagents.has(worker.id)} selected={worker.id === selected} />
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

/** Rows a section shows before "Show N more": every active one and 10 done. */
const ACTIVE_PAGE = Infinity;
const DONE_PAGE = 10;

/**
 * The rail: every worker of the session and its CLI's own subagents (`subagents`, their ids), in the order given
 * (newest first), at work first, then finished; `selected` is the one shown beside it.
 */
export function WorkerList({ owner, workers, subagents, selected }: { owner: string; workers: readonly Worker[]; subagents: ReadonlySet<string>; selected?: string }) {
  const [filter, setFilter] = useState<KindFilter>("all");
  const visible = filter === "all" ? workers : workers.filter((worker) => (filter === "subagents" ? subagents.has(worker.id) : !subagents.has(worker.id)));
  const active = visible.filter(onHand);
  const done = visible.filter((worker) => !onHand(worker));
  const held = active.filter((w) => waiting(w) || (subagents.has(w.id) && w.word === "Waiting")).length;
  const paused = active.filter((w) => w.kind === "paused").length;
  const trailing = [held > 0 && `${held} waiting`, paused > 0 && `${paused} paused`].filter(Boolean).join(" · ") || undefined;
  const noun = filter === "all" ? AGENTS_LABEL.toLowerCase() : filter;
  return (
    <nav aria-label={AGENTS_LABEL} className="flex w-66 shrink-0 flex-col border-e border-divider">
      <header className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-border ps-3.5 pe-2">
        <span className="min-w-0 truncate text-label font-medium text-foreground">
          {AGENTS_LABEL} <span className="font-normal text-faint-foreground tabular-nums">· {visible.length}</span>
        </span>
        <span className="flex shrink-0 items-center gap-1.5">
          {filter !== "all" && <span className="text-xs text-muted-foreground">{filter === "workers" ? "Workers" : "Subagents"}</span>}
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger render={<TooltipIconButton tooltip="Filter agents" look="toolbar" size="icon-sm" pressed={filter !== "all"} />}>
              <Filter />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuRadioGroup value={filter} onValueChange={(next) => setFilter(next as KindFilter)}>
                {FILTERS.map((option) => (
                  <DropdownMenuRadioItem key={option.value} value={option.value} indicator={CHECK}>
                    {option.label}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        </span>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 py-3.5">
        <AgentSection
          owner={owner}
          title="Active"
          workers={active}
          subagents={subagents}
          selected={selected}
          page={ACTIVE_PAGE}
          trailing={trailing}
          empty={`No active ${noun}`}
        />
        <AgentSection owner={owner} title="Done" workers={done} subagents={subagents} selected={selected} page={DONE_PAGE} className="mt-5" />
      </div>
    </nav>
  );
}
