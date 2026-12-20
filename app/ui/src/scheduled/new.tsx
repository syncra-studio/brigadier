import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";

import { Button } from "../components/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../components/collapsible";
import { type Draft, isEmpty } from "../components/composer/draft";
import { effortLabel } from "../components/composer/model-picker";
import { EmptyState } from "../components/empty-state";
import { ErrorLine } from "../components/error-line";
import { Input } from "../components/input";
import { Segmented } from "../components/segmented";
import { SettingsCard } from "../components/settings-card";
import { Switch } from "../components/switch";
import { branchLabel } from "../home/branch";
import { HomeDraft } from "../home/home";
import { type HomeDraft as DraftState, spaceProject } from "../home/start";
import type { FormDraft } from "../home/view";
import { ChevronDown } from "../icons";
import { ChevronUp } from "../icons/thread";
import { store } from "../onboarding/api";
import { PAGE_LOOKS, pageIcon } from "../sidebar/pins-look";
import { dropTiles } from "../session/files";
import { replaceTab, tabAnywhere } from "../shell/tab-store";
import { MODEL_WORDS, OVERNIGHT_WORDS } from "../../../shared/session/composer";
import { HOME_DRAFT } from "../../../shared/session/draft";
import { ASK_OFTEN, ASK_TIMES, DAYS, OFTEN, readBack, SCHEDULE_WORDS as W } from "../../../shared/scheduled";
import { Away, FormRow, WorksIn } from "./advanced";
import { carriesFiles, minutesOf } from "./form";
import { seeds } from "./route";
import { addSchedule, dismissFailed } from "./store";
import { type Picking, picking, ready, WhenRows, whenOf } from "./when";

type Step = "write" | "often" | "day" | "time" | "custom" | "card";
type Flow = {
  draft: DraftState;
  /** What's written, changed in place: the composer draws its own. */
  words: { current?: Draft };
  picked: Picking;
  /** When it runs is answered, a starter's from the start: what's written then goes straight to the card. */
  timed: boolean;
  step: Step;
  name: string;
  same: boolean;
  limit: number;
  deciding: boolean;
  decide: string;
  more: boolean;
  busy?: boolean;
  error?: string | null;
};

// By its tab: kept while another tab is looked at and while Rust answers, gone as the tab closes.
const flows = store<Record<string, Flow>>({});
const patch = (id: string, change: Partial<Flow>) => {
  const now = flows.get()[id];
  if (now) flows.set({ ...flows.get(), [id]: { ...now, ...change } });
};
const keyOf = (id: string) => `${HOME_DRAFT}:schedule:${id}`;
function drop(id: string): void {
  const { [id]: _, ...rest } = flows.get();
  flows.set(rest);
  dropTiles(keyOf(id));
}

function fresh(id: string): Flow {
  const seed = seeds.get(id);
  return {
    draft: { project: spaceProject(), focus: 0 },
    words: { current: seed && { parts: [seed.prompt], attachmentIds: [] } },
    picked: picking(seed?.when ?? { kind: "daily", time: "09:00" }),
    timed: Boolean(seed),
    step: "write",
    name: seed?.name ?? "",
    same: seed?.same ?? false,
    limit: 0,
    // It decides itself after 10 minutes, so a run never hangs on a question while you're away.
    deciding: true,
    decide: "10",
    more: false,
  };
}

/**
 * New schedule: what each run does, in New chat's own composer on a draft of its own, then when, a question at a time,
 * then a card with all of it. Nothing is made until Schedule, which turns the tab into the schedule's page.
 */
