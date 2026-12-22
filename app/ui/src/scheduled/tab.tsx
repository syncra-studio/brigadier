import type { ReactNode } from "react";

import { useNow } from "../accounts/api";
import { Button } from "../components/button";
import { effortLabel } from "../components/composer/model-picker";
import { EmptyState } from "../components/empty-state";
import { ErrorLine } from "../components/error-line";
import { SettingsCard } from "../components/settings-card";
import { Skeleton } from "../components/skeleton";
import { KeyValueList } from "../components/stat";
import { useDaemon } from "../daemon";
import { Clock } from "../icons/source";
import { useModelGroups } from "../session/model";
import { Path, PathBar } from "../shell/path-bar";
import { closeTab, type Tab } from "../shell/tab-store";
import { atWords, flagValue, SCHEDULE_WORDS as W, soonWords, whenWords } from "../../../shared/scheduled";
import type { Schedule } from "../../../shared/schedules";
import { LEVEL_WORDS, MODEL_WORDS } from "../../../shared/session/composer";
import { ScheduleForm } from "./form";
import { NewSchedule } from "./new";
import { ScheduleActions, ScheduleBody } from "./page";
import { editingSchedules, openScheduled } from "./route";
import { dismissFailed, rereadScheduled, useScheduled } from "./store";

/** A schedule's tab: a new one, asked one step at a time, or the page of the one it has (with Edit in place). */
export function ScheduleTab({ owner, tab, active }: { owner: string; tab: Tab; active: boolean }) {
  const { schedules } = useScheduled();
  const editing = editingSchedules.use();
  if (tab.target) {
    const schedule = schedules?.find((each) => each.id === tab.target);
    if (schedule && editing.includes(schedule.id)) {
      const close = () => editingSchedules.set(editingSchedules.get().filter((id) => id !== schedule.id));
      return (
        <>
          <PathBar slot="schedule-path">
            <Path parts={[{ label: W.title, onClick: () => openScheduled() }, { label: schedule.name, onClick: close }, { label: W.editItem }]} />
          </PathBar>
          <div className="mx-auto flex min-h-0 w-full max-w-reading flex-1 flex-col">
            <ScheduleForm key={schedule.id} schedule={schedule} onClose={close} />
          </div>
        </>
      );
    }
    return <Page id={tab.target} onDeleted={() => closeTab(owner, tab.id)} />;
  }
  return (
    <>
      <PathBar slot="schedule-path">
        <Path parts={[{ label: W.title, onClick: () => openScheduled() }, { label: W.new }]} />
      </PathBar>
      <NewSchedule owner={owner} id={tab.id} active={active} />
    </>
  );
}

/** A schedule's own page: its next run, what it does and its runs, then how it's set. */
function Page({ id, onDeleted }: { id: string; onDeleted: () => void }) {
  const { daemon } = useDaemon();
  const { schedules, error, failed } = useScheduled();
  const now = useNow();
  const schedule = schedules?.find((each) => each.id === id);
  const bar = (
    <PathBar slot="schedule-path" end={schedule && <ScheduleActions schedule={schedule} onDeleted={onDeleted} />}>
      <Path parts={[{ label: W.title, onClick: () => openScheduled() }, ...(schedule ? [{ label: schedule.name }] : [])]} />
    </PathBar>
  );
  if (schedules && !schedule)
    return (
      <>
        {bar}
        <EmptyState variant="centered" icon={Clock} title={W.gone} className="m-auto" />
      </>
    );
  return (
    <>
      {bar}
      <div className="scroll-gutter-both min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-reading flex-col gap-3 px-6 pt-8 pb-10">
          {!daemon && <p role="status" className="text-center text-xs text-faint-foreground">{W.offline}</p>}
          {failed && <Failed error={W.failed(failed)} action={W.dismiss} onAction={dismissFailed} />}
          {schedule ? (
            <>
              <header className="flex flex-col items-center gap-1 pb-5 text-center">
                <h1 className="font-display text-2xl font-medium">{schedule.archived ? W.archived : !schedule.on ? W.paused : schedule.next ? W.firstRun(soonWords(schedule.next, now)) : schedule.name}</h1>
                <p className="text-sm text-quiet-foreground">{[whenWords(schedule.when, now), schedule.on && !schedule.archived && schedule.next && schedule.when.kind !== "once" && atWords(schedule.next, now)].filter(Boolean).join(" · ")}</p>
              </header>
              <ScheduleBody schedule={schedule} />
              <Settings schedule={schedule} />
            </>
          ) : error ? (
            <Failed error={`${W.loadFailed} ${error}`} action={W.retry} onAction={rereadScheduled} />
          ) : (
            <div aria-label={daemon ? "Loading the schedule" : W.offline} className="flex flex-col items-center gap-3">
              <Skeleton className="h-6 w-48" />
              <Skeleton className="h-4 w-64" />
              <Skeleton className="mt-5 h-20 w-full" />
            </div>
          )}
        </div>
      </div>
    </>
  );
}

const Failed = ({ error, action, onAction }: { error: string; action: ReactNode; onAction: () => void }) => (
  <ErrorLine size="sm" wrap error={error} actions={<Button variant="link-blue" size="inline" onClick={onAction}>{action}</Button>} />
);

/** What the rest of the page doesn't say: on what its runs work, and what they do while nobody watches. */
function Settings({ schedule }: { schedule: Schedule }) {
  const groups = useModelGroups();
  const flag = (name: string) => flagValue(schedule.start, name);
  const [model, effort, level] = [flag("--model"), flag("--effort"), flag("--level")];
  const named = groups?.find((group) => group.provider === flag("--backend"))?.models.find((each) => each.id === model)?.name ?? model;
  const said = LEVEL_WORDS.find((each) => each.level === level)?.label;
  return (
    <SettingsCard split={false} padded className="mt-3 shrink-0">
      <KeyValueList
        title={W.settings}
        items={[
          ...(named ? [{ label: MODEL_WORDS.title, value: [named, effort && effortLabel(effort), schedule.start.includes("--fast") && MODEL_WORDS.fast].filter(Boolean).join(" · ") }] : []),
          ...(said ? [{ label: W.permissions, value: said }] : []),
          { label: W.away, value: W.awayOf(schedule.decide ?? 0) },
          { label: W.limit, value: schedule.limit ? W.limitOf(schedule.limit) : W.noLimit },
          ...(schedule.start.includes("--overnight") ? [{ label: W.overnight, value: W.on }] : []),
        ]}
      />
    </SettingsCard>
  );
}
