// What is still missing before a card's feature works: each step's state, and what the user does for one that waits on them.
import type { OfferStep } from "../../../shared/offer";
import { OFFER_WORDS as W } from "../../../shared/offer-state";
import { Button } from "../components/button";
import { CopyButton } from "../components/copy-button";
import { cx } from "../components/cx";
import { ErrorLine } from "../components/error-line";
import { ProgressLine } from "../components/progress-line";
import { StateDot } from "../components/state-dot";
import { Check, Spinner, X } from "../icons";

type Open = NonNullable<OfferStep["open"]>;

/** `main`: the step whose Open button is the card's main one, in its foot. */
export function Steps({ steps, main, disabled, onOpen }: { steps: OfferStep[]; main?: OfferStep; disabled: boolean; onOpen: (open: Open) => void }) {
  if (!steps.length) return null;
  return (
    <ul className="flex min-w-0 flex-col gap-2 text-label">
      {steps.map((step) => (
        <li key={step.id} data-state={step.state} className="flex min-w-0 gap-2">
          <span className="flex h-lh w-4 shrink-0 items-center justify-center text-muted-foreground svg:size-icon-sm">
            <Mark state={step.state} />
          </span>
          <Step step={step} open={step === main ? null : step.open} disabled={disabled} onOpen={onOpen} />
        </li>
      ))}
    </ul>
  );
}

/** A card's only step, on the line under the card's title: what it is at, never the title again. */
export function StepNow({ step, title }: { step: OfferStep; title: string }) {
  if (step.state === "running" && step.progress != null) return <Step step={step} open={null} disabled onOpen={() => {}} />;
  const words = step.detail || (step.label === title ? null : step.label);
  return (
    <span className="flex min-w-0 flex-col items-start gap-1.5">
      <span className={cx(step.state === "running" && "shimmer")}>{words ?? (step.state === "running" ? W.working : W.waiting)}</span>
      {step.state === "waiting" && step.code && <Code code={step.code} />}
    </span>
  );
}

const Code = ({ code }: { code: string }) => (
  <span className="flex h-control-sm items-center gap-1 rounded-capsule bg-fill ps-3 pe-1 text-foreground">
    <code className="font-mono text-sm tracking-wide select-all">{code}</code>
    <CopyButton text={code} tooltip={W.copyCode} copiedTooltip={W.copied} />
  </span>
);

function Mark({ state }: { state: OfferStep["state"] }) {
  if (state === "running") return <Spinner aria-hidden className="animate-spin" />;
  if (state === "done") return <Check aria-label="Done" className="text-success" />;
  if (state === "failed") return <X aria-label="Failed" className="text-destructive" />;
  return <StateDot tone={state === "waiting" ? "needs" : "off"} />;
}

function Step({ step, open, disabled, onOpen }: { step: OfferStep; open: OfferStep["open"]; disabled: boolean; onOpen: (open: Open) => void }) {
  if (step.state === "running" && step.progress != null)
    return <ProgressLine title={step.label} done={step.progress} total={1} meta={`${Math.round(step.progress * 100)}%`} description={step.detail} className="flex-1" />;
  const waits = step.state === "waiting";
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
      <span className={cx("min-w-0 break-words", step.state === "running" && "shimmer", (step.state === "todo" || step.state === "done") && "text-muted-foreground")}>{step.label}</span>
      {step.state === "failed" ? <ErrorLine error={step.detail} className="break-words" /> : step.detail && <p className="text-xs break-words text-quiet-foreground">{step.detail}</p>}
      {waits && (step.code || open) && (
        <div className="flex flex-wrap items-center gap-2 pt-1.5">
          {step.code && <Code code={step.code} />}
          {open && (
            <Button variant="secondary" size="sm" disabled={disabled} onClick={() => onOpen(open)}>
              {open.label}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
