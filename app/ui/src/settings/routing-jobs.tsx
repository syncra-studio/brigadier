import { useLayoutEffect, useRef, useState } from "react";

import { type Entry, IMAGES_ID, isBuiltIn, type Job, REVIEW_ID, ROUTING_ROWS, type Rule } from "../../../shared/routing";
import { Button } from "../components/button";
import { type ModelGroup, ProviderMark } from "../components/composer/model-picker";
import { cx } from "../components/cx";
import { RowText } from "../components/settings-card";
import { StateDot } from "../components/state-dot";
import { Switch } from "../components/switch";
import { iconOf } from "./routing-job";
import { keyOf, markOf, nameOf, pickable, type Row } from "./routing-now";
import { OrderList } from "./routing-order";

type Does = {
  entries: (row: Row, entries: Entry[]) => void;
  /** Back to Brigadier, or to the order the user had. */
  mode: (job: Job, mode: Job["mode"]) => void;
  words: (job: Job) => void;
  review: (on: boolean) => void;
};

/** The label Settings search and a tool's chip bring a job into view by. */
const settingOf = (job: Job) => (job.id === REVIEW_ID ? ROUTING_ROWS.review.label : job.id === IMAGES_ID ? ROUTING_ROWS.images.label : undefined);

/** Under this many pixels the open job's order goes under its row, not beside the list. */
const SIDE_BY_SIDE = 620;

/** The jobs, and beside them the open one's models in order. */
export function Orders({ rows, groups, rules, open, onOpen, does }: { rows: Row[]; groups: ModelGroup[]; rules: Rule[]; open: string | null; onOpen: (id: string | null) => void; does: Does }) {
  const box = useRef<HTMLDivElement>(null);
  const [wide, setWide] = useState(true);
  useLayoutEffect(() => {
    const measure = () => setWide(box.current!.clientWidth >= SIDE_BY_SIDE);
    measure();
    const seen = new ResizeObserver(measure);
    seen.observe(box.current!);
    return () => seen.disconnect();
  }, []);
  // Side by side, one job is always open.
  const current = rows.find((row) => row.job.id === open) ?? (wide ? rows[0] : undefined);
  const order = current && <Order key={current.job.id} row={current} groups={groups} rules={rules} does={does} />;
  return (
    <div ref={box} className="flex">
      <ul aria-label="Jobs" className={cx("flex min-w-0 flex-col gap-0.5", wide ? "w-66 shrink-0" : "flex-1")}>
        {rows.map((row) => {
          const { job, shown } = row;
          const Icon = iconOf(job.id);
          const on = current === row;
          return (
            <li key={job.id} data-setting={settingOf(job)} className="flex min-w-0 flex-col">
              <div className="flex items-center">
                <button
                  type="button"
                  data-job={job.id}
                  aria-current={on || undefined}
                  aria-expanded={wide ? undefined : on}
                  onClick={() => onOpen(on && !wide ? null : job.id)}
                  className={cx(
                    "flex h-9 min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-row px-2.5 text-start text-label transition-colors focus-visible:focus-ring",
                    on ? "bg-fill font-medium" : "hover:bg-fill-subtle",
                  )}
                >
                  <Icon aria-hidden className="size-icon-md shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate">{job.name}</span>
                  {!shown.off && shown.yours && <span className="shrink-0 text-xs font-normal text-quiet-foreground">Yours</span>}
                  {shown.off ? (
                    <span className="shrink-0 text-xs font-normal text-quiet-foreground">Off</span>
                  ) : shown.now ? (
                    <span role="img" aria-label={nameOf(groups, shown.now)} className="flex shrink-0 items-center gap-1.5">
                      {!wide && <span className="max-w-36 truncate text-xs font-normal text-quiet-foreground">{nameOf(groups, shown.now)}</span>}
                      <ProviderMark mark={markOf(groups, shown.now)} className="size-icon-md" />
                    </span>
                  ) : (
                    <span role="img" aria-label={shown.choosing ? "Choosing…" : "No model"} className="flex shrink-0">
                      <StateDot tone={shown.choosing ? "off" : "needs"} />
                    </span>
                  )}
                </button>
                {/* The line from the open job to its order. */}
                {wide && <span aria-hidden className={cx("h-px w-6 shrink-0", on && "bg-input")} />}
              </div>
              {!wide && on && <div className="my-1.5 flex flex-col rounded-settings border border-divider">{order}</div>}
            </li>
          );
        })}
      </ul>
      {wide && order && <div className="flex min-w-0 flex-1 flex-col rounded-settings border border-input">{order}</div>}
    </div>
  );
}

