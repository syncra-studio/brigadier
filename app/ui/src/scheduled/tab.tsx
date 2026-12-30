import { projectOf, ranOf, runTitle } from "../../../shared/scheduled";
import type { Schedule } from "../../../shared/schedules";
import { Badge } from "./state";
import { useScheduled } from "./store";

/* A run's tab in the bar: what the run said once it's over, till then its schedule's name, with its project's badge. */

const scheduleOf = (schedules: Schedule[] | null, chat: string) => schedules?.find((each) => each.runs.some((run) => run.session === chat));

export function runTabTitle(schedules: Schedule[] | null, chat: string): string | undefined {
  const each = scheduleOf(schedules, chat);
  return each && runTitle(each, ranOf(each, null).find((one) => one.run.session === chat));
}
export const useRunTitle = (chat: string) => runTabTitle(useScheduled().schedules, chat);

export function RunTabIcon({ chat }: { chat: string }) {
  const each = scheduleOf(useScheduled().schedules, chat);
  return <Badge project={each ? projectOf(each) : ""} />;
}
