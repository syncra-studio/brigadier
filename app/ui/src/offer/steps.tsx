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

/** `main`: the step it is at, whose code and button are on the card's own row. */
export function Steps({ steps, main, disabled, onOpen }: { steps: OfferStep[]; main?: OfferStep; disabled: boolean; onOpen: (open: Open) => void }) {
  if (!steps.length) return null;
  return (
    <ul className="flex min-w-0 flex-col gap-1.5 text-label">
      {steps.map((step) => (
        <li key={step.id} data-state={step.state} className="flex min-w-0 gap-2">
          <span className="flex h-lh w-4 shrink-0 items-center justify-center text-muted-foreground svg:size-icon-sm">
            <Mark state={step.state} />
          </span>
          <Step step={step} main={step === main} disabled={disabled} onOpen={onOpen} />
        </li>
      ))}
    </ul>
  );
}

/** A one-time code to type where its step leads. */
export const Code = ({ code }: { code: string }) => (
  <span className="flex h-control-xs shrink-0 items-center gap-0.5 rounded-capsule bg-fill ps-2.5 pe-0.5 text-foreground">
    <code className="font-mono text-xs tracking-wide select-all">{code}</code>
    <CopyButton size="icon-xs" text={code} tooltip={W.copyCode} copiedTooltip={W.copied} />
  </span>
);

function Mark({ state }: { state: OfferStep["state"] }) {
  if (state === "running") return <Spinner aria-hidden className="animate-spin" />;
  if (state === "done") return <Check aria-label="Done" className="text-success" />;
  if (state === "failed") return <X aria-label="Failed" className="text-destructive" />;
  return <StateDot tone={state === "waiting" ? "needs" : "off"} />;
}

function Step({ step, main, disabled, onOpen }: { step: OfferStep; main: boolean; disabled: boolean; onOpen: (open: Open) => void }) {
  if (step.state === "running" && step.progress != null)
    return <ProgressLine title={step.label} done={step.progress} total={1} meta={`${Math.round(step.progress * 100)}%`} description={step.detail} className="flex-1" />;
  const { code, open } = step;
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
      <span className={cx("min-w-0 break-words", step.state === "running" && "shimmer", (step.state === "todo" || step.state === "done") && "text-muted-foreground")}>{step.label}</span>
      {step.state === "failed" ? <ErrorLine error={step.detail} className="break-words" /> : step.detail && <p className="text-xs break-words text-quiet-foreground">{step.detail}</p>}
      {step.state === "waiting" && !main && (code || open) && (
        <div className="flex flex-wrap items-center gap-2 pt-1.5">
          {code && <Code code={code} />}
          {open && (
            <Button variant="secondary" size="xs" disabled={disabled} onClick={() => onOpen(open)}>
              {open.label}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