export function NewSchedule({ id, active }: { id: string; active: boolean }) {
  const [first] = useState(() => fresh(id));
  const flow = flows.use()[id] ?? first;
  useLayoutEffect(() => {
    if (!flows.get()[id]) flows.set({ ...flows.get(), [id]: first });
    seeds.delete(id);
    return () => void (tabAnywhere(id) || drop(id));
  }, []);
  const { draft, words, picked, step, busy } = flow;
  const set = (change: Partial<Flow>) => patch(id, change);
  const [files, setFiles] = useState(() => Boolean(words.current && carriesFiles(words.current)));
  // Up when Send asks for the question already showing: its first answer takes the cursor.
  const [nudge, setNudge] = useState(0);
  const submit = useRef<(() => void) | null>(null);
  const making = useRef(false);
  const when = whenOf(picked);
  const answer = (change: Partial<Picking>, next: Step) => set({ picked: { ...picked, ...change }, step: next, ...(next === "card" && { timed: true }) });

  // The composer's send lands here with Home's start arguments: the next question, or, from Schedule, the schedule.
  const onStart = (start: string[]) => {
    if (!making.current) {
      set({ error: null });
      return step === "write" ? set({ step: flow.timed ? "card" : "often" }) : setNudge((n) => n + 1);
    }
    if (!when || !ready(picked)) return;
    set({ busy: true, error: null });
    addSchedule({ name: flow.name.trim(), when, start, same: flow.same, limit: flow.limit, decide: minutesOf(flow.deciding, flow.decide) }, (made, error) => {
      if (!made) return patch(id, { busy: false, error: W.failed(error ?? "") }), dismissFailed();
      const at = tabAnywhere(id);
      if (at) replaceTab(at.owner, id, "schedule", made.id);
      drop(id);
    });
  };
  const schedule = () => {
    if (busy || !ready(picked)) return;
    if (!words.current || isEmpty(words.current)) return set({ error: W.prompt });
    if (carriesFiles(words.current)) return set({ error: W.files });
    making.current = true;
    submit.current?.();
    making.current = false;
  };

  const question = (from: FormDraft): ReactNode => {
    switch (step) {
      case "write":
        return null;
      case "often":
        return (
          <Question
            key={step}
            ask={W.askOften}
            nudge={nudge}
            answers={[
              ...ASK_OFTEN.map((kind) => ({ label: OFTEN.find((each) => each.value === kind)!.repeat, pick: () => answer({ kind }, kind === "weekly" ? "day" : "time") })),
              { label: W.custom, pick: () => set({ step: "custom" }) },
            ]}
          />
        );
      case "day":
      case "time": {
        const said = step === "time" && picked.kind === "weekly" ? DAYS.find((each) => each.day === picked.days[0])?.name : OFTEN.find((each) => each.value === picked.kind)?.repeat;
        return (
          <>
            <p className="flex items-center gap-2 px-1 text-sm text-quiet-foreground">
              {said}
              <Button variant="link-blue" size="inline" onClick={() => set({ step: "often" })}>
                {W.change}
              </Button>
            </p>
            <Question
              key={step}
              ask={step === "day" ? W.askDay : W.askTime}
              nudge={nudge}
              answers={
                step === "day"
                  ? DAYS.map(({ day, name }) => ({ label: name.slice(0, -1), pick: () => answer({ days: [day] }, "time") }))
                  : [...ASK_TIMES.map((time) => ({ label: time, pick: () => answer({ time }, "card") })), { label: W.otherTime, pick: () => set({ step: "custom" }) }]
              }
            />
          </>
        );
      }
      case "custom":
        return (
          <>
            <WhenRows value={picked} onChange={(next) => set({ picked: next })} />
            <div className="flex items-center justify-between gap-4 px-1">
              <p className="min-w-0 text-sm text-quiet-foreground">{when && readBack(when)}</p>
              <Button size="sm" disabled={!ready(picked)} onClick={() => answer({}, "card")}>
                {W.next}
              </Button>
            </div>
          </>
        );
      case "card":
        return <Card flow={flow} from={from} nudge={nudge} set={set} onOvernight={(on) => set({ draft: { ...draft, overnight: on || undefined } })} onSchedule={schedule} />;
    }
  };

  return (
    <section
      data-slot="new-schedule"
      aria-label={W.new}
      className="flex min-h-0 flex-1 flex-col px-6.5 pb-3"
      onKeyDown={(event) => {
        // Its popovers are drawn elsewhere and keep their own keys.
        if (event.defaultPrevented || event.nativeEvent.isComposing || !event.currentTarget.contains(event.target as Node)) return;
        // Held down, Enter answers once, not every question to come.
        if (event.key === "Enter" && event.repeat) return event.preventDefault();
        if (event.key === "Escape" && step !== "write" && !busy) return event.preventDefault(), set({ step: "write", draft: { ...draft, focus: draft.focus + 1 } });
        if (event.key !== "Enter" || !(event.target instanceof HTMLInputElement)) return;
        if (step === "card") event.preventDefault(), schedule();
        else if (step === "custom" && ready(picked)) event.preventDefault(), answer({}, "card");
      }}
    >
      {/* One at a time: a composer behind another tab would take what's dropped and pasted in New chat's. */}
      {active && (
        <HomeDraft
          own={{
            draft,
            set: (change) => patch(id, { draft: { ...(flows.get()[id] ?? flow).draft, ...change } }),
            key: keyOf(id),
            words: words.current,
            onWords: (next) => ((words.current = next), setFiles(carriesFiles(next)), flow.error && set({ error: null })),
            onStart,
            held: files ? W.files : undefined,
            submit,
            full: true,
            // Over the composer, which stands at the page's foot: what it does till the steps start, then each step, as wide as it.
            below: (from) => (
              <div className="scroll-gutter-both order-first -mx-6.5 flex min-h-0 flex-1 flex-col overflow-y-auto px-6.5">
                {step === "write" ? (
                  <div className="m-auto max-w-card-narrow">
                    <EmptyState variant="centered" icon={ScheduledTile} title={W.what} detail={W.whatLine} />
                  </div>
                ) : (
                  <div className="mx-auto mt-auto flex w-full max-w-card-one-row flex-col gap-4 pt-10 pb-4">{question(from)}</div>
                )}
              </div>
            ),
          }}
        />
      )}
    </section>
  );
}

