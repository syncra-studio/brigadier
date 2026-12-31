import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";

import "../note/page.css";
import { Button } from "../components/button";
import { cx } from "../components/cx";
import { ErrorLine } from "../components/error-line";
import { TooltipIconButton } from "../components/icon-button";
import { Kbd } from "../components/kbd";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "../components/menu";
import { Switch } from "../components/switch";
import { showToast } from "../components/toast";
import { useOnline } from "../daemon";
import { HomeDraft } from "../home/home";
import type { FormDraft } from "../home/view";
import { Copy, DotsHorizontal, Play } from "../icons";
import { Trash } from "../icons/thread";
import { Path, PathBar } from "../shell/path-bar";
import { PAGES } from "../shell/tab-kinds";
import { nameOf, nextLine, projectOf, SCHEDULE_STARTERS, SCHEDULE_WORDS as W, takes, textOf, toSend, type Unsent, withText } from "../../../shared/scheduled";
import type { Schedule } from "../../../shared/schedules";
import { askDelete } from "./delete";
import { MoreOptions, ProjectPick } from "./options";
import { blankSchedule, litSchedule, scheduleDraft, schedulePlace } from "./route";
import { draftOfStart, withPicks } from "./start";
import type { Brief } from "./state";
import { addSchedule, editSchedule, type Given, runSchedule, setScheduleOn, useScheduled } from "./store";
import { WhenSentence } from "./when";

type Props = { saved: Schedule; fresh: boolean; /** When it runs next, as Rust says. */ next: number | null; brief: Brief | undefined };
type Change = Partial<Given & Pick<Schedule, "on">>;

const EXAMPLES = SCHEDULE_STARTERS.filter((each) => each.when);
const SAME_STEP = 2000;

