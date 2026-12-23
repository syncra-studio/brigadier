import { type ReactNode, use, useEffect, useLayoutEffect, useRef, useState } from "react";

import { useNow } from "../accounts/api";
import { Button } from "../components/button";
import { Dialog, DialogContent } from "../components/dialog";
import { ErrorLine } from "../components/error-line";
import { TooltipIconButton } from "../components/icon-button";
import { Skeleton } from "../components/skeleton";
import { type Gone, ListColumn, ListHead, ListRow, TwoUp, useGone } from "../components/two-up";
import { useDaemon } from "../daemon";
import { ArrowLeft } from "../icons";
import { RowsHere } from "../session/thread";
import { useArchiveSplit } from "../sessions/archive";
import { DeleteForm } from "../sessions/archived";
import { useShown } from "../sidebar/actions";
import { openChat } from "../sidebar/live-parts";
import type { SessionRow } from "../sidebar/words";
import { SCHEDULE_WORDS as W, whenWords } from "../../../shared/scheduled";
import type { Schedule } from "../../../shared/schedules";
import { Editor, type Left } from "./editor";
import { newSchedule, scheduleDraft, schedulePlace } from "./route";
import { RunView } from "./run";
import { runKey, unmergedIn } from "./runs";
import { nameOf, ranOf, StateLine, stateOf, textOf, useHeld } from "./state";
import { archiveSchedule, dismissFailed, rereadScheduled, runSchedule, setScheduleOn, useScheduled } from "./store";

const nameIn = (each: Schedule) => each.name || nameOf(textOf(each.start));
const titleOf = (row: SessionRow) => row.title || "New chat";
/** The newest run with a chat, whichever that is as runs come. */
const LAST = "last";

/** Scheduled: the schedules on the left, the open one on the right, changed right there; a run opens in its place. */
export function ScheduledPage({ active = true }: { active?: boolean }) {
  const { daemon, rows } = useDaemon();
  const { schedules, error, failed } = useScheduled();
  useEffect(() => {
    if (daemon && active) rereadScheduled();
  }, [daemon, active]);
  const now = useNow();
  const place = schedulePlace.use();
  const draft = scheduleDraft.use();
  const [query, setQuery] = useState("");
  const [gone, setGone] = useGone();
  const [deleting, setDeleting] = useState<SessionRow[] | null>(null);
  const setups = useArchiveSplit(useShown(use(RowsHere))).live?.filter((row) => row.scheduling && !row.worker) ?? [];

  const live = schedules?.filter((each) => !each.archived) ?? [];
  const open = schedules?.find((each) => each.id === place.item) ?? (place.item === draft.id ? undefined : live[0]);
  const pick = (item: string) => schedulePlace.set({ item, turn: "item" });
  const has = (...words: string[]) => words.join(" ").toLowerCase().includes(query.trim().toLowerCase());
  const rowOf = (each: Schedule) => {
    const state = stateOf(each, ranOf(each, rows as SessionRow[] | null), now);
    const act = {
      needs: { name: "Answer", run: () => pick(each.id) },
      failed: { name: W.retry, run: () => runSchedule(each.id) },
      missed: { name: W.runNow, run: () => runSchedule(each.id) },
      paused: { name: W.resume, run: () => setScheduleOn(each.id, true) },
      working: undefined,
      next: undefined,
    }[state.kind];
    return <ListRow key={each.id} name={nameIn(each)} line={whenWords(each.when, now)} state={<StateLine state={state} />} act={each.archived ? { name: "Restore", run: () => archiveSchedule(each.id, false) } : act} on={each === open} onOpen={() => pick(each.id)} />;
  };
  const found = live.filter((each) => has(each.name, textOf(each.start)));
  const archived = schedules?.filter((each) => each.archived && has(each.name, textOf(each.start))) ?? [];
  const settingUp = setups.filter((row) => has(titleOf(row))).sort((a, b) => b.sent - a.sent);
  const loading = schedules === null;
  return (
    <TwoUp
      turn={place.turn}
      list={
        <ListColumn
          title={W.title}
          news={W.new}
          query={query}
          gone={gone}
          onQuery={setQuery}
          onNew={() => (setQuery(""), newSchedule())}
          notice={
            <>
              {failed && <Failed error={W.failed(failed)} action={W.dismiss} onAction={dismissFailed} />}
              {!daemon && <p className="px-4.5 pb-2 text-xs text-faint-foreground">{W.offline}</p>}
            </>
          }
        >
          {!loading && (!open || textOf(draft.start).trim() || draft.name) && <ListRow name={nameIn(draft) || W.new} line={W.notSaved} on={!open} onOpen={() => pick(draft.id)} />}
          {found.map(rowOf)}
          {settingUp.length > 0 && <ListHead>{W.settingUp}</ListHead>}
          {settingUp.map((row) => (
            <ListRow key={row.id} name={titleOf(row)} line={W.setupLine} on={false} act={{ name: W.delete, run: () => setDeleting([row]) }} state={<span className="text-xs text-quiet-foreground">{row.mark === "needs" ? W.waiting : row.mark === "working" ? W.setupWorking : W.notSaved}</span>} onOpen={() => openChat(row.id)} />
          ))}
          {archived.length > 0 && <ListHead>Archived</ListHead>}
          {archived.map(rowOf)}
          {query.trim() && found.length + archived.length + settingUp.length === 0 && <p className="px-4.5 py-2 text-sm text-faint-foreground">{W.noMatch}</p>}
          {loading &&
            (error ? (
              <Failed error={`${W.loadFailed} ${error}`} action={W.retry} onAction={rereadScheduled} />
            ) : (
              <div aria-label={daemon ? "Loading schedules" : W.offline} className="flex flex-col gap-3 px-4.5 py-1">
                <Skeleton className="h-9 w-full" />
                <Skeleton className="h-9 w-full" />
                <Skeleton className="h-9 w-3/4" />
              </div>
            ))}
        </ListColumn>
      }
    >
      {(!loading || place.item === draft.id) && (
        <Item
          key={(open ?? draft).id}
          each={open ?? draft}
          fresh={!open}
          run={place.run}
          onGone={(said) => {
            const left = live.filter((each) => each !== open);
            schedulePlace.set({ item: left[Math.min(live.indexOf(open!), left.length - 1)]?.id, turn: "list" });
            setGone(said);
          }}
        />
      )}
      <Dialog open={deleting !== null} onOpenChange={(open) => !open && setDeleting(null)}>
        <DialogContent showCloseButton={false}>{deleting && <DeleteForm rows={deleting} onClose={() => setDeleting(null)} />}</DialogContent>
      </Dialog>
    </TwoUp>
  );
}

