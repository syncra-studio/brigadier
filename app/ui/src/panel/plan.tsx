import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";

import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../components/collapsible";
import { cx } from "../components/cx";
import { ROW_FILL } from "../components/nav";
import { CheckCircle, ChevronDown, PauseCircle, Spinner, Warning, X } from "../icons";
import { PLAN_ENDED, PLAN_TITLE, planSaid } from "../../../shared/rows";

type Step = { text: string; status: string };

/** How much is done, as an arc; in its middle whether the agent is on it (a soft dot) or stopped (two bars). Over, a check or a warning. */
export function Ring({ done, of, working, over }: { done: number; of: number; working: boolean; over?: "done" | "failed" }) {
  if (over === "done") return <CheckCircle className="size-5 text-success motion-safe:animate-glyph-in" />;
  if (over === "failed") return <Warning className="size-5 text-warning motion-safe:animate-glyph-in" />;
  const share = of ? done / of : 0;
  return (
    <svg viewBox="0 0 20 20" fill="none" className="size-5">
      <circle cx={10} cy={10} r={8} strokeWidth={2.5} className="stroke-fill-active" />
      <circle cx={10} cy={10} r={8} strokeWidth={2.5} pathLength={1} strokeDasharray={`${share} 1`} transform="rotate(-90 10 10)" className="stroke-progress motion-safe:transition-all motion-safe:duration-300" />
      {working ? <circle cx={10} cy={10} r={2.5} className="fill-foreground motion-safe:animate-pulse" /> : <path d="M8.25 7.5v5M11.75 7.5v5" strokeWidth={1.75} strokeLinecap="round" className="stroke-muted-foreground" />}
    </svg>
  );
}

function Mark({ status, working }: { status: string; working: boolean }) {
  if (status === "completed") return <CheckCircle className="text-success" />;
  if (status === "in_progress") return working ? <span className="inline-flex motion-safe:animate-row-spin"><Spinner className="text-foreground" /></span> : <PauseCircle className="text-foreground" />;
  if (status === "failed") return <Warning className="text-warning" />;
  if (status === "cancelled") return <X />;
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}><circle cx={12} cy={12} r={9} /></svg>;
}

