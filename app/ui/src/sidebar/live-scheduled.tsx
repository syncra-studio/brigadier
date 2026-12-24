import type { ReactNode } from "react";

import { DropdownMenuItem } from "../components/menu";
import type { Row } from "../daemon";
import { Chat, PauseCircle, PlayCircle } from "../icons";
import { Clock } from "../icons/source";
import { editInPage } from "../scheduled/route";
import { runSchedule, setScheduleOn, useScheduled } from "../scheduled/store";
import { placeOf } from "./drop";
import { openChat, QuietLine } from "./live-parts";
import type { SessionRow } from "./words";
import { atWords, runTime, runWords, SCHEDULE_WORDS, whenWords } from "../../../shared/scheduled";
import type { Schedule } from "../../../shared/schedules";
import type { Folder } from "../../../shared/spaces";

/* A schedule's runs kept in a folder of their own, from when one could be made, read off the schedules as Rust keeps them. */

/** "Next run tomorrow at 09:00 · Weekdays", or "Paused · Weekdays". */
const nextWords = (schedule: Schedule) => {
  const when = whenWords(schedule.when).replace(/ at [^,]*$/, "");
  if (!schedule.on || schedule.archived) return `${SCHEDULE_WORDS.paused} · ${when}`;
  return schedule.next ? `Next run ${atWords(schedule.next)} · ${when}` : when;
};

/** A schedule's own: Run now, Pause or Resume, Edit schedule; `latest`, in a kept runs folder's menu, opens its newest run. */
function ScheduleItems({ schedule, latest }: { schedule: Schedule; latest?: Row | undefined }) {
  return (
    <>
      {latest && (
        <DropdownMenuItem onClick={() => openChat(latest.id)}>
          <Chat />
          Open latest run
        </DropdownMenuItem>
      )}
      <DropdownMenuItem onClick={() => runSchedule(schedule.id)}>
        <PlayCircle />
        {SCHEDULE_WORDS.runNow}
      </DropdownMenuItem>
      <DropdownMenuItem onClick={() => setScheduleOn(schedule.id, !schedule.on)}>
        {schedule.on ? <PauseCircle /> : <PlayCircle />}
        {schedule.on ? SCHEDULE_WORDS.pause : SCHEDULE_WORDS.resume}
      </DropdownMenuItem>
      <DropdownMenuItem onClick={() => editInPage(schedule.id)}>
        <Clock />
        {SCHEDULE_WORDS.edit}
      </DropdownMenuItem>
    </>
  );
}

/** A schedule's kept runs folder, as `useLive` takes it: its chats, and quiet lines for runs that started none, newest first. */
export function useKeptRuns(folder: Folder, rows: SessionRow[], row: (each: SessionRow, badged: boolean, indent?: number) => ReactNode, depth: number) {
  const { schedules } = useScheduled();
  if (folder.live?.kind !== "runs") return null;
  const id = folder.live.schedule;
  const schedule = schedules?.find((each) => each.id === id);
  // Short ("Skipped") with the reason on resting; a late one's chat says enough.
  const lines = (schedule?.runs ?? []).flatMap((run) => {
    const words = run.session ? null : runWords(run);
    return words ? [{ at: run.due, node: <QuietLine key={run.due} id={`${id}:${run.due}`} depth={depth} title={words}>{`${runTime(run.due)} · ${words.split(",")[0]}`}</QuietLine> }] : [];
  });
  const items = [...lines, ...rows.map((each) => ({ at: placeOf(each), node: row(each, folder.project === null, depth) }))].sort((a, b) => b.at - a.at).map((each) => each.node);
  const latest = rows.toSorted((a, b) => b.sent - a.sent)[0] as Row | undefined;
  return { count: rows.length, tip: schedule && nextWords(schedule), items, menu: schedule && <ScheduleItems schedule={schedule} latest={latest} />, mark: null, gone: "The schedule stays, and its runs go up a level." };
}
