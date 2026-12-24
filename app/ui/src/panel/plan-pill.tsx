import { planStep } from "../../../shared/rows";
import { Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip";
import { useSession } from "../mockup/board";
import { useMark } from "../session/turn";
import { showSummary, useCardToggle } from "../shell/summary-pane";
import type { Row } from "../daemon";
import { openPlan, Ring } from "./plan";

/**
 * How far the agent is in its plan, over the thread's end while it works and the summary, which has the plan, is
 * hidden. Not in the minichat, whose summary is behind its canvas. It stands in the room the thread keeps under its
 * last row, so it moves and covers no text there.
 */
export function PlanPill({ owner, row }: { owner: string; row: Row }) {
  const working = useMark(row, true) === "working";
  const { shown } = useCardToggle(owner);
  const minichat = useSession() !== "";
  const step = planStep(row.plan ?? []);
  if (!working || shown || minichat || !step) return null;
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-1 z-20 mx-auto flex w-full max-w-reading px-6">
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              onClick={() => {
                openPlan(owner);
                showSummary(owner);
              }}
              className="pointer-events-auto flex h-control-sm cursor-pointer items-center gap-1.5 rounded-capsule border border-border ground-fill ps-1 pe-2.5 text-xs text-muted-foreground tabular-nums transition-colors hover:text-foreground focus-visible:focus-ring motion-safe:animate-fade-in"
            />
          }
        >
          <span aria-hidden className="flex size-5 shrink-0"><Ring done={step.done} of={step.of} working /></span>
          {step.words}
          <span className="sr-only">: {step.text}. Show the plan</span>
        </TooltipTrigger>
        <TooltipContent align="start"><span className="line-clamp-6 text-start wrap-anywhere">{step.text}</span></TooltipContent>
      </Tooltip>
    </div>
  );
}
