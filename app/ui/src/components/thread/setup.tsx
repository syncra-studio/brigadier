import { Branch, Check, Spinner, X } from "../../icons";
import type { Setup } from "../../thread/item";
import { useKept } from "../../thread/kept";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../collapsible";
import { cx } from "../cx";
import { ErrorLine } from "../error-line";
import { Chevron, DETAIL, ROW, TOGGLE, Words } from "./activity-row";
import { SETUP_TITLES as TITLES, setupStepError, setupStepWords as words } from "../../../../shared/words";

const ICONS = { running: Spinner, done: Check, failed: X };

/**
 * Its steps open while it runs and when it fails, one line once done; it sits under its message, so nothing above moves [D77].
 * `whole`: the session's start, its agent's step included (`launching`), runs it; else its worktree step's own state does, so a
 * later step starting never turns "Created" back into "Starting" nor opens it again [D85].
 */
export function SetupRow({ keep, setup, whole }: { keep: string; setup: Setup; whole?: boolean }) {
  const phase = setup.state === "failed" ? "failed" : whole ? setup.state : (setup.steps.find((step) => step.kind === "worktree")?.state ?? setup.state);
  // The background script ends after the start: its failure opens the row once more.
  const late = setup.steps.some((step) => step.kind === "background" && step.state === "failed");
  return <Card key={late ? `${phase}:background` : phase} keep={late ? `${keep}:background` : keep} setup={setup} phase={phase} late={late} />;
}

/**
 * While the session's agent is on its way and Rust has no word of its launch yet, its step shows starting under the
 * worktree, so the start reads in its order and its row runs on till the agent is up.
 */
export function launching(setup: Setup, cli: string | null): Setup {
  if (setup.state === "failed" || setup.steps.some((step) => step.kind === "cli" || (step.kind !== "background" && !(step.kind === "build" && step.beside) && step.state !== "done"))) return setup;
  return { ...setup, state: "running", steps: [...setup.steps, { kind: "cli", state: "running", cli, error: null }] };
}

function Card({ keep, setup, phase, late }: { keep: string; setup: Setup; phase: Setup["state"]; late: boolean }) {
  const [open, setOpen] = useKept(`${keep}:${phase}`, phase !== "done" || late);
  return (
    <Collapsible open={open} onOpenChange={setOpen} className="flex min-w-0 flex-col" data-slot="setup-line" data-state={setup.state}>
      <CollapsibleTrigger className={cx(ROW, TOGGLE)}>
        <Branch className="size-4 shrink-0" />
        {/* Only the step under way shimmers, so the title never reads as a second one running. */}
        <Words verb={TITLES[phase]} />
        <Chevron />
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className={DETAIL} data-slot="setup-steps">
          {setup.steps.map((step) => {
            const Icon = ICONS[step.state];
            const error = setupStepError(step);
            return (
              <div key={step.kind} data-step={step.kind} data-state={step.state} className="flex min-w-0 flex-col">
                <span className={ROW}>
                  <Icon className={cx("size-4 shrink-0", step.state === "running" && "animate-spin")} />
                  <span className={cx("min-w-0 truncate", step.state === "failed" && "text-destructive", step.state === "running" && "shimmer")}>{words(step)}</span>
                </span>
                <ErrorLine error={error} size="sm" className="ps-6 break-words" />
              </div>
            );
          })}
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}