/** The Scheduled favorite's own tile, drawn still: one look for the page wherever it shows. */
const ScheduledTile = () => <span aria-hidden className="sidebar-tile pointer-events-none aspect-square">{pageIcon("scheduled", PAGE_LOOKS.scheduled.ink)}</span>;

/** Puts the cursor on what `ref` holds as it shows and as `nudge` goes up: a frame on, past the composer taking it. */
function useCursor(nudge: number) {
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const frame = requestAnimationFrame(() => ref.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [nudge]);
  return ref;
}

/** One question, its answers a click or Enter each. */
function Question({ ask, answers, nudge }: { ask: string; answers: { label: string; pick: () => void }[]; nudge: number }) {
  const first = useCursor(nudge);
  return (
    <div role="group" aria-label={ask} className="flex flex-col gap-2.5 px-1">
      <p aria-live="polite" className="text-sm font-medium">
        {ask}
      </p>
      <div className="flex flex-wrap gap-1.5">
        {answers.map(({ label, pick }, at) => (
          <Button key={label} ref={at === 0 ? first : undefined} variant="secondary" size="sm" onClick={pick}>
            {label}
          </Button>
        ))}
      </div>
    </div>
  );
}

const Value = ({ children }: { children: ReactNode }) => <span className="min-w-0 text-end text-label wrap-anywhere text-quiet-foreground">{children}</span>;

