import { type ReactNode, useState } from "react";

import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../components/collapsible";
import { cx } from "../components/cx";
import { ROW_FILL } from "../components/nav";
import { CheckCircle, ChevronDown, Spinner, Warning, X } from "../icons";
import { PLAN_TITLE, planSaid } from "../../../shared/rows";

export type Step = { text: string; status: string };

/** A step still to do: the done check's ring, empty. */
const Ring = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden>
    <circle cx={12} cy={12} r={9} />
  </svg>
);

/** A step's mark by its status, as Rust gives it (pen ZaIZ3): done a green ringed check, under way a spinner (spinning
 *  only while its agent works), given up or failed theirs, else an empty ring. */
const mark = (status: string, working: boolean): ReactNode =>
  ({
    completed: <CheckCircle className="text-success" />,
    in_progress: <Spinner className={cx(working && "animate-spin motion-reduce:animate-none")} />,
    cancelled: <X />,
    failed: <Warning className="text-warning" />,
  })[status] ?? <Ring />;

/** A step whole, however long: its mark on the first line, its words wrapping under themselves. Under way it's bold
 *  and white, done plain, still to do or given up muted. */
function StepRow({ step, working }: { step: Step; working: boolean }) {
  return (
    <li
      className={cx(
        "flex min-w-0 items-start gap-2 py-1 text-label",
        step.status === "in_progress" ? "font-semibold text-foreground" : step.status === "completed" ? "text-foreground" : "text-muted-foreground",
      )}
    >
      <span aria-hidden className="flex h-4.5 shrink-0 items-center justify-center svg:size-4">{mark(step.status, working)}</span>
      <span className="min-w-0 flex-1 wrap-anywhere">
        <span className="sr-only">{planSaid(step.status)}</span>
        {step.text}
      </span>
    </li>
  );
}

/** Plans folded by hand, by session: hiding the summary unmounts it, and it comes back as it was left. */
const planFolds = new Map<string, boolean>();

/**
 * The agent's own to-do list as its CLI last wrote it (Claude Code's TodoWrite, OpenCode's todowrite, Codex's
 * update_plan), its own card under the summary (pen ZaIZ3): open, every step in order, and "3 of 5", the steps done
 * and the one under way of all but the cancelled.
 */
export function Plan({ owner, plan, working }: { owner: string; plan: readonly Step[]; working: boolean }) {
  const [open, setOpen] = useState(() => planFolds.get(owner) ?? true);
  const total = plan.filter((step) => step.status !== "cancelled").length;
  const at = plan.filter((step) => step.status === "completed" || step.status === "in_progress").length;
  return (
    <Collapsible open={open} onOpenChange={(next) => (planFolds.set(owner, next), setOpen(next))} className="flex min-h-0 flex-col">
      <CollapsibleTrigger className={cx("-mx-2 flex h-7 shrink-0 cursor-pointer items-center gap-2 px-2 text-label font-medium text-foreground", ROW_FILL)}>
        <ChevronDown aria-hidden className={cx("size-icon-xs shrink-0 text-muted-foreground transition motion-reduce:transition-none", !open && "-rotate-90")} />
        <span className="min-w-0 flex-1 truncate text-start">{PLAN_TITLE}</span>
        <span className="shrink-0 font-normal text-muted-foreground tabular-nums">{`${at} of ${total}`}</span>
      </CollapsibleTrigger>
      <CollapsibleContent className="flex min-h-0 flex-col data-starting-style:*:shrink-0">
        {/* Under the title, past the chevron (pen ZaIZ3). */}
        <ul className="-me-2.5 flex min-h-0 flex-col overflow-y-auto pt-2 ps-5 pe-2.5 scroll-gutter">
          {plan.map((step, index) => (
            <StepRow key={index} step={step} working={working} />
          ))}
        </ul>
      </CollapsibleContent>
    </Collapsible>
  );
}
