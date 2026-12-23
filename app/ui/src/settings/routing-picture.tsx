import { useState } from "react";

import { type Entry, IMAGES_ID, isBuiltIn, type Job, REVIEW_ID, ROUTING_ROWS } from "../../../shared/routing";
import { Button } from "../components/button";
import { type ModelGroup, ProviderMark } from "../components/composer/model-picker";
import { cx } from "../components/cx";
import { Popover, PopoverContent, PopoverTrigger } from "../components/popover";
import { RowText } from "../components/settings-card";
import { StateDot } from "../components/state-dot";
import { Switch } from "../components/switch";
import { Check } from "../icons";
import { iconOf } from "./routing-job";
import { agentName, because, keyOf, markOf, type ModelRef, nameOf, offWords, type Row } from "./routing-now";

type Does = { pick: (row: Row, entry: Entry) => void; own: (job: Job) => void; words: (job: Job) => void; review: (on: boolean) => void };

/** More jobs than this and each takes one line. */
const ROOMY = 8;

/** The label Settings search and a tool's chip bring a job into view by. */
export const settingOf = (job: Job) => (job.id === REVIEW_ID ? ROUTING_ROWS.review.label : job.id === IMAGES_ID ? ROUTING_ROWS.images.label : undefined);

/** Who does what: each job at the start, a line to the model that does it at the end. A model's jobs stand together, so no lines cross. */
export function Picture({ rows, groups, coder, does }: { rows: Row[]; groups: ModelGroup[]; coder: ModelRef | null; does: Does }) {
  /** The job or model pointed at. */
  const [hot, setHot] = useState<string | null>(null);
  const models = new Map<string, Row[]>();
  for (const row of rows) {
    const key = row.shown.off ? "off" : row.shown.now ? keyOf(row.shown.now) : row.job.id;
    models.set(key, [...(models.get(key) ?? []), row]);
  }
  const roomy = rows.length <= ROOMY;
  return (
    <div className="@container flex flex-col gap-3">
      {[...models].map(([key, doing]) => {
        const { now, off, choosing, stuck } = doing[0]!.shown;
        const standing = doing.find((row) => row.shown.standsInFor)?.shown.standsInFor;
        const lit = hot === key || doing.some((row) => row.job.id === hot);
        const line = off
          ? "Nobody checks finished work"
          : !now
            ? stuck
            : standing
              ? `Standing in for ${agentName(groups, standing.agent)}`
              : because(doing, coder?.agent);
        return (
          <div key={key} data-slot="who-does-what" className="flex">
            <div className="grid min-w-0 flex-1 auto-rows-fr @card-narrow:w-76 @card-narrow:flex-initial">
              {doing.map((row) => (
                <JobSpot key={row.job.id} row={row} groups={groups} roomy={roomy} coder={coder} does={does} onHot={(on) => setHot(on ? row.job.id : null)} />
              ))}
            </div>
            <div aria-hidden className="relative w-10 min-w-10 shrink-0 @card-narrow:flex-1">
              {/* Stretched over the space between, so its ends meet the job and the model at any width or height. */}
              <svg viewBox="0 0 100 100" preserveAspectRatio="none" fill="none" stroke="currentColor" className="absolute inset-0 size-full">
                {doing.map((row, index) => {
                  const y = ((index + 0.5) / doing.length) * 100;
                  return (
                    <path
                      key={row.job.id}
                      d={`M0 ${y} C55 ${y} 45 50 100 50`}
                      vectorEffect="non-scaling-stroke"
                      strokeWidth="1.5"
                      strokeDasharray={off || row.shown.standsInFor || !now ? "2 5" : undefined}
                      className={cx("transition-colors", hot === row.job.id || hot === key ? "text-foreground" : "text-marker")}
                    />
                  );
                })}
              </svg>
            </div>
            <div className="flex w-38 min-w-0 shrink-0 items-center @card-narrow:w-60 @card-narrow:shrink">
              <div
                onMouseEnter={() => setHot(key)}
                onMouseLeave={() => setHot(null)}
                className={cx(
                  "flex min-h-13 w-full min-w-0 items-center gap-3 rounded-settings border px-3.5 py-2 transition-colors",
                  lit ? "border-input bg-fill" : "border-divider bg-fill-subtle",
                )}
              >
                {now && !off ? <ProviderMark mark={markOf(groups, now)} className="size-5" /> : <StateDot tone={off || choosing ? "off" : "needs"} />}
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className={cx("truncate text-label font-medium", choosing && "shimmer")}>{off ? "Off" : now ? nameOf(groups, now) : choosing ? "Choosing…" : "No model"}</span>
                  {line && <span className="hidden text-xs text-pretty text-quiet-foreground @card-narrow:block">{line}</span>}
                </span>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** One job of the picture; pressed, it says why it has its model and lets another take it. */
function JobSpot({ row, groups, roomy, coder, does, onHot }: { row: Row; groups: ModelGroup[]; roomy: boolean; coder: ModelRef | null; does: Does; onHot: (on: boolean) => void }) {
  const { job, shown } = row;
  const [open, setOpen] = useState(false);
  const Icon = iconOf(job.id);
  const isReview = job.id === REVIEW_ID;
  const isQuick = job.id === "quick";
  // A review leaves the agent that wrote the code, unless only that agent has a model for it.
  const stays = isReview && !!shown.now && shown.now.agent === coder?.agent;
  const entries = shown.entries.filter((entry) => !isReview || entry.agent !== coder?.agent || (stays && keyOf(entry) === keyOf(shown.now!)));
  const scored = entries.some((entry) => shown.states[keyOf(entry)]?.points != null);
  const said = shown.stuck
    ? shown.stuck
    : stays
      ? `A different model than ${nameOf(groups, coder!)}, which writes your code. Connect another agent for a more independent review.`
      : isReview
        ? `Always another company than ${coder ? nameOf(groups, coder) : "the code"}'s, which writes your code.`
        : !scored
          ? "No benchmark scores for these yet."
          : isQuick
            ? "Compares each agent's fast model by computer use."
            : job.on
              ? `Ranked on benchmarks for ${job.on}.`
              : "Ranked on overall benchmarks.";
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <button
            type="button"
            data-job={job.id}
            data-setting={settingOf(job)}
            onMouseEnter={() => onHot(true)}
            onMouseLeave={() => onHot(false)}
            onFocus={() => onHot(true)}
            onBlur={() => onHot(false)}
            className={cx(
              "flex min-w-0 cursor-pointer items-center gap-3 rounded-row px-2.5 text-start transition-colors hover:bg-fill-subtle focus-visible:focus-ring data-popup-open:bg-fill-subtle",
              roomy ? "min-h-12" : "min-h-9",
            )}
          >
            <Icon aria-hidden className="size-icon-md shrink-0 text-muted-foreground" />
            <span className="flex min-w-0 flex-col gap-0.5">
              <span className="truncate text-label font-medium">{job.name}</span>
              {roomy && <span className="hidden truncate text-xs text-quiet-foreground @card-narrow:block">{job.for}</span>}
            </span>
            {/* What the line to its model says. */}
            <span className="sr-only">{shown.off ? "Off" : shown.now ? nameOf(groups, shown.now) : shown.choosing ? "Choosing…" : "No model"}</span>
          </button>
        }
      />
      <PopoverContent align="start" aria-label={job.name} className="w-80">
        <div className="flex flex-col gap-3 p-3">
          <div className="flex items-center gap-4">
            <RowText title={job.name} line={job.for} />
            {isReview && <Switch aria-label={job.name} checked={!shown.off} onCheckedChange={does.review} />}
          </div>
          {!shown.off && (
            <>
              {entries.length > 0 && (
                <div className="-mx-2 flex flex-col">
                  {entries.map((entry) => {
                    const state = shown.states[keyOf(entry)];
                    const active = shown.now !== null && keyOf(shown.now) === keyOf(entry);
                    const name = nameOf(groups, entry);
                    return (
                      <button
                        key={keyOf(entry)}
                        type="button"
                        aria-label={state?.off ? `${name}: ${offWords(state)}` : `Use ${name} for ${job.name}`}
                        aria-current={active || undefined}
                        disabled={active || state?.off}
                        onClick={() => {
                          setOpen(false);
                          does.pick(row, entry);
                        }}
                        className="flex h-8 items-center gap-2.5 rounded-row px-2 text-start text-label enabled:cursor-pointer enabled:hover:bg-fill focus-visible:focus-ring"
                      >
                        <ProviderMark mark={markOf(groups, entry)} className="size-icon-md" />
                        <span className={cx("min-w-0 truncate", state?.off && "text-quiet-foreground")}>{name}</span>
                        {active && <Check aria-hidden className="size-icon-sm shrink-0" />}
                        <span className="ms-auto flex shrink-0 items-center gap-1.5 text-xs text-quiet-foreground tabular-nums">
                          {state?.off ? (
                            <>
                              <StateDot tone={state.full ? "needs" : "off"} />
                              {offWords(state)}
                            </>
                          ) : (
                            state?.points?.toLocaleString("en-US", { maximumFractionDigits: 0 })
                          )}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
              <p className="text-xs text-quiet-foreground">
                {said}
                {isQuick && scored && (
                  <>
                    {" "}
                    Scores come from{" "}
                    <a href="https://llm-stats.com" target="_blank" rel="noreferrer" className="text-link hover:underline">
                      LLM Stats
                    </a>
                    , or are estimated from general benchmarks where it has none.
                  </>
                )}
                {entries.length > 1 && " Press another model to use it instead."}
              </p>
              <div className="flex items-center justify-between gap-2">
                <Button
                  variant="soft"
                  size="sm"
                  onClick={() => {
                    setOpen(false);
                    does.own(job);
                  }}
                >
                  Set my own order
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setOpen(false);
                    does.words(job);
                  }}
                >
                  {isBuiltIn(job) ? "Instructions" : "Edit job"}
                </Button>
              </div>
            </>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
