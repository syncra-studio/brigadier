import { useEffect } from "react";

import { useNow } from "../accounts/api";
import { Button } from "../components/button";
import { EmptyState } from "../components/empty-state";
import { UserBubble } from "../components/thread/message";
import { useRows } from "../daemon";
import { PlayCircle } from "../icons";
import { Clock } from "../icons/source";
import { atWords, flagValue, SCHEDULE_WORDS as W, soonWords, whenWords } from "../../../shared/scheduled";
import type { Schedule } from "../../../shared/schedules";
import { editInPage, openScheduled, useWaiting } from "./route";
import { runSchedule, setScheduleOn, useScheduled } from "./store";

/** The slim bar over a schedule's chat, and over the wait before its first: when it runs, Run now, Pause or Resume, Edit. */
export function ScheduleBar({ schedule, waiting = false }: { schedule: Schedule; waiting?: boolean }) {
  const now = useNow();
  return (
    <div className="flex h-11 shrink-0 items-center gap-2 border-b border-divider ps-4 pe-3 text-sm">
      <Clock aria-hidden className="size-icon-md shrink-0 text-muted-foreground" />
      <span className="min-w-0 truncate text-muted-foreground">
        {whenWords(schedule.when, now)} · {schedule.on && schedule.next ? `Next run ${atWords(schedule.next, now)}` : W.paused}
      </span>
      <span className="ms-auto flex shrink-0 items-center gap-1">
        {!waiting && (
          <Button variant="soft" size="xs" onClick={() => runSchedule(schedule.id)}>
            {W.runNow}
          </Button>
        )}
        <Button variant="ghost" size="xs" onClick={() => setScheduleOn(schedule.id, !schedule.on)}>
          {schedule.on ? W.pause : W.resume}
        </Button>
        <Button variant="ghost" size="xs" onClick={() => editInPage(schedule.id)}>
          {W.editItem}
        </Button>
      </span>
    </div>
  );
}

/** Over a run's chat: its schedule's bar, while the schedule is there. */
export function RunBar({ id }: { id: string }) {
  const schedule = useScheduled().schedules?.find((each) => each.id === id);
  return schedule ? <ScheduleBar schedule={schedule} /> : null;
}

/** Over the chat that sets a schedule up: where it's kept, which no space lists. */
export function SetupBar() {
  return (
    <div className="flex h-11 shrink-0 items-center gap-2 border-b border-divider ps-4 pe-3 text-sm">
      <Clock aria-hidden className="size-icon-md shrink-0 text-muted-foreground" />
      <span className="min-w-0 truncate text-muted-foreground">{W.setupLine}</span>
      <Button variant="ghost" size="xs" className="ms-auto shrink-0" onClick={() => openScheduled()}>
        {W.open}
      </Button>
    </div>
  );
}

/** A schedule that hasn't run, in a chat's place: its message, when it first runs, and Run now. Its first run opens as it starts. */
export function ScheduleWaiting({ id }: { id: string }) {
  const { schedules } = useScheduled();
  const now = useNow();
  const schedule = schedules?.find((each) => each.id === id);
  const first = useRows()?.find((row) => row.schedule === id && !row.archived);
  // Not under a sheet, its Edit: only once the wait is what shows.
  const shown = useWaiting() === id;
  useEffect(() => void (first && shown && window.location.replace(`#thread/${encodeURIComponent(first.id)}`)), [first?.id, shown]);
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {schedules && !schedule ? (
          <EmptyState variant="centered" icon={Clock} title={W.gone} className="m-auto" />
        ) : (
          schedule && (
            <>
              <ScheduleBar schedule={schedule} waiting />
              <div className="min-h-0 flex-1 overflow-y-auto">
                <div className="mx-auto flex w-full max-w-reading flex-col gap-6 px-6 pt-8 pb-10">
                  <UserBubble keep={`wait:${id}`} text={flagValue(schedule.start, "--text") ?? ""} older />
                  <div className="flex flex-col items-center gap-2 pt-6 text-center">
                    <p className="text-sm text-foreground">{schedule.on && schedule.next ? W.firstRun(soonWords(schedule.next, now)) : W.paused}</p>
                    <p className="text-xs text-muted-foreground">{whenWords(schedule.when, now)}</p>
                    <Button variant="soft" size="sm" className="mt-1" onClick={() => runSchedule(schedule.id)}>
                      <PlayCircle />
                      {W.runNow}
                    </Button>
                  </div>
                </div>
              </div>
            </>
          )
        )}
    </div>
  );
}
