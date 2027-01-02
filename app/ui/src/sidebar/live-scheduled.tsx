import { type ReactNode, useSyncExternalStore } from "react";

import { DropdownMenuItem, DropdownMenuSeparator } from "../components/menu";
import { NavRow } from "../components/nav";
import { type Row, useDaemonProjects } from "../daemon";
import { Chat, EyeOff, PauseCircle, PlayCircle } from "../icons";
import { MenuArea, MenuButton, ScheduleItems as BriefItems } from "../scheduled/menus";
import { editInPage, openRun, openScheduled } from "../scheduled/route";
import { type Brief, useBriefs } from "../scheduled/state";
import { runSchedule, setScheduleOn, useScheduled } from "../scheduled/store";
import { PAGES } from "../shell/tab-kinds";
import { pageOwner, useTabs } from "../shell/tab-store";
import { placeOf } from "./drop";
import { AutoFolder, openChat, QuietLine, WaitsMark } from "./live-parts";
import { ProjectBadge, SidebarMark } from "./row";
import { hideLive, useSpaces } from "./spaces";
import type { SessionRow } from "./words";
import { atWords, flagValue, runTitle, runTime, runWords, SCHEDULE_WORDS, whenWords } from "../../../shared/scheduled";
import type { Schedule } from "../../../shared/schedules";
import type { Folder } from "../../../shared/spaces";

/* Scheduled, there by itself while a run has news; and a schedule's chats kept in a folder of their own, made from the sidebar's menu. */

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
          Open latest chat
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
        <PAGES.scheduled.icon className={PAGES.scheduled.ink} />
        {SCHEDULE_WORDS.edit}
      </DropdownMenuItem>
    </>
  );
}

/** A schedule's kept runs folder, as `useLive` takes it: its chats, and quiet lines for runs that started none, newest first; before its first, one that says so. */
export function useKeptRuns(folder: Folder, rows: SessionRow[], row: (each: SessionRow, badged: boolean, indent?: number) => ReactNode, depth: number) {
  const { schedules } = useScheduled();
  if (folder.live.kind !== "runs") return null;
  const id = folder.live.schedule;
  const schedule = schedules?.find((each) => each.id === id);
  // Short ("Skipped") with the reason on resting; a late one's chat says enough.
  const lines = (schedule?.runs ?? []).flatMap((run) => {
    const words = run.session ? null : runWords(run);
    return words ? [{ at: run.due, node: <QuietLine key={run.due} id={`${id}:${run.due}`} depth={depth} title={words}>{`${runTime(run.due)} · ${words.split(",")[0]}`}</QuietLine> }] : [];
  });
  const items = [...lines, ...rows.map((each) => ({ at: placeOf(each), node: row(each, folder.project === null, depth) }))].sort((a, b) => b.at - a.at).map((each) => each.node);
  const latest = rows.toSorted((a, b) => b.sent - a.sent)[0] as Row | undefined;
  if (!items.length) items.push(<QuietLine key="none" id={`empty:${folder.id}`} depth={depth}>{SCHEDULE_WORDS.noRuns}</QuietLine>);
  return { count: rows.length, tip: schedule && nextWords(schedule), items, menu: schedule && <ScheduleItems schedule={schedule} latest={latest} />, mark: null, gone: "The schedule stays, and its chats are still in it." };
}

const onHash = (listener: () => void) => (window.addEventListener("hashchange", listener), () => window.removeEventListener("hashchange", listener));
const RANK = { needs: 0, working: 1, new: 2 };

/** Whether a schedule is `space`'s: its project's space, else the loose one's own. */
export function useInside(space: string): (brief: Brief) => boolean {
  const projects = useDaemonProjects();
  const { list, ofProject } = useSpaces();
  return ({ each, project }) => {
    const at = projects?.find((one) => one.id === project);
    if (at) return ofProject(at) === space;
    const kept = flagValue(each.start, "--space");
    return (list.some((one) => one.id === kept) ? kept : list[0]?.id) === space;
  };
}

/** The space's schedules with news: one works, waits for you, or ended and wasn't opened yet. Read, its row leaves; with none, so does the folder. */
export function ScheduledFolder({ space }: { space: string }) {
  const briefs = useBriefs();
  const projects = useDaemonProjects();
  const own = useSpaces().list.find((one) => one.id === space);
  const inside = useInside(space);
  const shown = projects
    ? (briefs ?? [])
        .filter((brief) => !brief.each.archived && brief.news?.ran.row && inside(brief))
        .sort((a, b) => RANK[a.news!.kind] - RANK[b.news!.kind] || b.news!.ran.at - a.news!.ran.at)
    : [];
  const needs = shown.filter((brief) => brief.news!.kind === "needs").length;
  return (
    <AutoFolder
      kind="runs"
      space={space}
      title={SCHEDULE_WORDS.title}
      shown={shown.length > 0 && !own?.hidden_live?.includes("runs")}
      ready={Boolean(briefs && projects)}
      count={needs ? `${needs} ${needs === 1 ? "needs" : "need"} you` : shown.length}
      menu={
        <>
          <DropdownMenuItem onClick={() => openScheduled()}>
            <PAGES.scheduled.icon className={PAGES.scheduled.ink} />
            {SCHEDULE_WORDS.open}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onClick={() => void (own && hideLive(own, "runs", true))}>
            <EyeOff />
            Hide folder
          </DropdownMenuItem>
        </>
      }
    >
      {shown.map((brief) => (
        <NewsRow key={brief.each.id} brief={brief} />
      ))}
    </AutoFolder>
  );
}

/** A schedule with news, as a chat's row: it opens the run's chat in a tab of Scheduled. */
function NewsRow({ brief }: { brief: Brief }) {
  const { each, news, project } = brief;
  const { kind, ran } = news!;
  const chat = ran.row!.id;
  const at = useDaemonProjects()?.find((one) => one.id === project);
  const hash = useSyncExternalStore(onHash, () => window.location.hash);
  const { tabs, active } = useTabs(pageOwner("scheduled"));
  const front = hash === "#scheduled" && tabs.some((tab) => tab.id === active && tab.kind === "run" && tab.target === chat);
  const title = runTitle(each, ran);
  return (
    <MenuArea items={<BriefItems brief={brief} />} render={<li data-flip={`s:${each.id}`} className="relative" />}>
      <NavRow title={title === brief.name ? title : `${brief.name}\n${title}`} aria-current={front ? "page" : undefined} onClick={() => openRun(chat)} className="pe-8">
        <ProjectBadge id={at?.id} name={at?.name ?? null} icon={at?.icon} colour={at?.colour} />
        <span className="min-w-0 flex-1 truncate">{title}</span>
        {kind === "needs" ? <WaitsMark /> : kind === "working" ? <SidebarMark mark="working" label="Working" /> : ran.end === "failed" ? <SidebarMark mark="amber" label="Failed" row={ran.row!} /> : <SidebarMark mark="unread" label="Unread" />}
      </NavRow>
      <span data-keep-peek className="absolute inset-y-0 end-1 flex items-center">
        <MenuButton name={brief.name}>
          <BriefItems brief={brief} />
        </MenuButton>
      </span>
    </MenuArea>
  );
}
