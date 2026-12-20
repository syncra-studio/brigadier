import { type ReactNode, useState } from "react";

import { useNow } from "../accounts/api";
import { Button } from "../components/button";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "../components/context-menu";
import { cx } from "../components/cx";
import { DropdownMenuItem, DropdownMenuSeparator } from "../components/menu";
import { NavRow } from "../components/nav";
import { type Row, useDaemonProjects, useRows } from "../daemon";
import { Archive, Chat, ChevronRight, DotsHorizontal, EyeOff, FolderPlus, PauseCircle, Pencil, PlayCircle, Plus, SidebarSpinner, Warning } from "../icons";
import { Stop, Trash } from "../icons/thread";
import { ConfirmDialog } from "../components/confirm-dialog";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "../components/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "../components/menu";
import { Input } from "../components/input";
import { RowAction, RowActionsSlot } from "../components/row-action";
import { showToast, toastManager } from "../components/toast";
import { Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip";
import { errorText, run } from "../onboarding/api";
import { leaveIfOpen } from "../sessions/archive";
import { deleteRows } from "../sessions/archived";
import { archive, keptUnread, restore, unread } from "./actions";
import { Clock } from "../icons/source";
import { editInPage, newSchedule, openScheduled, openWaiting, useWaiting, waitingOf } from "../scheduled/route";
import { archiveSchedule, deleteSchedule, editSchedule, runSchedule, setScheduleOn, useScheduled } from "../scheduled/store";
import { placeOf } from "./drop";
import { AutoFolder, Drawer, openChat, QuietLine, WaitsMark } from "./live-parts";
import { HIDE_ON_HOVER, SidebarMark, stepIn } from "./row";
import { hideLive, newFolder, useSpaces } from "./spaces";
import type { SessionRow } from "./words";
import { rankSchedules, type ScheduleStand } from "../../../shared/live-folders";
import { atWords, endWords, flagValue, runTime, runWords, SCHEDULE_WORDS, soonWords, tookWords, whenWords } from "../../../shared/scheduled";
import type { Schedule, ScheduleRun } from "../../../shared/schedules";
import type { Folder } from "../../../shared/spaces";

/*
 * Scheduled, a folder a space has by itself: its projects' schedules, and the loose ones whose chats start in it; none
 * where there are none. And a schedule's runs kept in a folder of their own. Both read off the schedules as Rust keeps them.
 */

/** "Next run tomorrow at 09:00 · Weekdays", or "Paused · Weekdays". */
const nextWords = (schedule: Schedule) => {
  const when = whenWords(schedule.when).replace(/ at [^,]*$/, "");
  return `${schedule.on && schedule.next ? `Next run ${atWords(schedule.next)}` : SCHEDULE_WORDS.paused} · ${when}`;
};

/** How it stands at a glance, the shape beside a row's name. */
function StandMark({ stand }: { stand: ScheduleStand }) {
  if (stand === "needs") return <WaitsMark />;
  if (stand === "running")
    return (
      <span role="img" aria-label="Running" className="inline-flex motion-safe:animate-row-spin will-change-transform">
        <SidebarSpinner className="size-icon-md text-foreground" />
      </span>
    );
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

/**
 * Archive on a schedule's row: Rust keeps it archived, out of the sidebar and never run, and its chats go to Archived,
 * with Undo while the toast shows. Scheduled lists it under Archived, where resuming it brings it back.
 */
function archiveRuns(schedule: Schedule, rows: Row[]) {
  archiveSchedule(schedule.id, true);
  leaveIfOpen(rows.map((row) => row.id));
  if (waitingOf(window.location.hash) === schedule.id) window.location.hash = "";
  for (const row of rows) archive(row);
  const toast = toastManager.add({
    title: SCHEDULE_WORDS.archived,
    type: "neutral",
    data: {
      actions: [
        {
          label: SCHEDULE_WORDS.undo,
          run: () => {
            toastManager.close(toast);
            archiveSchedule(schedule.id, false);
            for (const row of rows) restore(row);
          },
        },
      ],
    },
  });
}

type Listed = ReturnType<typeof rankSchedules<Row>>[number];

// Hovered, its two actions take the mark's place, as a chat row's.
const ROOM = "group-hover/row:pe-16 group-has-focus-visible/row:pe-16 group-has-data-popup-open/row:pe-16";
const SLOT = "flex h-5 shrink-0 items-center";

/** How long a run has been going, from when it started: "4 min". */
const goingWords = (since: number, now: number) => tookWords(Math.max(now - since, 60_000));

/**
 * One schedule, as a chat row: a click opens its run that waits or works, else its newest, else the wait before its
 * first. With more runs than one it is a folder: a click unfolds them all under it, newest first. Its menu is the
 * schedule's own, each run keeping a chat's; Archive and Delete take the schedule with every chat it started.
 */
function ScheduleRow({ listed, active, row }: { listed: Listed; active: string | null; row: RowOf }) {
  const { schedule, stand, run } = listed;
  const now = useNow();
  const rows = useRows() ?? [];
  const projects = useDaemonProjects();
  const { list, folders, ofProject } = useSpaces();
  const waiting = useWaiting();
  const [unfolded, setUnfolded] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const project = projects?.find((each) => each.id === flagValue(schedule.start, "--project"));
  const space = project && list.find((each) => each.id === ofProject(project));
  const chats = chatsOf(schedule, rows);
  // Every chat it started, past the runs Rust keeps and archived ones too: Archive and Delete take them all.
  const all = rows.filter((each) => each.schedule === schedule.id);
  const live = all.filter((each) => !each.archived);
  const keptId = keptUnread.use();
  const opens = run ?? chats[0]?.row;
  // Each run: its chat, or a quiet line for one that started none.
  const seen = new Set<string>();
  const runs = schedule.runs.flatMap((each): ReactNode[] => {
    const chat = each.session && chats.find((one) => one.row.id === each.session)?.row;
    if (chat) return seen.has(chat.id) ? [] : (seen.add(chat.id), [row({ ...chat, title: runTime(each.ran ?? each.due) }, false, 2)]);
    const words = each.session ? null : runWords(each);
    return words ? [<QuietLine key={each.due} id={`${schedule.id}:${each.due}`} depth={2} title={words}>{`${runTime(each.due)} · ${words.split(",")[0]}`}</QuietLine>] : [];
  });
  const folder = runs.length > (opens ? 1 : 0);
  const here = !folder && (opens ? active === opens.id : waiting === schedule.id);
  const kept = folders.some((each) => each.live?.kind === "runs" && each.live.schedule === schedule.id);
  const going = stand === "running" && run ? (schedule.runs.find((each) => each.session === run.id)?.ran ?? run.sent) : null;
  const end =
    going !== null ? (
      <span className={cx(SLOT, "gap-1.5 text-xs text-faint-foreground tabular-nums")}>
        {goingWords(going, now)}
        <StandMark stand="running" />
      </span>
    ) : stand === "needs" || stand === "failed" ? (
      <span className={SLOT}>
        <StandMark stand={stand} />
      </span>
    ) : chats[0]?.row.mark === "unread" && (!here || keptId === chats[0].row.id) ? (
      <SidebarMark mark="unread" label="Unread" />
    ) : (
      <span className={cx(SLOT, "pe-0.5 text-xs text-faint-foreground tabular-nums")}>{stand === "stopped" ? endWords("stopped") : schedule.on && schedule.next ? soonWords(schedule.next, now) : SCHEDULE_WORDS.paused}</span>
    );
  const newest = chats[0]?.row;
  const items = (
    <>
      <ScheduleItems schedule={schedule} />
      {!kept && (
        <DropdownMenuItem onClick={() => void keepRuns(schedule, space?.id ?? list[0]!.id, project?.id ?? null)}>
          <FolderPlus />
          Add as live folder
        </DropdownMenuItem>
      )}
      <DropdownMenuSeparator />
      {newest && newest.finished > 0 && (
        <DropdownMenuItem onClick={() => unread(newest, newest.mark !== "unread")}>
          <span aria-hidden className="flex size-icon-md items-center justify-center">
            <span className="size-1.5 rounded-capsule bg-link" />
          </span>
          {newest.mark === "unread" ? "Mark read" : "Mark unread"}
        </DropdownMenuItem>
      )}
      <DropdownMenuItem onClick={() => setRenaming(true)}>
        <Pencil />
        Rename
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      {live.length > 0 && (
        <DropdownMenuItem onClick={() => archiveRuns(schedule, live)}>
          <Archive />
          Archive
        </DropdownMenuItem>
      )}
      <DropdownMenuItem variant="destructive" onClick={() => setDeleting(true)}>
        <Trash />
        {SCHEDULE_WORDS.delete}
      </DropdownMenuItem>
    </>
  );
  const title = schedule.name;
  return (
    <li data-flip={`s:${schedule.id}`}>
      <ContextMenu>
        <ContextMenuTrigger render={<div data-schedule={schedule.id} className="group/row relative" />}>
            <NavRow aria-current={here ? "page" : undefined} {...stepIn(1)} className={cx("pe-1.5", ROOM)} aria-expanded={folder ? unfolded : undefined} onClick={() => (folder ? setUnfolded(!unfolded) : opens ? openChat(opens.id) : openWaiting(schedule.id))}>
              {folder ? (
                <span aria-hidden className="-ms-0.5 flex size-icon-lg shrink-0 items-center justify-center text-faint-foreground">
                  <ChevronRight className={cx("size-icon-sm transition-transform motion-reduce:transition-none", unfolded && "rotate-90")} />
                </span>
              ) : (
                <Clock aria-hidden className="size-icon-md shrink-0 text-muted-foreground" />
              )}
              <span className="min-w-0 flex-1 truncate">{title}</span>
              <span className={cx("me-0.5 flex shrink-0 empty:hidden", HIDE_ON_HOVER)}>{end}</span>
            </NavRow>
          <RowActionsSlot thread>
            {going !== null && run ? (
              <Tooltip>
                <TooltipTrigger render={<RowAction thread aria-label={SCHEDULE_WORDS.stop} onClick={() => void stopRun(run.id)} />}>
                  <Stop />
                </TooltipTrigger>
                <TooltipContent side="bottom">{SCHEDULE_WORDS.stop}</TooltipContent>
              </Tooltip>
            ) : null}
            <DropdownMenu modal={false}>
              <DropdownMenuTrigger render={<RowAction thread aria-label={`${title} actions`} />}>
                <DotsHorizontal />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start">{items}</DropdownMenuContent>
            </DropdownMenu>
            {going === null && live.length > 0 && (
              <Tooltip>
                <TooltipTrigger render={<RowAction thread aria-label="Archive" onClick={() => archiveRuns(schedule, live)} />}>
                  <Archive />
                </TooltipTrigger>
                <TooltipContent side="bottom">Archive</TooltipContent>
              </Tooltip>
            )}
          </RowActionsSlot>
        </ContextMenuTrigger>
        <ContextMenuContent>{items}</ContextMenuContent>
      </ContextMenu>
      {folder && (
        <Drawer open={unfolded} under>
          <ul className="flex flex-col gap-px">{runs}</ul>
        </Drawer>
      )}
      {renaming && <RenameSchedule schedule={schedule} onClose={() => setRenaming(false)} />}
      <ConfirmDialog
        open={deleting}
        onOpenChange={setDeleting}
        title={SCHEDULE_WORDS.deleteTitle}
        description={`“${title}” ${SCHEDULE_WORDS.deletedWithRuns(all.length)}`}
        confirm={SCHEDULE_WORDS.delete}
        destructive
        onConfirm={() => {
          setDeleting(false);
          if (waitingOf(window.location.hash) === schedule.id) window.location.hash = "";
          deleteSchedule(schedule.id);
          deleteRows(all);
        }}
      />
    </li>
  );
}

/** Stops a run, as the chat's own Stop; why it couldn't, in a toast. */
const stopRun = (id: string) => run(["stop", id]).then((reply) => !reply.ok && showToast(String(reply.error ?? "Couldn't stop it."), { tone: "error" }), (error: unknown) => showToast(errorText(error), { tone: "error" }));

/** Rename on a schedule's row names the schedule. */
function RenameSchedule({ schedule, onClose }: { schedule: Schedule; onClose: () => void }) {
  const [name, setName] = useState(schedule.name);
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <form
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            const named = name.trim();
            if (named && named !== schedule.name) editSchedule(schedule.id, { name: named });
            onClose();
          }}
        >
          <DialogHeader>
            <DialogTitle>Rename schedule</DialogTitle>
          </DialogHeader>
          <Input aria-label={SCHEDULE_WORDS.name} value={name} autoFocus maxLength={200} onValueChange={setName} />
          <DialogFooter>
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit">Rename</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

type RowOf = (each: SessionRow, badged: boolean, indent?: number) => ReactNode;

export function ScheduledFolder({ space, active, row }: { space: string; active: string | null; row: RowOf }) {
  const projects = useDaemonProjects();
  const rows = useRows();
  const { list, ofProject } = useSpaces();
  const { schedules } = useScheduled();
  const inside = (each: Schedule) => {
    const project = projects?.find((one) => one.id === flagValue(each.start, "--project"));
    const own = flagValue(each.start, "--space");
    return space === (project ? ofProject(project) : (list.find((one) => one.id === own) ?? list[0]!).id);
  };
  const listed = rankSchedules(projects ? (schedules ?? []).filter((each) => !each.archived && inside(each)) : [], rows ?? []);
  const own = list.find((one) => one.id === space);
  const top = listed[0]?.stand;
  return (
    <AutoFolder
      kind="runs"
      space={space}
      title={SCHEDULE_WORDS.title}
      shown={listed.length > 0 && !own?.hidden_live?.includes("runs")}
      ready={Boolean(schedules && projects)}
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
          <DropdownMenuSeparator />
          <DropdownMenuItem onClick={() => void (own && hideLive(own, "runs", true))}>
            <EyeOff />
            Hide folder
          </DropdownMenuItem>
        </>
      }
    >
      {listed.map((each) => <ScheduleRow key={each.schedule.id} listed={each} active={active} row={row} />)}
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