const Failed = ({ error, action, onAction }: { error: string; action: ReactNode; onAction: () => void }) => (
  <ErrorLine
    className="px-4.5 pb-2"
    size="sm"
    wrap
    error={error}
    actions={
      <Button variant="link-blue" size="inline" onClick={onAction}>
        {action}
      </Button>
    }
  />
);

/** The open schedule's page, or its run in its place. */
function Item({ each, fresh, run, onGone }: { each: Schedule; fresh: boolean; run?: string; onGone: (gone: Gone) => void }) {
  const { rows } = useDaemon();
  const ran = ranOf(each, rows as SessionRow[] | null);
  const held = useHeld(each, fresh);
  const open = run === undefined ? undefined : ran.find((one) => one.row && (run === LAST || runKey(one) === run));
  // A level in or out fades in; opening the page on a run, or going from one schedule to another, doesn't.
  const deep = useRef(Boolean(open));
  const enter = deep.current !== Boolean(open);
  useLayoutEffect(() => void (deep.current = Boolean(open)));
  // How the page was left as a run opened.
  const left = useRef<Left>({});
  const go = (run?: string) => schedulePlace.set({ item: each.id, run, turn: "item" });
  if (open)
    return (
      <RunView
        key={open.run.session}
        schedule={each}
        name={nameIn(each)}
        ran={ran}
        run={open}
        unmerged={unmergedIn(held, ran, open)}
        enter={enter}
        onBack={() => go()}
        onAgain={() => (runSchedule(each.id), go(LAST))}
        onSwitch={() => setScheduleOn(each.id, !each.on || Boolean(each.archived))}
      />
    );
  return (
    <Editor
      saved={each}
      fresh={fresh}
      ran={ran}
      held={held}
      enter={enter}
      left={left}
      back={
        <span className="hidden @max-card-one-row/two-up:flex">
          <TooltipIconButton tooltip={W.schedules} size="icon-md" onClick={() => schedulePlace.set({ item: each.id, turn: "list" })}>
            <ArrowLeft />
          </TooltipIconButton>
        </span>
      }
      onRun={(run) => go(runKey(run))}
      onGone={onGone}
    />
  );
}