/** All of it before it's made; what the composer and the questions didn't ask is under More. */
function Card({ flow, from, nudge, set, onOvernight, onSchedule }: { flow: Flow; from: FormDraft; nudge: number; set: (change: Partial<Flow>) => void; onOvernight: (on: boolean) => void; onSchedule: () => void }) {
  const { picked, name, same, limit, deciding, decide, more, busy, error } = flow;
  const { project, model, offline, scratch } = from;
  const button = useCursor(nudge);
  const when = whenOf(picked);
  const named = from.groups?.find((group) => group.provider === model?.provider)?.models.find((each) => each.id === model?.model)?.name ?? model?.model;
  // A folder of repositories has no one branch: each run claims the copies it needs.
  const placed = project && project.kind !== "folder" ? project : null;
  const overnight = from.overnight === true;
  return (
    <>
      <SettingsCard>
        <FormRow label={W.name}>
          <div className="w-64">
            <Input aria-label={W.name} value={name} placeholder={W.named} onValueChange={(next) => set({ name: next })} />
          </div>
        </FormRow>
        <FormRow label={W.when}>
          <Value>{when && readBack(when)}</Value>
          <Button variant="link-blue" size="inline" className="shrink-0" disabled={busy} onClick={() => set({ step: "often" })}>
            {W.change}
          </Button>
        </FormRow>
        <FormRow label={W.project}>
          <Value>{project?.name ?? W.noProject}</Value>
        </FormRow>
        {placed && (
          <FormRow label={W.worksIn}>
            <Value>{scratch ? W.noCheckout : from.repo.loading ? "" : W.copyOf(branchLabel(from))}</Value>
          </FormRow>
        )}
        <FormRow label={W.eachRun}>
          <Value>{same ? W.sameChat : W.newChat}</Value>
        </FormRow>
        <FormRow label={MODEL_WORDS.title}>
          <Value>{named ? [named, model?.effort && effortLabel(model.effort), model?.fast && MODEL_WORDS.fast].filter(Boolean).join(" · ") : from.groups ? "No models yet" : "Reading models…"}</Value>
        </FormRow>
        {from.level && (
          <FormRow label={W.permissions} line={from.asks && W.asks}>
            {from.level}
          </FormRow>
        )}
        <FormRow label={W.away}>
          <Value>{W.awayOf(minutesOf(deciding, decide))}</Value>
        </FormRow>
        <FormRow label={W.limit}>
          <Value>{limit ? W.limitOf(limit) : W.noLimit}</Value>
        </FormRow>
        {overnight && (
          <FormRow label={W.overnight}>
            <Value>{W.on}</Value>
          </FormRow>
        )}
      </SettingsCard>
      {error && <ErrorLine className="px-1" size="sm" error={error} />}
      <div className="flex items-center gap-2 px-1">
        <Button ref={button} size="sm" disabled={busy || offline || !ready(picked)} onClick={onSchedule}>
          {busy ? W.making : W.schedule}
        </Button>
        {offline && <span role="status" className="text-xs text-faint-foreground">{W.offline}</span>}
      </div>
      <Collapsible open={more} onOpenChange={(open) => set({ more: open })}>
        <CollapsibleTrigger className="flex cursor-pointer items-center gap-1 rounded-control px-1 text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:focus-ring">
          {W.more}
          {more ? <ChevronUp aria-hidden className="size-icon-sm" /> : <ChevronDown aria-hidden className="size-icon-sm" />}
        </CollapsibleTrigger>
        <CollapsibleContent>
          <div className="flex flex-col gap-4 pt-4">
            <SettingsCard>
              {placed && (
                <FormRow label={W.worksIn} line={scratch && (same ? W.noCheckoutSame : W.noCheckoutTip)}>
                  <WorksIn draft={from} project={placed} />
                </FormRow>
              )}
              <FormRow label={W.eachRun}>
                <Segmented
                  label={W.eachRun}
                  fill
                  value={same ? "same" : "new"}
                  options={[
                    { value: "new", label: W.newChat },
                    { value: "same", label: W.sameChat },
                  ]}
                  onChange={(next) => set({ same: next === "same" })}
                />
              </FormRow>
              <FormRow label={W.overnight} line={OVERNIGHT_WORDS.description}>
                <Switch aria-label={W.overnight} checked={overnight} onCheckedChange={onOvernight} />
              </FormRow>
            </SettingsCard>
            <Away limit={limit} onLimit={(next) => set({ limit: next })} deciding={deciding} onDeciding={(on) => set({ deciding: on })} decide={decide} onDecide={(next) => set({ decide: next })} />
          </div>
        </CollapsibleContent>
      </Collapsible>
    </>
  );
}
