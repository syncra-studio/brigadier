import type { ReactNode } from "react";

import { useNow } from "../accounts/api";
import { Button } from "../components/button";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "../components/context-menu";
import { cx } from "../components/cx";
import { DropdownMenuItem, DropdownMenuSeparator } from "../components/menu";
import { NavRow } from "../components/nav";
import { type Row, useDaemonProjects, useRows } from "../daemon";
import { Chat, FolderPlus, PauseCircle, PlayCircle, Plus, SidebarSpinner, Warning } from "../icons";
import { Clock } from "../icons/source";
import { HoverCard } from "../pull-requests/hover-card";
import { newSchedule, openScheduled } from "../scheduled/route";
import { runSchedule, setScheduleOn, useScheduled } from "../scheduled/store";
import { placeOf } from "./drop";
import { ALL } from "./here";
import { AutoFolder, closedIn, FromSpace, openChat, QuietLine, WaitsMark } from "./live-parts";
import { stepIn } from "./row";
import { newFolder, useSpaces } from "./spaces";
import type { SessionRow } from "./words";
import { rankSchedules, type ScheduleStand } from "../../../shared/live-folders";
import { atWords, endWords, flagValue, runTime, runWords, SCHEDULE_WORDS, soonWords, tookWords, whenWords } from "../../../shared/scheduled";
import type { Schedule, ScheduleRun } from "../../../shared/schedules";
import type { Folder, Space } from "../../../shared/spaces";

/*
 * Scheduled, a folder a slide has by itself: a space's are its projects' schedules, the Inbox's every one; none where
 * there are none. And a schedule's runs kept in a folder of their own. Both read off the schedules as Rust keeps them.
 */

/** "Next run tomorrow at 09:00 · Weekdays", or "Paused · Weekdays". */
const nextWords = (schedule: Schedule) => {
  const when = whenWords(schedule.when).replace(/ at [^,]*$/, "");
  return `${schedule.on && schedule.next ? `Next run ${atWords(schedule.next)}` : SCHEDULE_WORDS.paused} · ${when}`;
};

/** How it stands at a glance, the shape beside a row's name. */
function StandMark({ stand }: { stand: ScheduleStand }) {
  if (stand === "needs") return <WaitsMark />;
  if (stand === "running") return <SidebarSpinner role="img" aria-label="Running" className="size-icon-md text-foreground motion-safe:animate-row-spin" />;
  if (stand === "failed") return <Warning aria-label="The last run failed" className="size-icon-md text-destructive" />;
  return <Clock aria-hidden className="text-faint-foreground" />;
}

/** A schedule's runs folder, tied to its project (Rust's pick), a loose one's in `space`; Untitled not asked. */
export const keepRuns = (schedule: Schedule, space: string, project: string | null) =>
  newFolder({ space, project, parent: null, place: Date.now() }, [], { name: schedule.name, live: { kind: "runs", schedule: schedule.id } });

/** Its runs' chats still there, newest first, each with the run it shows. */
function chatsOf(schedule: Schedule, rows: Row[]): { run: ScheduleRun; row: Row }[] {
  const seen = new Set<string>();
  return schedule.runs.flatMap((run) => {
    const row = run.session && !seen.has(run.session) && rows.find((each) => each.id === run.session && !each.archived);
    return row ? (seen.add(row.id), [{ run, row }]) : [];
  });
}

function ScheduleItems({ schedule, latest }: { schedule: Schedule; latest: Row | undefined }) {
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
        {schedule.on ? "Pause" : "Resume"}
      </DropdownMenuItem>
      <DropdownMenuItem onClick={() => openScheduled(schedule.id)}>
        <Clock />
        Open schedule
      </DropdownMenuItem>
    </>
  );
}

/** How a run went: "Done · 6 min", "Skipped, the last run was still working", or how its chat stands now. */
function wentWords(run: ScheduleRun, stand?: ScheduleStand): string {
  const words = runWords(run);
  if (words && !run.session) return words;
  const how = stand === "needs" ? SCHEDULE_WORDS.waiting : stand === "running" ? "Running" : run.how === "done" ? "Done" : run.how ? endWords(run.how) : "Started";
  return run.took && run.how ? `${how} · ${tookWords(run.took)}` : how;
}

type Listed = ReturnType<typeof rankSchedules<Row>>[number];

