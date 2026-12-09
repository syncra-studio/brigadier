// What the mockup tab offers to choose [new flow]: the steps it goes through, and a variant's buttons.
import { Button } from "../components/button";
import { ConfirmDialog } from "../components/confirm-dialog";
import { cx } from "../components/cx";
import { ArrowRotateCw, Check, ChevronRight } from "../icons";
import { drawn, listed, type Mockup, STEPS, stepOf, type Variant } from "../../../shared/mockup";

/** What a direction's buttons ask [new flow]: a new style or new colours for it; for the round, a surprise or none of these.
 *  Go with this is Use on a direction: Rust draws its whole flow next. */
export type How = "style" | "colours" | "surprise" | "none";

/** The steps for its kind, and the one it is in. */
export function stepsOf(mockup: Mockup) {
  const steps = STEPS[mockup.kind ?? "app"];
  return { steps, at: Math.max(0, steps.findIndex((s) => s.step === stepOf(mockup))) };
}

/** The steps, the one it is in current: Build once picked, every one ticked once built. */
export function Steps({ mockup }: { mockup: Mockup }) {
  const { steps, at } = stepsOf(mockup);
  const done = mockup.status.kind === "built";
  return (
    <ol aria-label="Steps" className="flex shrink-0 items-center gap-1 rounded-capsule bg-popover p-0.5 text-xs shadow-mockup-control">
      {steps.map((s, i) => (
        <li key={s.step} title={s.line} aria-current={i === at ? "step" : undefined} className="flex items-center gap-1">
          {i > 0 && <ChevronRight className="size-icon-xs text-faint-foreground" />}
          <span className={cx("flex items-center gap-1.5 rounded-capsule px-2 py-0.5", i === at ? "bg-fill text-foreground" : "text-faint-foreground")}>
            {i < at || done ? <Check className="size-icon-xs" /> : <span className="tabular-nums">{i + 1}</span>}
            {s.name}
          </span>
        </li>
      ))}
    </ol>
  );
}

/** A variant's buttons, under its card and under it open large: Go with this, More like this, New style and New colours for
 *  a direction; Build and More like this for the app's own look. More like waits for the round to be all in; with no worker to
 *  redraw, Build alone. */
export function VariantActions({ letter, direction, sending, redraw, allIn, onUse, onAsk }: { letter: string; direction: boolean; sending: boolean; redraw: boolean; allIn: boolean; onUse: () => void; onAsk: (how?: How) => void }) {
  const more = redraw && (
    <Button size="xs" variant="soft" disabled={sending || !allIn} onClick={() => onAsk()}>
      <ArrowRotateCw />
      More like this
    </Button>
  );
  if (!direction) {
    return (
      <>
        <Button size="xs" onClick={onUse}>
          <Check />
          Build {letter}
        </Button>
        {more}
      </>
    );
  }
  return (
    <>
      <Button size="xs" disabled={sending} onClick={onUse}>
        Go with this
      </Button>
      {more}
      <Button size="xs" variant="soft" disabled={sending} onClick={() => onAsk("style")}>
        New style
      </Button>
      <Button size="xs" variant="soft" disabled={sending} onClick={() => onAsk("colours")}>
        New colours
      </Button>
    </>
  );
}

/** Use, confirmed: "Build B into the app? A and C are dismissed." [flow 30]; a flow builds every screen of the direction it
 *  went with, nothing else dismissed. */
export function UseConfirm({ pick, flow, variants, stopped, unsent, onClose, onUse }: { pick: string | null; flow: string | null; variants: readonly Variant[]; stopped: boolean; unsent: number; onClose: () => void; onUse: () => void }) {
  const others = pick && !flow ? variants.filter((v) => v.letter !== pick && drawn(v) && !v.dismissed).map((v) => v.letter) : [];
  return (
    <ConfirmDialog
      open={Boolean(pick)}
      onOpenChange={(open) => !open && onClose()}
      title={pick ? `Build ${flow ?? pick} into the app?` : null}
      description={[
        flow ? "Every screen of its flow is built." : "",
        others.length ? `${listed(others)} ${others.length === 1 ? "is" : "are"} dismissed.` : "",
        stopped ? "Your session builds it, as its worker was stopped." : "",
        unsent ? `${unsent === 1 ? "1 unsent note goes" : `${unsent} unsent notes go`} with it.` : "",
      ].filter(Boolean).join(" ") || null}
      confirm={pick ? `Build ${flow ?? pick}` : ""}
      onConfirm={onUse}
    />
  );
}