/** Every step once, in the agent's order. One whose start in the chat is known (`places`, by its words) leads there. */
function Steps({ plan, working, isNew, places, onJump }: { plan: readonly Step[]; working: boolean; isNew: (step: Step) => boolean; places: Places; onJump: (n: number) => void }) {
  const list = useRef<HTMLUListElement>(null);
  const at = plan.findIndex((step) => step.status === "in_progress");
  // The step under way in view, two finished ones above it; left alone while someone is reading the list.
  useLayoutEffect(() => {
    const box = list.current!;
    const row = box.children[Math.max(0, at - 2)] as HTMLElement | undefined;
    if (at >= 0 && row && !box.matches(":hover, :focus-within")) box.scrollTop = row.offsetTop - box.offsetTop;
  }, [at]);
  return (
    <ul ref={list} aria-label="Steps" className="scroll-edge-fade edge-fade-group hide-scrollbar flex max-h-80 min-h-0 flex-col gap-px overflow-y-auto overscroll-contain pt-0.5">
      {plan.map((step, index) => {
        const under = step.status === "in_progress";
        const n = places?.[step.text];
        const words = (
          <>
            <span aria-hidden className="flex h-4.5 w-5 shrink-0 items-center justify-center svg:size-4"><Mark status={step.status} working={working} /></span>
            <span className="min-w-0 flex-1 wrap-anywhere">
              <span className="sr-only">{under && !working ? "Stopped here: " : step.status === "cancelled" ? "Skipped: " : planSaid(step.status)}</span>
              {step.text}
              {step.status === "failed" && <span aria-hidden className="font-normal text-warning"> · didn’t work</span>}
              {step.status === "cancelled" && <span aria-hidden className="text-faint-foreground"> · skipped</span>}
              {under && !working && <span aria-hidden className="font-normal text-muted-foreground"> · stopped here</span>}
              {isNew(step) && <span className="font-normal text-link whitespace-nowrap"> ·&nbsp;new</span>}
            </span>
          </>
        );
        const look = cx("flex w-full min-w-0 items-start gap-2 rounded-row px-2 py-1.25 text-start text-label", under ? "font-medium text-foreground" : "text-muted-foreground");
        return (
          <li key={index} aria-current={under ? "step" : undefined} className="shrink-0">
            {n !== undefined ? (
              <button type="button" title="Show in chat" onClick={() => onJump(n)} className={cx("cursor-pointer hover:bg-fill hover:text-foreground focus-visible:focus-ring", look)}>
                {words}
              </button>
            ) : (
              <div className={look}>{words}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

const some = (count: number, words: string) => count > 0 && `${count} ${words}`;
const joined = (...parts: (string | false)[]) => parts.filter(Boolean).join(", ");

/** Each step's first row in the chat, by the step's words. */
type Places = Readonly<Record<string, number>> | undefined;

/** Lists opened by hand, by session: hiding the summary unmounts them, and they come back as left. */
const opened = new Map<string, boolean>();
/** Its list open the next time the summary shows it, for a press elsewhere. */
export const openPlan = (owner: string) => void opened.set(owner, true);

/** Each session's plan as last drawn, and as it was before its steps changed, until the list is opened and closed. */
const drawn = new Map<string, { plan: readonly Step[]; before: readonly Step[] | null }>();

const lacks = (plan: readonly Step[], other: readonly Step[]) => plan.filter((step) => !other.some((each) => each.text === step.text)).length;

/** What to compare `plan` with: the steps before the agent changed a list it had started on; never another plan's. */
function changedFrom(owner: string, plan: readonly Step[]): readonly Step[] | null {
  const was = drawn.get(owner);
  if (was?.plan === plan) return was.before;
  let before = was?.before ?? null;
  if (was && (lacks(plan, was.plan) || lacks(was.plan, plan))) {
    const same = lacks(was.plan, plan) < was.plan.length && was.plan.some((step) => step.status !== "pending") && !was.plan.every((step) => PLAN_ENDED.has(step.status));
    before = same ? (before ?? was.plan) : null;
  }
  drawn.set(owner, { plan, before });
  return before;
}

/**
 * The agent's list as one line: how far it is, and what it does now. Pressed, the line becomes the list's title and
 * the steps open under it, so no step ever shows twice. Over, it is a quieter line.
 */
export function Plan({ owner, plan, working, places, surface, onJump }: { owner: string; plan: readonly Step[]; working: boolean; places: Places; surface: string; onJump: (n: number) => void }) {
  const [open, setOpen] = useState(() => opened.get(owner) ?? false);
  const show = (next: boolean) => {
    opened.set(owner, next);
    if (!next) drawn.set(owner, { plan, before: null });
    setOpen(next);
  };
  const before = changedFrom(owner, plan);
  const card = useRef<HTMLElement>(null);
  const count = (status: string) => plan.filter((step) => step.status === status).length;
  const done = count("completed");
  const failed = count("failed");
  const skipped = count("cancelled");
  const of = plan.length - skipped;
  const over = plan.every((step) => PLAN_ENDED.has(step.status));
  const under = plan.filter((step) => step.status === "in_progress");
  const now = under[0] ?? plan.find((step) => step.status === "pending");
  const single = plan.length === 1;
  const isNew = (step: Step) => Boolean(before && !before.some((old) => old.text === step.text));
  const changed = before && joined(some(lacks(plan, before), "added"), some(lacks(before, plan), "removed"));
  const at = places?.[plan[0]!.text];

  // As it ends it shrinks to its line, unless someone is in it.
  const wasOver = useRef(over);
  useEffect(() => {
    if (over && !wasOver.current && !card.current?.matches(":hover, :focus-within")) show(false);
    wasOver.current = over;
  }, [over]);

  let lead = "";
  let words = PLAN_TITLE as string;
  if (single) words = plan[0]!.text;
  else if (!open && over) words = failed || skipped ? joined(some(done, "done"), some(failed, "didn’t work"), some(skipped, "skipped")) : `All ${plan.length} steps done`;
  else if (!open && now) words = now.text;
  if (!open && !over) lead = under.length ? "" : "Next: ";

  const line: ReactNode = (
    <>
      <span aria-hidden className="flex size-5 shrink-0"><Ring done={done} of={of} working={working} over={over ? (failed ? "failed" : "done") : undefined} /></span>
      <span key={`${open}${words}`} title={!open && now && !over ? under.map((step) => step.text).join("\n") || now.text : undefined} className={cx("line-clamp-2 min-w-0 flex-1 wrap-anywhere motion-safe:animate-fade-in", over ? "text-muted-foreground" : "font-medium text-foreground")}>
        {(single || !open) && <span className="sr-only">{single ? planSaid(plan[0]!.status) : over ? "Plan: " : !working ? "Plan, stopped at: " : under.length ? "Plan, now: " : "Plan. "}</span>}
        {lead && <span className="font-normal text-muted-foreground">{lead}</span>}
        {words}
      </span>
      {!open && !over && under.length > 1 && <span className="shrink-0 rounded-capsule bg-fill px-1.5 text-xs text-muted-foreground"><span aria-hidden>+{under.length - 1}</span><span className="sr-only">and {under.length - 1} more at once</span></span>}
      {!open && !over && failed > 0 && <span role="img" aria-label={`${failed} didn’t work`} title={`${failed} didn’t work`} className="flex h-5 shrink-0 items-center"><Warning className="size-icon-sm text-warning" /></span>}
    </>
  );
  const row = cx("flex w-full shrink-0 items-start gap-2 px-2 text-start text-label leading-5", over && !open ? "py-1" : "py-1.5", (!single || at !== undefined) && cx("cursor-pointer", ROW_FILL));

  return (
    <section ref={card} aria-label="Plan" className={cx(surface, "min-h-9 shrink p-1.5!")}>
      {single ? (
        at !== undefined ? <button type="button" title="Show in chat" onClick={() => onJump(at)} className={row}>{line}</button> : <div className={row}>{line}</div>
      ) : (
        <Collapsible open={open} onOpenChange={show} className="flex min-h-0 flex-col">
          <CollapsibleTrigger className={row}>
            {line}
            {!(over && !open) && <span className="shrink-0 text-muted-foreground tabular-nums">{!open && !working && <>Stopped<span className="sr-only">, </span></>}<span className={cx(!open && !working && "sr-only")}>{done} of {of}</span></span>}
            <span aria-hidden className="flex h-5 shrink-0 items-center"><ChevronDown className={cx("size-icon-xs text-muted-foreground transition motion-reduce:transition-none", !open && "-rotate-90")} /></span>
          </CollapsibleTrigger>
          <CollapsibleContent className="flex min-h-0 flex-col data-starting-style:*:shrink-0">
            <Steps plan={plan} working={working} isNew={isNew} places={places} onJump={onJump} />
          </CollapsibleContent>
        </Collapsible>
      )}
      <div role="status" className="shrink-0">
        {changed && !open && !over && <p className="ps-9 pe-2 pb-1 text-xs text-muted-foreground motion-safe:animate-fade-in">Plan changed: {changed}</p>}
      </div>
    </section>
  );
}