/** Its card: where and when it runs, how the last run went, its newest chats, and what can be done. */
function ScheduleCard({ schedule, stand, space, place, chats }: Listed & { space: Space | undefined; place: string; chats: { run: ScheduleRun; row: Row }[] }) {
  const last = schedule.runs[0];
  return (
    <>
      <span className="line-clamp-2 text-sm text-foreground">{schedule.name}</span>
      <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
        {space && <FromSpace space={space} />}
        <span className="truncate">{space ? `${space.name} · ${place}` : place}</span>
      </span>
      <span className="text-xs text-muted-foreground">{nextWords(schedule)}</span>
      {last ? (
        <span className="flex flex-col gap-0.5 text-xs text-muted-foreground">
          <span className={cx(stand === "failed" && "text-destructive")}>
            {runTime(last.due)} · {wentWords(last, stand)}
          </span>
          {last.said && <span className="line-clamp-2 text-faint-foreground">{last.said}</span>}
        </span>
      ) : (
        <span className="text-xs text-faint-foreground">{SCHEDULE_WORDS.noRuns}</span>
      )}
      {chats.slice(0, 3).map(({ run, row }) => (
        <Button key={row.id} variant="soft" size="xs" className="max-w-full self-start" onClick={() => openChat(row.id)}>
          <Chat />
          <span className="truncate">
            {runTime(run.due)} · {row.title || "Untitled"}
          </span>
        </Button>
      ))}
      <span className="flex flex-wrap gap-1 pt-1">
        <Button variant="soft" size="xs" onClick={() => runSchedule(schedule.id)}>{SCHEDULE_WORDS.runNow}</Button>
        <Button variant="soft" size="xs" onClick={() => setScheduleOn(schedule.id, !schedule.on)}>{schedule.on ? "Pause" : "Resume"}</Button>
        <Button variant="soft" size="xs" onClick={() => openScheduled(schedule.id)}>Open schedule</Button>
      </span>
    </>
  );
}

/** One schedule; a click opens its run that waits or is under way, else the schedule with its runs. */
function ScheduleRow({ listed, badged }: { listed: Listed; badged: boolean }) {
  const { schedule, stand, run } = listed;
  const now = useNow();
  const rows = useRows() ?? [];
  const projects = useDaemonProjects();
  const { list, folders, ofProject } = useSpaces();
  const project = projects?.find((each) => each.id === flagValue(schedule.start, "--project"));
  const space = project && list.find((each) => each.id === ofProject(project));
  const chats = chatsOf(schedule, rows);
  const kept = folders.some((each) => each.live?.kind === "runs" && each.live.schedule === schedule.id);
  const words: Record<ScheduleStand, string> = { needs: "Needs you", running: "Running", failed: "Failed", next: schedule.next ? soonWords(schedule.next, now) : "", paused: SCHEDULE_WORDS.paused };
  return (
    <ContextMenu>
      <ContextMenuTrigger render={<li data-flip={`s:${schedule.id}`} className="group/row" />}>
        <HoverCard beside card={<ScheduleCard {...listed} space={space} place={project?.name ?? SCHEDULE_WORDS.noProject} chats={chats} />}>
          <NavRow {...stepIn(1)} onClick={() => (run ? openChat(run.id) : openScheduled(schedule.id))}>
            <StandMark stand={stand} />
            <span className="min-w-0 flex-1 truncate">{schedule.name}</span>
            {badged && space && <FromSpace space={space} />}
            <span className={cx("shrink-0 text-xs tabular-nums", stand === "failed" ? "text-destructive" : stand === "needs" ? "text-group-yellow" : "text-faint-foreground")}>{words[stand]}</span>
          </NavRow>
        </HoverCard>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ScheduleItems schedule={schedule} latest={chats[0]?.row} />
        {!kept && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={() => void keepRuns(schedule, space?.id ?? list[0]!.id, project?.id ?? null)}>
              <FolderPlus />
              Add as live folder
            </DropdownMenuItem>
          </>
        )}
      </ContextMenuContent>
    </ContextMenu>
  );
}

const closed = closedIn("scheduled.folded");

export function ScheduledFolder({ space }: { space: string }) {
  const projects = useDaemonProjects();
  const rows = useRows();
  const { ofProject } = useSpaces();
  const { schedules } = useScheduled();
  const inside = (each: Schedule) => {
    const project = projects?.find((one) => one.id === flagValue(each.start, "--project"));
    return space === ALL || (project && ofProject(project) === space);
  };
  const listed = rankSchedules(projects ? (schedules ?? []).filter(inside) : [], rows ?? []);
  const open = !closed.use().includes(space);
  const top = listed[0]?.stand;
  return (
    <AutoFolder
      kind="runs"
      title={SCHEDULE_WORDS.title}
      shown={listed.length > 0}
      ready={Boolean(schedules && projects)}
      open={open}
      onToggle={() => closed.toggle(space)}
      count={listed.length}
      mark={(top === "needs" || top === "running") && <StandMark stand={top} />}
      menu={
        <>
          <DropdownMenuItem onClick={() => openScheduled()}>
            <Clock />
            Open Scheduled
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => newSchedule()}>
            <Plus />
            {SCHEDULE_WORDS.new}
          </DropdownMenuItem>
        </>
      }
    >
      {listed.map((each) => <ScheduleRow key={each.schedule.id} listed={each} badged={space === ALL} />)}
    </AutoFolder>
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
