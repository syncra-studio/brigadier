import { Progress } from "@base-ui/react/progress";
import { useState } from "react";

import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../components/collapsible";
import { cx } from "../components/cx";
import { ROW_FILL } from "../components/nav";
import { CheckCircle, ChevronDown, PauseCircle, Spinner, Warning, X } from "../icons";
import { PLAN_DONE, PLAN_ENDED, PLAN_TITLE, planSaid } from "../../../shared/rows";

type Step = { text: string; status: string };

/** A step's mark: done a green check, under way a spinner (paused once its agent stops), failed a warning, skipped an X, else an empty ring. */
function Mark({ status, working }: { status: string; working: boolean }) {
  if (status === "completed") return <CheckCircle className="text-success" />;
  if (status === "in_progress") return working ? <Spinner className="animate-spin motion-reduce:animate-none" /> : <PauseCircle className="text-muted-foreground" />;
  if (status === "failed") return <Warning className="text-warning" />;
  if (status === "cancelled") return <X />;
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden>
      <circle cx={12} cy={12} r={9} />
    </svg>
  );
}

/** One highlighted step of the plan: its label, mark, and words wrapping up to `lines`. */
function Line({ label, step, working, lines, strong = false }: { label: string; step: Step; working: boolean; lines?: number; strong?: boolean }) {
  return (
    <div className="flex min-w-0 shrink-0 flex-col gap-0.5">
      <span className="text-2xs font-medium text-faint-foreground">{label}</span>
      <span className="flex min-w-0 items-start gap-2 text-label">
        <span aria-hidden className="flex h-4.5 w-4 shrink-0 items-center justify-center svg:size-4">
          <Mark status={step.status} working={working} />
        </span>
        <span
          title={step.text}
          className={cx(
            "min-w-0 flex-1 wrap-anywhere",
            strong ? "font-medium text-foreground" : "text-muted-foreground",
            lines === 3 && "line-clamp-3",
            lines === 2 && "line-clamp-2",
          )}
        >
          <span className="sr-only">{planSaid(step.status)}</span>
          {step.text}
        </span>
      </span>
    </div>
  );
}

/** Every step in order, scrolling in its own space once opened. */
function Steps({ plan, working }: { plan: readonly Step[]; working: boolean }) {
  return (
    <ul aria-label="Steps" className="hide-scrollbar flex max-h-64 min-h-0 flex-col gap-0.5 overflow-y-auto pe-1">
      {plan.map((step, index) => (
        <li
          key={index}
          className={cx(
            "flex min-w-0 shrink-0 items-start gap-2 rounded-row px-1.5 py-1 text-label",
            step.status === "in_progress" ? "font-medium text-foreground" : step.status === "completed" ? "text-foreground" : "text-muted-foreground",
          )}
        >
          <span aria-hidden className="flex h-4.5 w-4 shrink-0 items-center justify-center svg:size-4">
            <Mark status={step.status} working={working} />
          </span>
          <span className="min-w-0 flex-1 wrap-anywhere">
            <span className="sr-only">{planSaid(step.status)}</span>
            {step.text}
            {(step.status === "failed" || step.status === "cancelled") && (
              <span aria-hidden className="text-faint-foreground">
                {" "}
                · {step.status === "failed" ? "didn’t work" : "skipped"}
              </span>
            )}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** Plans and their step lists folded by hand, by session: hiding the summary unmounts them, and they come back as left. */
const planFolds = new Map<string, boolean>();
const listFolds = new Map<string, boolean>();

/**
 * The agent's own to-do list as its CLI last wrote it (Claude Code's TodoWrite, OpenCode's todowrite, Codex's
 * update_plan), its own card under the summary: the step under way, the next one under it, a progress bar of how many
 * non-cancelled steps are done, and the whole list one press away.
 */
export function Plan({ owner, plan, working }: { owner: string; plan: readonly Step[]; working: boolean }) {
  const [open, setOpen] = useState(() => planFolds.get(owner) ?? true);
  const [listOpen, setListOpen] = useState(() => listFolds.get(owner) ?? false);
  if (!plan.length) return null;
  const counted = plan.filter((step) => step.status !== "cancelled");
  const done = plan.filter((step) => step.status === "completed").length;
  const finished = plan.every((step) => PLAN_ENDED.has(step.status));
  const under = plan.findIndex((step) => step.status === "in_progress");
  const failed = plan.find((step) => step.status === "failed");
  const nextIndex = plan.findIndex((step, index) => step.status === "pending" && (under < 0 || index > under));
  const next = nextIndex >= 0 ? plan[nextIndex] : undefined;
  const now = under >= 0 ? plan[under] : failed;
  const nowLabel = under >= 0 ? (working ? "Now" : "Stopped on") : "Failed";
  const doneStep = failed ?? plan.findLast((step) => step.status === "completed") ?? plan[plan.length - 1]!;
  const doneLabel = failed ? "Failed" : PLAN_DONE;
  const many = plan.length > 1;
  return (
    <Collapsible open={open} onOpenChange={(nextOpen) => (planFolds.set(owner, nextOpen), setOpen(nextOpen))} className="flex min-h-0 flex-col">
      <CollapsibleTrigger className={cx("group/row flex w-full shrink-0 cursor-pointer flex-col gap-1.5 rounded-row px-1 py-0.5 text-start", ROW_FILL)}>
        <span className="flex h-6 w-full items-center gap-2 text-label">
          <ChevronDown aria-hidden className={cx("size-icon-xs shrink-0 text-muted-foreground transition motion-reduce:transition-none", !open && "-rotate-90")} />
          <span className="min-w-0 flex-1 truncate font-medium text-foreground">{PLAN_TITLE}</span>
          <span className="shrink-0 text-muted-foreground tabular-nums">{`${done} of ${counted.length}`}</span>
        </span>
        <Progress.Root value={counted.length ? done : 0} max={counted.length || 1} aria-hidden render={<span />} className="block w-full">
          <Progress.Track render={<span />} className="block h-0.75 w-full overflow-hidden rounded-capsule bg-fill-hover">
            {/* Base UI sets the bar's width. */}
            <Progress.Indicator render={<span />} className="block h-full rounded-capsule bg-progress motion-safe:transition-width" />
          </Progress.Track>
        </Progress.Root>
      </CollapsibleTrigger>
      <CollapsibleContent className="flex min-h-0 flex-col data-starting-style:*:shrink-0">
        <div className="flex min-h-0 flex-col gap-3 pt-3 ps-1">
          {finished ? (
            <Line label={doneLabel} step={doneStep} working={working} lines={many ? 2 : undefined} />
          ) : (
            now && <Line key={now.text} label={nowLabel} step={now} working={working} lines={many ? 3 : undefined} strong={under >= 0} />
          )}
          {failed && failed !== now && !finished && <Line label="Failed" step={failed} working={working} lines={2} />}
          {next && !finished && <Line label="Next" step={next} working={working} lines={2} />}
          {many && (
            <>
              <button
                type="button"
                aria-expanded={listOpen}
                onClick={() => (listFolds.set(owner, !listOpen), setListOpen(!listOpen))}
                className="flex h-7 shrink-0 cursor-pointer items-center gap-2 self-start rounded-row px-1.5 text-label text-muted-foreground hover:bg-fill hover:text-foreground focus-visible:focus-ring"
              >
                <ChevronDown aria-hidden className={cx("size-icon-xs shrink-0 transition motion-reduce:transition-none", !listOpen && "-rotate-90")} />
                {listOpen ? "Hide steps" : `All ${plan.length} steps`}
              </button>
              {listOpen && <Steps plan={plan} working={working} />}
            </>
          )}
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}
