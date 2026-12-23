import type { ReactNode, Ref } from "react";

import { compact, recordOf, type RecordPart } from "../../../shared/a2ui/record";
import type { WidgetAnswer } from "../../../shared/a2ui/use-answer";
import type { WidgetView } from "../../../shared/a2ui/use-surface";
import { A2UI_WORDS as W, sentAt } from "../../../shared/words";
import { Button } from "../components/button";
import { cx } from "../components/cx";
import { ErrorLine } from "../components/error-line";
import { ROW } from "../components/thread/activity-row";
import { CheckCircle, ExclamationMarkCircle, QuestionMarkCircle, Spinner } from "../icons";

/** A value this long, or of more than one line, goes under its label. */
const isLong = (value: string) => value.length > 32 || value.includes("\n");

type Answered = { ref: Ref<HTMLDivElement>; answer: WidgetAnswer; onRetry?: () => void; onEdit?: () => void };

export function AnswerRecord({ view, render, ...answered }: Answered & { view: WidgetView; render: (id: string) => ReactNode }) {
  const { parts, ...words } = recordOf(view, answered.answer);
  return <AnsweredCard {...answered} {...words} parts={parts.filter((part) => answered.answer.known || "node" in part)} narrow={compact(view)} render={render} />;
}

/** A widget or drawing once it's answered or skipped: what was answered, for good. It stands from the press on, so nothing moves once it arrives. */
export function AnsweredCard({ ref, title, pressed, parts: shown, narrow, answer, render, onRetry, onEdit }: Answered & {
  title: string;
  pressed?: string;
  parts: RecordPart[];
  narrow: boolean;
  render?: (id: string) => ReactNode;
}) {
  const { state } = answer;
  const skipped = answer.kind === "skipped";
  const icon = "mt-0.5 size-4 shrink-0";
  const mark = state === "sending" ? <Spinner aria-hidden className={cx(icon, "text-muted-foreground motion-safe:animate-row-spin")} />
    : state === "failed" ? <ExclamationMarkCircle aria-hidden className={cx(icon, "text-destructive")} />
    : skipped ? <QuestionMarkCircle aria-hidden className={icon} />
    : <CheckCircle aria-hidden className={cx(icon, "text-success")} />;
  const at = sentAt(answer.at);
  const when = state === "sending" ? W.sending : state === "failed" ? W.notSent : skipped ? at : W.answered(at);
  const error = state === "failed" && (
    <ErrorLine wrap error={answer.error} actions={
      <>
        <Button variant="link-blue" size="inline" disabled={!onRetry} onClick={onRetry}>{W.retry}</Button>
        <Button variant="link-blue" size="inline" onClick={onEdit}>{W.edit}</Button>
      </>
    } />
  );
  const group = { ref, tabIndex: -1, role: "group", "aria-label": title || W.group };
  if (skipped) {
    return (
      <div {...group} className="flex min-w-0 flex-col gap-1 outline-none">
        <p className={cx(ROW, "items-start")}>
          {mark}
          <span className="min-w-0 wrap-anywhere">{W.skipped}{title && <>: <span className="text-row-object">{title}</span></>}</span>
          <span role="status" className="mt-0.5 shrink-0 text-xs tabular-nums">{when}</span>
        </p>
        {error}
      </div>
    );
  }
  return (
    <div {...group} className={cx("flex w-full min-w-0 flex-col gap-2 rounded-settings border border-divider px-4 py-3 text-sm outline-none", narrow && "max-w-card-narrow")}>
      <div className="flex items-start gap-2">
        {mark}
        <h3 className="min-w-0 flex-1 font-medium wrap-anywhere">{title || pressed}</h3>
        <p className={cx("mt-0.5 text-end text-xs text-muted-foreground tabular-nums", title && pressed ? "max-w-3/5 wrap-anywhere" : "shrink-0")}>
          {title && pressed && <><span className="text-foreground">{pressed}</span> · </>}
          <span role="status" className="whitespace-nowrap">{when}</span>
        </p>
      </div>
      {shown.length > 0 && (
        <div className="flex min-w-0 flex-col gap-2 ps-6">
          {shown.map((part, index) => "node" in part ? <div key={index} className="min-w-0">{render?.(part.node)}</div>
            : "heading" in part ? <h4 key={index} className="font-medium wrap-anywhere">{part.heading}</h4>
            : (
              <dl key={index} className="flex max-w-card-narrow flex-col gap-1">
                {part.rows.map(({ label, value }, row) => (
                  <div key={row} className={cx("flex min-w-0", isLong(value) ? "flex-col" : "items-baseline justify-between gap-6")}>
                    <dt className="min-w-0 text-muted-foreground wrap-anywhere">{label}</dt>
                    <dd className={cx("tabular-nums whitespace-pre-wrap wrap-anywhere", isLong(value) ? "min-w-0" : "max-w-2/3 shrink-0 text-end")}>{value}</dd>
                  </div>
                ))}
              </dl>
            ))}
        </div>
      )}
      {error}
    </div>
  );
}
