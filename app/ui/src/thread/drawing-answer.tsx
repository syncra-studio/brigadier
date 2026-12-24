import type { Ref } from "react";

import { DRAW_WORDS as D } from "../../../shared/draw";
import type { DrawAnswer } from "../../../shared/draw-answer";
import { sentAt } from "../../../shared/words";
import { Button } from "../components/button";
import { cx } from "../components/cx";
import { ErrorLine } from "../components/error-line";
import { ROW } from "../components/thread/activity-row";
import { CheckCircle, ExclamationMarkCircle, QuestionMarkCircle, Spinner } from "../icons";

/** A value this long, or of more than one line, goes under its label. */
const isLong = (value: string) => value.length > 32 || value.includes("\n");

/** A drawing once it's answered or skipped: what was answered, for good. It stands from the press on, so nothing moves once it arrives. */
export function AnsweredCard({ ref, title, rows, answer, onRetry, onEdit }: {
  ref: Ref<HTMLDivElement>;
  title: string;
  rows: { label: string; value: string }[];
  answer: DrawAnswer;
  onRetry?: () => void;
  onEdit?: () => void;
}) {
  const { state } = answer;
  const skipped = answer.kind === "skipped";
  const icon = "mt-0.5 size-4 shrink-0";
  const mark = state === "sending" ? <Spinner aria-hidden className={cx(icon, "text-muted-foreground motion-safe:animate-row-spin")} />
    : state === "failed" ? <ExclamationMarkCircle aria-hidden className={cx(icon, "text-destructive")} />
    : skipped ? <QuestionMarkCircle aria-hidden className={icon} />
    : <CheckCircle aria-hidden className={cx(icon, "text-success")} />;
  const at = sentAt(answer.at);
  const when = state === "sending" ? D.sending : state === "failed" ? D.notSent : skipped ? at : D.answered(at);
  const error = state === "failed" && (
    <ErrorLine wrap error={answer.error} actions={
      <>
        <Button variant="link-blue" size="inline" disabled={!onRetry} onClick={onRetry}>{D.retry}</Button>
        <Button variant="link-blue" size="inline" onClick={onEdit}>{D.edit}</Button>
      </>
    } />
  );
  const group = { ref, tabIndex: -1, role: "group", "aria-label": title };
  if (skipped) {
    return (
      <div {...group} className="flex min-w-0 flex-col gap-1 outline-none">
        <p className={cx(ROW, "items-start")}>
          {mark}
          <span className="min-w-0 wrap-anywhere">{D.skipped}: <span className="text-row-object">{title}</span></span>
          <span role="status" className="mt-0.5 shrink-0 text-xs tabular-nums">{when}</span>
        </p>
        {error}
      </div>
    );
  }
  return (
    <div {...group} className="@container flex w-full min-w-0 flex-col gap-2 rounded-settings border border-divider px-4 py-3 text-sm outline-none">
      <div className="flex items-start gap-2">
        {mark}
        <h3 className="min-w-0 flex-1 font-medium wrap-anywhere">{title}</h3>
        <p className="mt-0.5 shrink-0 text-end text-xs text-muted-foreground tabular-nums">
          <span role="status" className="whitespace-nowrap">{when}</span>
        </p>
      </div>
      {rows.length > 0 && (
        <dl className="grid min-w-0 gap-x-8 gap-y-1 ps-6 @card-narrow:grid-cols-2">
          {rows.map(({ label, value }, row) => (
            <div key={row} className={cx("flex min-w-0", isLong(value) ? "flex-col" : "items-baseline justify-between gap-6")}>
              <dt className="min-w-0 text-muted-foreground wrap-anywhere">{label}</dt>
              <dd className={cx("tabular-nums whitespace-pre-wrap wrap-anywhere", isLong(value) ? "min-w-0" : "max-w-2/3 shrink-0 text-end")}>{value}</dd>
            </div>
          ))}
        </dl>
      )}
      {error}
    </div>
  );
}
