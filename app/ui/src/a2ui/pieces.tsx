import { type KeyboardEvent, type ReactNode, useState } from "react";

import { WIDGET_WORDS as W } from "../../../shared/a2ui/words";
import { A2UI_WORDS } from "../../../shared/words";
import { Button } from "../components/button";
import { cx } from "../components/cx";
import { ImagePreview } from "../components/image-viewer";
import { ArrowLeft, ArrowRight, CheckCircle, ExclamationMarkCircle, Info, Warning } from "../icons";

/** Facts read across: names in one column, values right beside them. */
export const Facts = ({ label, items }: { label?: string; items: readonly { label: string; value: string; code: boolean }[] }) => (
  <table aria-label={label || undefined} className="w-full border-collapse text-sm">
    <tbody>
      {items.map((item, index) => (
        <tr key={index} className="align-top">
          <th scope="row" className="max-w-40 py-1 pe-8 text-start font-normal wrap-break-word text-muted-foreground">{item.label}</th>
          <td className="w-full py-1 wrap-anywhere text-chat-foreground tabular-nums">
            {item.code ? <code className="rounded-sm bg-code-card px-1.5 py-px font-mono text-code-inline">{item.value}</code> : item.value}
          </td>
        </tr>
      ))}
    </tbody>
  </table>
);

export type Moment = { title: string; detail: string; time: string; when: "done" | "current" | "upcoming" };
const MARK = "flex size-4 shrink-0 items-center justify-center";

export const Moments = ({ moments }: { moments: readonly Moment[] }) => (
  <ol className="flex min-w-0 flex-col text-sm">
    {moments.map(({ title, detail, time, when }, at) => (
      <li key={at} aria-current={when === "current" ? "step" : undefined} className="flex min-w-0 gap-3">
        <span className="flex w-4 shrink-0 flex-col items-center gap-1 pt-0.5">
          {when === "done" ? <CheckCircle role="img" aria-label={W.done} className="size-4 shrink-0 text-success" />
            : when === "current" ? <span role="img" aria-label={W.current} className={MARK}><span className="size-2 rounded-full bg-toggle-on ring-4 ring-picked" /></span>
            : <span role="img" aria-label={W.upcoming} className={MARK}><span className="size-2.5 rounded-full border border-timeline-past" /></span>}
          {at < moments.length - 1 && <span aria-hidden className={cx("w-px flex-1", when === "done" ? "bg-scrim" : "bg-divider")} />}
        </span>
        <div className={cx("min-w-0 flex-1", at < moments.length - 1 && "pb-4")}>
          <p className={cx("wrap-anywhere", when === "upcoming" ? "text-muted-foreground" : "text-chat-foreground", when === "current" && "font-medium")}>{title}</p>
          {detail && <p className="text-xs wrap-anywhere text-muted-foreground">{detail}</p>}
        </div>
        {time && <span className="max-w-2/5 shrink-0 text-end text-xs leading-5 wrap-anywhere text-muted-foreground tabular-nums">{time}</span>}
      </li>
    ))}
  </ol>
);

/** One line, its icon the only colour. */
export function AlertLine({ level, title, text, announce, link }: {
  level: "info" | "success" | "warning" | "error"; title: string; text: string; announce?: boolean; link?: ReactNode;
}) {
  const icon = "mt-0.5 size-4 shrink-0";
  return (
    <div role={announce || level === "error" ? "alert" : undefined} className="flex items-start gap-3 text-sm text-foreground">
      {level === "error" ? <ExclamationMarkCircle role="img" aria-label={W.error} className={cx(icon, "text-destructive")} />
        : level === "warning" ? <Warning role="img" aria-label={W.warning} className={cx(icon, "text-warning")} />
        : level === "success" ? <CheckCircle aria-hidden className={cx(icon, "text-success")} />
        : <Info aria-hidden className={cx(icon, "text-muted-foreground")} />}
      <p className="min-w-0 whitespace-pre-wrap wrap-anywhere">
        {title && <span className="font-medium">{title}{text && " "}</span>}{text}{link}
      </p>
    </div>
  );
}

/** A step's picture, every one the same shape, so the words under it never move. */
function StepPicture({ owner, attachment, name }: { owner: string; attachment: string; name: string }) {
  const [broken, setBroken] = useState(false);
  if (broken) return <p className="flex aspect-2/1 w-full items-center justify-center rounded-image bg-fill text-sm text-muted-foreground">{A2UI_WORDS.unavailableImage(name)}</p>;
  const url = `/a2ui-image/${encodeURIComponent(owner)}/${attachment}`;
  return (
    <ImagePreview name={name} url={url}>
      <button type="button" aria-label={`Open image: ${name}`} className="block aspect-2/1 w-full cursor-zoom-in overflow-hidden rounded-image bg-fill focus-visible:focus-ring">
        <img src={url} alt="" onError={() => setBroken(true)} className="size-full animate-fade-in object-cover motion-reduce:animate-none" />
      </button>
    </ImagePreview>
  );
}

export type Step = { title: string; picture?: { attachment: string; name: string }; words: ReactNode };

/** One picture, a heading and a few lines that change in place. Every step's words hold their room, so the arrows never move. */
export function Steps({ label, owner, steps }: { label: string; owner?: string; steps: readonly Step[] }) {
  const [chosen, choose] = useState(0);
  const at = Math.min(chosen, steps.length - 1);
  const step = steps[at];
  if (!step) return null;
  const go = (by: number) => choose(Math.max(0, Math.min(steps.length - 1, at + by)));
  const keys = (event: KeyboardEvent) => {
    const by = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
    if (by && !(event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement)) event.preventDefault(), go(by);
  };
  return (
    <section aria-label={label || W.steps} aria-roledescription="carousel" onKeyDown={keys} className="flex w-full min-w-0 flex-col gap-3">
      {step.picture && owner && <StepPicture key={step.picture.attachment} owner={owner} attachment={step.picture.attachment} name={step.picture.name || step.title} />}
      <div className="flex items-center justify-between gap-4">
        <h3 aria-live="polite" className="min-w-0 text-chat-h3 font-semibold wrap-anywhere text-chat-foreground">{step.title}</h3>
        <div className="flex shrink-0 items-center gap-1">
          <Button variant="ghost" size="icon-md" aria-label={W.previous} disabled={at === 0} onClick={() => go(-1)}><ArrowLeft /></Button>
          <span className="min-w-9 text-center text-label text-muted-foreground tabular-nums">{at + 1} / {steps.length}</span>
          <Button variant="ghost" size="icon-md" aria-label={W.next} disabled={at === steps.length - 1} onClick={() => go(1)}><ArrowRight /></Button>
        </div>
      </div>
      <div className="-mt-1.5 grid">
        {steps.map((each, index) => (
          <div key={index} inert={index !== at} className={cx("col-start-1 row-start-1 flex min-w-0 flex-col gap-1.5", index !== at && "invisible")}>{each.words}</div>
        ))}
      </div>
    </section>
  );
}
