import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { cx } from "../components/cx";
import { CheckCircle, PauseCircle, Spinner, Warning, X } from "../icons";
import { Tasks } from "../icons/tab";
import { PLAN_DONE, PLAN_ENDED, PLAN_TITLE, planSaid } from "../../../shared/rows";
import { SCROLLS, Turn, useCardOpen } from "./card-faces";

type Step = { text: string; status: string };

/** A step's mark by its status, as Rust gives it (pen ZaIZ3): done a green ringed check, popping in while `fresh`,
 *  under way a spinner, or paused once its agent stops, given up or failed theirs, else the check's empty ring. */
function StepMark({ status, working, fresh }: { status: string; working: boolean; fresh?: boolean }) {
  if (status === "completed") return <CheckCircle className={cx("text-success", fresh && "animate-copied-in motion-reduce:animate-none")} />;
  if (status === "in_progress") return working ? <Spinner className="animate-spin motion-reduce:animate-none" /> : <PauseCircle className="text-muted-foreground" />;
  if (status === "failed") return <Warning className="text-warning" />;
  if (status === "cancelled") return <X />;
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden>
      <circle cx={12} cy={12} r={9} />
    </svg>
  );
}

/** The slim line under the plan's words: a part for each step, green once done. */
const Progress = ({ steps }: { steps: readonly Step[] }) => (
  <span aria-hidden className="flex min-w-0 flex-1 gap-0.75">
    {steps.map(({ status }, index) => (
      <span key={index} className="h-0.75 min-w-0 flex-1 overflow-hidden rounded-capsule bg-fill-hover">
        <span
          className={cx(
            "block h-full rounded-capsule transition-width motion-reduce:transition-none",
            status === "completed" ? "bg-success" : status === "failed" ? "bg-warning" : "bg-progress",
            PLAN_ENDED.has(status) ? "w-full" : status === "in_progress" ? "w-1/2" : "w-0",
          )}
        />
      </span>
    ))}
  </span>
);

/** How long a step just done keeps its check in the plan's line, before the next one takes it. */
const TICK = 1100;

/**
 * The agent's own to-do list as its CLI last wrote it (Claude Code's TodoWrite, OpenCode's todowrite, Codex's
 * update_plan), at the summary card's foot: the step under way and how far it is, "3 of 5" of all but the cancelled;
 * opened, every step in order.
 */
export function Plan({ plan, working }: { plan: readonly Step[]; working: boolean }) {
  const { open, toggle } = useCardOpen("plan");
  const counted = plan.filter((step) => step.status !== "cancelled");
  const reached = counted.filter((step) => step.status === "in_progress" || PLAN_ENDED.has(step.status)).length;
  const done = plan.every((step) => PLAN_ENDED.has(step.status));
  const completed = plan.filter((step) => step.status === "completed").length;
  const [seen, setSeen] = useState(completed);
  const [ticked, setTicked] = useState<number | null>(null);
  if (completed !== seen) {
    setSeen(completed);
    setTicked(completed > seen ? plan.findLastIndex((step) => step.status === "completed") : null);
  }
  useEffect(() => {
    if (ticked === null) return;
    const timer = setTimeout(() => setTicked(null), TICK);
    return () => clearTimeout(timer);
  }, [ticked]);
  const line = open ? undefined : ((ticked !== null && plan[ticked]) || plan.find((step) => step.status === "in_progress"));
  const words = line ? line.text : done ? PLAN_DONE : PLAN_TITLE;
  return (
    <>
      <button
        type="button"
        aria-expanded={open}
        aria-label={`${PLAN_TITLE}, ${reached} of ${counted.length}${line ? `, ${line.text}` : ""}`}
        onClick={toggle}
        className="group/row flex w-full shrink-0 cursor-pointer flex-col gap-0.5 rounded-row px-2 py-1.5 text-start hover:bg-fill focus-visible:focus-ring"
      >
        <span className="flex h-5 w-full min-w-0 items-center gap-2 text-label">
          <span aria-hidden className="flex w-5 shrink-0 items-center justify-center svg:size-4">
            {line ? <StepMark status={line.status} working={working} fresh={ticked !== null} /> : done ? <CheckCircle className="text-success" /> : <Tasks className="text-muted-foreground" />}
          </span>
          <span key={words} title={line?.text} className="min-w-0 flex-1 animate-fade-in truncate font-medium text-foreground motion-reduce:animate-none">
            {words}
          </span>
          <Turn open={open} />
        </span>
        <span className="flex w-full items-center gap-3 ps-7 text-label text-muted-foreground tabular-nums">
          <Progress steps={counted} />
          <span className="shrink-0">
            {reached} of {counted.length}
          </span>
        </span>
      </button>
      <div inert={!open} className="min-h-0 fold-motion">
        <div className="flex min-h-0 flex-col overflow-hidden">
          <Steps steps={plan} working={working} />
        </div>
      </div>
    </>
  );
}

/** How much of what's above the last finished step shows, fading, so it's plain there is more. */
const PEEK = 14;
/** How far from its place a list scrolled by hand counts as gone elsewhere. */
const AWAY = 24;

/**
 * Every step, scrolling in its own few lines. It opens already at the step under way, the last finished one above it,
 * and follows the work from there unless the user has scrolled elsewhere.
 */
function Steps({ steps, working }: { steps: readonly Step[]; working: boolean }) {
  const view = useRef<HTMLUListElement>(null);
  const hand = useRef(false);
  const away = useRef(false);
  const under = steps.findIndex((step) => step.status === "in_progress");
  const next = under < 0 ? steps.findIndex((step) => !PLAN_ENDED.has(step.status)) : under;
  const now = useRef(next);
  const place = () => {
    const list = view.current!;
    if (now.current < 0) return list.scrollHeight;
    return now.current < 2 ? 0 : (list.children[now.current - 1] as HTMLElement).offsetTop - PEEK;
  };
  // In its place as it opens, and again where the card is moved between the page and its popover, which scrolls it back
  // to its top; folded away, the hand's scroll is forgotten.
  useLayoutEffect(() => {
    const list = view.current!;
    const observer = new ResizeObserver(() => {
      if (list.clientHeight === 0) hand.current = away.current = false;
      else if (!away.current) list.scrollTop = place();
    });
    observer.observe(list);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (now.current === next) return;
    now.current = next;
    if (away.current) return;
    hand.current = false;
    view.current!.scrollTo({ top: place(), behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  }, [next]);
  const byHand = () => void (hand.current = true);
  return (
    <ul
      ref={view}
      aria-label="Steps"
      onWheel={byHand}
      onTouchMove={byHand}
      onKeyDown={byHand}
      onScroll={({ currentTarget: list }) => {
        if (hand.current) away.current = Math.abs(list.scrollTop - Math.max(0, Math.min(place(), list.scrollHeight - list.clientHeight))) > AWAY;
      }}
      className={cx("relative max-h-58 rounded-row px-2 focus-visible:focus-ring", SCROLLS)}
    >
      {steps.map((step, index) => (
        <li
          key={index}
          className={cx(
            "flex min-w-0 items-start gap-2 py-1 text-label",
            step.status === "in_progress" ? "font-medium text-foreground" : step.status === "completed" ? "text-foreground" : "text-muted-foreground",
          )}
        >
          <span aria-hidden className="flex h-4.5 w-5 shrink-0 items-center justify-center svg:size-4">
            <StepMark status={step.status} working={working} />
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