/** One schedule, changed right in the page: each change is saved as it's made; a new one once it's scheduled. */
export function Editor({ saved, fresh, next, brief }: Props) {
  const online = useOnline();
  const { saving, failed } = useScheduled();
  // What Rust wouldn't take yet, and the name as it's typed, are kept here till they can go.
  const [local, setLocal] = useState<Unsent>({});
  const each = { ...saved, ...local };
  const [step, setStep] = useState<{ before: Schedule; field: string; at: number } | null>(null);
  const [said, setSaid] = useState("");
  const [more, setMore] = useState(false);
  const task = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (fresh) task.current?.focus({ preventScroll: true });
    // Once, as it opens.
  }, []);

  const send = ({ on, ...given }: Change, typed: boolean) => {
    if (fresh) return scheduleDraft.set({ ...saved, ...given });
    if (on !== undefined) setScheduleOn(saved.id, on);
    const { kept, goes } = toSend(local, given, typed);
    setLocal(kept);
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
  const timed = takes.when(each.when);
  const line = nextLine(each, next);
  const leave = (id: string | null) => {
    litSchedule.set(id);
    schedulePlace.set({});
  };
  const writeOn = (event: KeyboardEvent) => event.key === "Enter" && !event.metaKey && !event.ctrlKey && (event.preventDefault(), task.current?.focus());
  const draft = useMemo(() => draftOfStart(each.start), [each.start]);

  const page = (form: FormDraft) => {
    const args = empty ? null : form.args(text);
    const add = (on: boolean) => {
      if (!args) return;
      const called = each.name.trim() || nameOf(text);
      addSchedule({ ...each, on, next, name: called, start: args });
      if (!on) {
        runSchedule(each.id);
        showToast(`${called} runs once now, and stays paused.`);
      }
      leave(each.id);
      scheduleDraft.set(blankSchedule(projectOf(each)));
    };
    const ready = args !== null && timed;
    // `accountWarning` is `accountBlocked` once its agent's list is in: till then, with no error, it's only being read.
    const wrong = form.accountWarning ?? form.modelError ?? (args || empty || form.accountBlocked || !form.groups ? undefined : "No models yet");
    const waits = wrong ? undefined : (form.accountBlocked ?? (args || empty ? undefined : "Reading models…"));
    const copy = () => {
      const { id } = blankSchedule();
      addSchedule({ ...saved, id, name: `${name} copy`, on: false }, saved.id);
      schedulePlace.set({ item: id });
    };
    return (
      <section
        aria-label={fresh ? W.new : name}
        className="note-tab @container/schedule -mt-14 min-w-0"
        onKeyDown={(event) => fresh && event.key === "Enter" && (event.metaKey || event.ctrlKey) && (event.preventDefault(), ready && add(true))}
      >
        <PathBar
          slot="schedule-top-bar"
          className="-mx-2 mt-1"
          end={
            <>
              {fresh ? (
                !empty && (
                  <div className="note-capsule">
                    <Button size="sm" variant="ghost" onClick={() => (scheduleDraft.set({ ...blankSchedule(projectOf(each)), id: each.id }), task.current?.focus())}>
                      Discard
                    </Button>
                  </div>
                )
              ) : (
                <>
                  <span role="status" className="px-1.5 text-xs text-muted-foreground">
                    {failed ? "" : saving && said ? "Saving…" : said}
                  </span>
                  {said && step && (
                    <div className="note-capsule">
                      <Button size="sm" variant="ghost" onClick={undo}>
                        Undo
                      </Button>
                    </div>
                  )}
                  <div className="note-capsule">
                    <Switch aria-label={W.on} title={live ? W.pause : W.resume} checked={live} onCheckedChange={(on) => change({ on })} className="mx-1.5" />
                    <TooltipIconButton tooltip={W.runNow} size="icon-md" className="rounded-full" disabled={!online || brief?.busy || empty} onClick={() => runSchedule(saved.id)}>
                      <Play />
                    </TooltipIconButton>
                  </div>
                  <div className="note-capsule">
                    <DropdownMenu modal={false}>
                      <DropdownMenuTrigger render={<TooltipIconButton tooltip={W.more} size="icon-md" className="rounded-full" />}>
                        <DotsHorizontal />
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="note-menu">
                        <DropdownMenuItem className="note-menu-item" onClick={copy}>
                          <Copy aria-hidden />
                          Duplicate
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem className="note-menu-item" variant="destructive" onClick={() => askDelete({ schedule: saved.id })}>
                          <Trash aria-hidden />
                          {W.delete}
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                </>
              )}
              <ProjectPick form={form} />
            </>
          }
        >
          <Path parts={[{ label: W.title, onClick: () => leave(fresh ? null : saved.id) }, { label: each.name.trim() || nameOf(text) || W.new }]} />
        </PathBar>
        <div className="mt-1 mb-2 flex min-h-control-sm items-center">
          <input
            aria-label={W.name}
            placeholder={nameOf(text) || W.new}
            value={each.name}
            className="note-title-input"
            onChange={(event) => change({ name: event.target.value }, true)}
            onBlur={() => local.name !== undefined && (local.name.trim() ? setLocal(({ name: _, ...rest }) => rest) : send({ name: nameOf(text) }, false))}
            onKeyDown={writeOn}
          />
        </div>
        <textarea
          ref={task}
          aria-label="Task"
          placeholder="What should an agent do each time?"
          value={text}
          className="field-sizing-content block min-h-12 w-full resize-none bg-transparent text-plan text-foreground outline-none placeholder:text-placeholder"
          onChange={(event) => change({ start: withText(each.start, event.target.value) }, true)}
        />
        {fresh && empty && (
          <ul aria-label="Examples" className="-mx-2 mt-1 mb-2 flex flex-col gap-px">
            {EXAMPLES.map((example) => (
              <li key={example.name}>
                <button type="button" onClick={() => (change({ start: withText(each.start, example.prompt), when: example.when! }), task.current?.focus())} className="flex w-full cursor-pointer items-center gap-2 rounded-control px-2 py-1.5 text-start text-label hover:bg-fill focus-visible:focus-ring">
                  <PAGES.scheduled.icon aria-hidden className={cx("size-icon-md shrink-0", PAGES.scheduled.ink)} />
                  <span className="shrink-0 font-medium">{example.name}</span>
                  <span className="min-w-0 truncate text-quiet-foreground">{example.line}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="mt-5">
          <WhenSentence when={each.when} onWhen={(when) => change({ when })} />
        </div>
        <p aria-live="polite" className="mt-2.5 text-sm text-quiet-foreground">
          {line}
        </p>
        <MoreOptions open={more} onOpen={setMore} form={form} same={each.same} limit={each.limit} decide={each.decide} onChange={change} />
        {fresh && (
          <div className="pointer-events-none sticky bottom-3 z-20 mt-auto flex justify-center pt-10">
            <div className="pointer-events-auto flex max-w-full flex-col items-center gap-2 rounded-composer border border-border bg-card p-2 shadow-overlay">
              <ErrorLine className="max-w-120 px-2 pt-1" size="sm" wrap error={wrong} />
              {waits && (
                <p role="status" className="px-2 pt-1 text-sm text-quiet-foreground">
                  {waits}
                </p>
              )}
              <div className="flex items-center gap-2">
                <Button variant="ghost" disabled={!args || !online} title="Saves it paused and runs it now" onClick={() => add(false)}>
                  Try it once now
                </Button>
                <Button disabled={!ready || !online} onClick={() => add(true)}>
                  Schedule<Kbd>⌘↵</Kbd>
                </Button>
              </div>
            </div>
          </div>
        )}
      </section>
    );
  };
  return <HomeDraft own={{ draft, set: (picked) => change({ start: withPicks(each.start, picked) }), draw: page }} />;
}
