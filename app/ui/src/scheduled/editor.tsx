import { type KeyboardEvent, type RefObject, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import { Button } from "../components/button";
import { cx } from "../components/cx";
import { ErrorLine } from "../components/error-line";
import { TooltipIconButton } from "../components/icon-button";
import { Kbd } from "../components/kbd";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "../components/menu";
import { Switch } from "../components/switch";
import type { Gone } from "../components/two-up";
import { useDaemonStatus } from "../daemon";
import { HomeDraft } from "../home/home";
import type { FormDraft } from "../home/view";
import { Copy, DotsHorizontal, Play } from "../icons";
import { Clock } from "../icons/source";
import { Trash } from "../icons/thread";
import { run as daemonRun } from "../onboarding/api";
import { SessionApprovals, SessionQuestions, useDecisions, withAnswers } from "../session/decisions";
import { sideSource } from "../thread/side";
import { atWords, firstRun, SCHEDULE_STARTERS, SCHEDULE_WORDS as W } from "../../../shared/scheduled";
import type { Schedule } from "../../../shared/schedules";
import { DeleteAsk } from "./delete";
import { MoreOptions, ProjectPick } from "./options";
import { blankSchedule, scheduleDraft, schedulePlace } from "./route";
import { RunList, runKey } from "./runs";
import { draftOfStart, withPicks, withText } from "./start";
import { type Held, nameOf, projectOf, type Ran, textOf } from "./state";
import { addSchedule, deleteSchedule, editSchedule, type Given, runSchedule, setScheduleOn, useScheduled } from "./store";
import { WhenSentence } from "./when";

/** How the page was left as one of its runs opened. */
export type Left = { top?: number; all?: boolean; more?: boolean; run?: string };
type Props = { saved: Schedule; fresh: boolean; ran: Ran[]; held: Held[] | null; enter: boolean; left: RefObject<Left>; onRun: (run: Ran) => void; onGone: (gone: Gone) => void };
type Change = Partial<Given & Pick<Schedule, "on">>;

const TITLE = "min-w-0 flex-1 truncate bg-transparent text-2xl font-semibold text-foreground outline-none placeholder:text-quiet-foreground";
const EXAMPLES = SCHEDULE_STARTERS.filter((each) => each.when);
const SAME_STEP = 2000;

/** Whether Rust would take it: a time still to come, words to send. */
const takes = { when: (when: Schedule["when"]) => firstRun(when) !== null, start: (start: string[]) => textOf(start).trim() !== "" };

/** One schedule, changed right on its page: each change is saved as it's made; a new one once it's scheduled. */
export function Editor({ saved, fresh, ran, held, enter, left, onRun, onGone }: Props) {
  const offline = useDaemonStatus().daemon === null;
  const { saving, failed } = useScheduled();
  // What Rust wouldn't take yet, and the name as it's typed, are kept here till they can go.
  const [local, setLocal] = useState<Partial<Pick<Schedule, "name" | "when" | "start">>>({});
  const each = { ...saved, ...local };
  const [step, setStep] = useState<{ before: Schedule; field: string; at: number } | null>(null);
  const [said, setSaid] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [fade] = useState(enter);
  const [all, setAll] = useState(left.current.all ?? false);
  const [more, setMore] = useState(left.current.more ?? false);
  const task = useRef<HTMLTextAreaElement>(null);
  const top = useRef<HTMLElement>(null);
  const now = useRef<Left>({});
  now.current = { ...now.current, all, more };
  useLayoutEffect(() => {
    const page = top.current!;
    const was = left.current;
    if (was.top !== undefined) page.scrollTop = was.top;
    if (was.run) page.querySelector<HTMLElement>(`[data-run="${was.run}"]`)?.focus({ preventScroll: true });
    else if (fresh) task.current?.focus();
    left.current = {};
    return () => void (left.current = { ...now.current, top: page.scrollTop });
    // Once, as it opens and as it goes.
  }, []);
  useEffect(() => {
    if (deleting) top.current?.scrollTo({ top: 0 });
  }, [deleting]);

  const send = ({ on, ...given }: Change, typed: boolean) => {
    if (fresh) return scheduleDraft.set({ ...saved, ...given });
    if (on !== undefined) setScheduleOn(saved.id, on);
    const next = { ...local, ...given };
    const kept: typeof local = {};
    if (next.when && !takes.when(next.when)) kept.when = next.when;
    if (next.start && !takes.start(next.start)) kept.start = next.start;
    if (typed && given.name !== undefined) kept.name = given.name;
    setLocal(kept);
    const goes = Object.fromEntries(Object.entries(next).filter(([key, value]) => (key === "name" ? String(value).trim() : !(key in kept))));
    if (Object.keys(goes).length) editSchedule(saved.id, goes, typed);
  };
  const change = (given: Change, typed = false) => {
    const field = Object.keys(given).join();
    const goesOn = typed && step?.field === field && Date.now() - step.at < SAME_STEP;
    setStep({ before: goesOn ? step.before : each, field, at: Date.now() });
    setSaid("Saved");
    send(given, typed);
  };
  const undo = () => {
    const { before } = step!;
    const back = Object.fromEntries((["name", "on", "when", "start", "same", "limit", "decide"] as const).filter((key) => before[key] !== each[key]).map((key) => [key, before[key] ?? 0]));
    setStep(null);
    setSaid("Undone");
    send(back, false);
  };

  const text = textOf(each.start);
  const empty = !text.trim();
  const name = each.name.trim() || nameOf(text) || "this schedule";
  const live = each.on && !each.archived;
  const next = local.when || fresh ? firstRun(each.when) : (each.next ?? firstRun(each.when));
  const running = ran.some((run) => run.end === "working");
  const asking = ran.find((run) => run.end === "needs");
  const line = !live ? "Paused. It runs again once you turn it on." : next === null ? (each.when.kind === "weekly" ? "Pick a day or more." : "Pick a time that's still to come.") : `${ran.length ? "Next" : "First"} run ${atWords(next)}`;
  const writeOn = (event: KeyboardEvent) => event.key === "Enter" && !event.metaKey && !event.ctrlKey && (event.preventDefault(), task.current?.focus());
  const draft = useMemo(() => draftOfStart(each.start), [each.start]);

  const page = (form: FormDraft) => {
    const args = empty ? null : form.args(text);
    const add = (on: boolean) => {
      if (!args) return;
      addSchedule({ ...each, on, name: each.name.trim() || nameOf(text), start: args });
      scheduleDraft.set(blankSchedule(projectOf(each)));
      if (!on) runSchedule(each.id);
    };
    const ready = args !== null && next !== null;
    const why = form.accountBlocked ?? form.modelError ?? (args || empty ? undefined : "Reading models…");
    const copy = () => {
      const { id } = blankSchedule();
      addSchedule({ ...saved, id, name: `${name} copy`, on: false }, saved.id);
      schedulePlace.set({ item: id, turn: "item" });
    };
    return (
      <section
        ref={top}
        aria-label={fresh ? W.new : name}
        className={cx("hide-scrollbar min-h-0 min-w-0 flex-1 overflow-y-auto", fade && "motion-safe:animate-fade-in")}
        onKeyDown={(event) => fresh && event.key === "Enter" && (event.metaKey || event.ctrlKey) && (event.preventDefault(), ready && add(true))}
      >
        <div className="mx-auto flex w-full max-w-reading flex-col px-6 pt-8 pb-10">
          <header className="flex h-8 items-center gap-2">
            <input
              aria-label={W.name}
              placeholder={nameOf(text) || W.new}
              value={each.name}
              className={TITLE}
              onChange={(event) => change({ name: event.target.value }, true)}
              onBlur={() => local.name !== undefined && (local.name.trim() ? setLocal(({ name: _, ...rest }) => rest) : send({ name: nameOf(text) }, false))}
              onKeyDown={writeOn}
            />
            {fresh ? (
              !empty && (
                <Button size="sm" variant="ghost" onClick={() => (scheduleDraft.set({ ...blankSchedule(projectOf(each)), id: each.id }), task.current?.focus())}>
                  Discard
                </Button>
              )
            ) : (
              <>
                <span className="flex h-control-xs shrink-0 items-center gap-1 text-xs text-muted-foreground">
                  <span role="status">{failed ? "" : saving && said ? "Saving…" : said}</span>
                  {said && step && (
                    <Button size="xs" variant="ghost" onClick={undo}>
                      Undo
                    </Button>
                  )}
                </span>
                <Button size="sm" variant="outline" disabled={offline || running || Boolean(asking) || empty} onClick={() => runSchedule(saved.id)}>
                  <Play />
                  {W.runNow}
                </Button>
                <Switch aria-label={W.on} title={live ? W.pause : W.resume} checked={live} onCheckedChange={(on) => change({ on })} />
                <DropdownMenu modal={false}>
                  <DropdownMenuTrigger render={<TooltipIconButton tooltip={W.more} size="icon-md" />}>
                    <DotsHorizontal />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-48">
                    <DropdownMenuItem onClick={copy}>
                      <Copy />
                      Duplicate
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem variant="destructive" onClick={() => setDeleting(true)}>
                      <Trash />
                      {W.delete}
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </>
            )}
          </header>
          {deleting && !fresh && <DeleteAsk schedule={saved} name={name} ran={ran} held={held} onCancel={() => setDeleting(false)} onDelete={(unmerged, words) => (deleteSchedule(saved.id, unmerged), onGone({ words }))} />}
          {asking?.row && !deleting && <Asked key={asking.row.id} chat={asking.row.id} onOpen={() => onRun(asking)} />}
          <textarea
            ref={task}
            aria-label="Task"
            placeholder="What should an agent do each time?"
            value={text}
            className="mt-4 field-sizing-content block min-h-12 w-full resize-none bg-transparent text-plan text-foreground outline-none placeholder:text-placeholder"
            onChange={(event) => change({ start: withText(each.start, event.target.value) }, true)}
          />
          {fresh && empty && (
            <ul aria-label="Examples" className="-mx-2 mt-1 mb-2 flex flex-col gap-px">
              {EXAMPLES.map((example) => (
                <li key={example.name}>
                  <button type="button" onClick={() => (change({ start: withText(each.start, example.prompt), when: example.when! }), task.current?.focus())} className="flex w-full cursor-pointer items-center gap-2 rounded-control px-2 py-1.5 text-start text-label hover:bg-fill focus-visible:focus-ring">
                    <Clock aria-hidden className="size-icon-md shrink-0 text-muted-foreground" />
                    <span className="shrink-0 font-medium">{example.name}</span>
                    <span className="min-w-0 truncate text-quiet-foreground">{example.line}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className="mt-5">
            <WhenSentence when={each.when} onWhen={(when) => change({ when })} project={<ProjectPick form={form} />} />
          </div>
          <p aria-live="polite" className="mt-2.5 text-sm text-quiet-foreground">
            {line}
          </p>
          <MoreOptions open={more} onOpen={setMore} form={form} same={each.same} limit={each.limit} decide={each.decide} onChange={change} />
          {fresh && (
            <>
              {why && <ErrorLine className="mt-4" size="sm" wrap error={why} />}
              <div className="mt-6 flex items-center gap-2">
                <Button disabled={!ready || offline} onClick={() => add(true)}>
                  Schedule<Kbd>⌘↵</Kbd>
                </Button>
                <Button variant="ghost" disabled={!args || offline} title="Saves it paused and runs it now" onClick={() => add(false)}>
                  Try it once now
                </Button>
              </div>
            </>
          )}
          {!fresh && (
            <>
              <h2 className="mt-7 mb-1 text-xs font-medium text-muted-foreground">{W.runs}</h2>
              {ran.length === 0 ? <p className="py-1.5 text-label text-quiet-foreground">{W.noRuns}</p> : <RunList ran={ran} held={held} all={all} onAll={() => setAll(true)} onOpen={(run) => ((now.current.run = runKey(run)), onRun(run))} />}
            </>
          )}
        </div>
      </section>
    );
  };
  return <HomeDraft own={{ draft, set: (picked) => change({ start: withPicks(each.start, picked) }), draw: page }} />;
}

/** What a run waits on, answered right here; the run itself where its card can't be drawn. */
function Asked({ chat, onOpen }: { chat: string; onOpen: () => void }) {
  const source = useMemo(() => withAnswers(sideSource(chat)), [chat]);
  const shown = useSyncExternalStore(source.subscribe, source.get);
  const waiting = useDecisions(chat, source);
  const open = useRef(null);
  if (!shown) return null;
  return (
    <div className="mt-4 flex shrink-0 flex-col items-start gap-3">
      {waiting.approvals.length + waiting.questions.length > 0 ? (
        <div className="w-full">
          <SessionApprovals id={chat} run={daemonRun} waiting={waiting} onEsc={() => false} />
          <SessionQuestions id={chat} run={daemonRun} waiting={waiting} open={open} images={false} />
        </div>
      ) : (
        <Button size="sm" variant="outline" onClick={onOpen}>
          {W.waits}
        </Button>
      )}
    </div>
  );
}