/** One job: who picks for it, its models in order, and what else can be set, asked for. */
function Order({ row, groups, rules, does }: { row: Row; groups: ModelGroup[]; rules: Rule[]; does: Does }) {
  const { job, shown } = row;
  const { entries } = shown;
  const [efforts, setEfforts] = useState(false);
  const pinned = entries.some((entry) => entry.effort !== null);
  const isReview = job.id === REVIEW_ID;
  const isImages = job.id === IMAGES_ID;
  return (
    <section aria-label={job.name} data-slot="job-order" className="sticky top-0 flex min-h-75 min-w-0 flex-col gap-3 p-4">
      <div className="flex items-start gap-4">
        <RowText title={<span className="text-sm">{job.name}</span>} line={isReview ? ROUTING_ROWS.review.description : job.for} />
        {isReview && <Switch aria-label={job.name} checked={!shown.off} onCheckedChange={does.review} />}
      </div>
      {shown.off ? (
        <p className="text-xs text-quiet-foreground">Review is off. Work comes to you unchecked.</p>
      ) : (
        <>
          {shown.choosing ? (
            <p role="status" className="shimmer text-xs">
              Choosing…
            </p>
          ) : (
            <>
              <div className="-mx-2">
                <OrderList
                  title={job.name}
                  order={entries}
                  minEntries={isImages ? 0 : 1}
                  states={shown.states}
                  groups={pickable(job, entries, rules, groups, efforts || pinned)}
                  onSave={(next) => does.entries(row, next)}
                />
              </div>
              {shown.stuck ? (
                <p className="flex items-baseline gap-2 text-xs">
                  <StateDot tone="needs" />
                  {shown.stuck}
                </p>
              ) : (
                <p className="text-xs text-quiet-foreground">
                  {shown.standsInFor && shown.now
                    ? `${nameOf(groups, shown.now)} stands in for ${nameOf(groups, shown.standsInFor)} ${shown.until}.`
                    : entries.length > 1
                      ? "The next one steps in when the one above runs out."
                      : "Add another to step in when this one runs out."}
                </p>
              )}
              {!shown.yours && entries.length > 0 && <Why row={row} />}
            </>
          )}
          <div className="mt-auto flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-divider pt-3">
            <span className="flex items-center gap-2 text-xs text-quiet-foreground">
              {shown.yours ? "Only you change this" : "Brigadier picks here"}
              {shown.yours ? (
                <Button variant="link-blue" size="inline" onClick={() => does.mode(job, "auto")}>
                  Let Brigadier pick
                </Button>
              ) : (
                Boolean(job.own?.length) && (
                  <Button variant="link-blue" size="inline" onClick={() => does.mode(job, "yours")}>
                    Use my order
                  </Button>
                )
              )}
            </span>
            <span className="-me-2 flex items-center gap-0.5 text-muted-foreground">
              {!isImages && entries.length > 0 && !pinned && (
                <Button variant="ghost" size="xs" aria-pressed={efforts} onClick={() => setEfforts(!efforts)}>
                  {efforts ? "Hide effort" : "Effort"}
                </Button>
              )}
              <Button variant="ghost" size="xs" onClick={() => does.words(job)}>
                {isBuiltIn(job) ? "Instructions" : "Edit job"}
              </Button>
            </span>
          </div>
        </>
      )}
    </section>
  );
}

/** What Brigadier's order for the job goes by. */
function Why({ row: { job, shown } }: { row: Row }) {
  const scored = shown.entries.some((entry) => shown.states[keyOf(entry)]?.points != null);
  return (
    <p className="text-xs text-pretty text-quiet-foreground">
      {!scored ? (
        "No benchmark scores for these yet."
      ) : job.id === "quick" ? (
        <>
          Compares each agent's fast model by computer use. Scores come from{" "}
          <a href="https://llm-stats.com" target="_blank" rel="noreferrer" className="text-link hover:underline">
            LLM Stats
          </a>
          , or are estimated from general benchmarks where it has none.
        </>
      ) : job.on ? (
        `Ranked on benchmarks for ${job.on}.`
      ) : (
        "Ranked on overall benchmarks."
      )}
    </p>
  );
}
