import { useNow } from "../accounts/api";
import { Button } from "../components/button";
import { Clock } from "../icons/source";
import { atWords, SCHEDULE_WORDS as W, whenWords } from "../../../shared/scheduled";
import type { Schedule } from "../../../shared/schedules";
import { editInPage, openScheduled } from "./route";
import { runSchedule, setScheduleOn, useScheduled } from "./store";

/** The slim bar over a schedule's chat: when it runs, Run now, Pause or Resume, Edit. */
function ScheduleBar({ schedule }: { schedule: Schedule }) {
  const now = useNow();
  return (
    <div className="flex h-11 shrink-0 items-center gap-2 border-b border-divider ps-4 pe-3 text-sm">
      <Clock aria-hidden className="size-icon-md shrink-0 text-muted-foreground" />
      <span className="min-w-0 truncate text-muted-foreground">
        {whenWords(schedule.when, now)}
        {!schedule.on || schedule.archived ? ` · ${W.paused}` : schedule.next && ` · Next run ${atWords(schedule.next, now)}`}
      </span>
      <span className="ms-auto flex shrink-0 items-center gap-1">
        <Button variant="soft" size="xs" onClick={() => runSchedule(schedule.id)}>
          {W.runNow}
        </Button>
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
