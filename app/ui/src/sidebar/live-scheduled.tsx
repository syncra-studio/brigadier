import { type ReactNode, useState } from "react";

import { useNow } from "../accounts/api";
import { Button } from "../components/button";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "../components/context-menu";
import { cx } from "../components/cx";
import { DropdownMenuItem, DropdownMenuSeparator } from "../components/menu";
import { NavRow } from "../components/nav";
import { type Row, useDaemonProjects, useRows } from "../daemon";
import { Archive, Chat, ChevronRight, DotsHorizontal, FolderPlus, PauseCircle, Pencil, PlayCircle, Plus, SidebarSpinner, Warning } from "../icons";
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
import { archive, keptUnread, restore } from "./actions";
import { RowMenuItems } from "./menu";
import { Clock } from "../icons/source";
import { HoverCard } from "../pull-requests/hover-card";
import { editInPage, newSchedule, openScheduled, openWaiting, useWaiting, waitingOf } from "../scheduled/route";
import { deleteSchedule, editSchedule, hideSchedule, runSchedule, setScheduleOn, useScheduled } from "../scheduled/store";
import { placeOf } from "./drop";
import { ALL } from "./here";
import { AutoFolder, closedIn, Drawer, FromSpace, openChat, QuietLine, WaitsMark } from "./live-parts";
import { HIDE_ON_HOVER, SidebarMark, stepIn } from "./row";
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
 * Archive on a schedule's row: it leaves at once and its chats go to Archived, with Undo while the toast shows; Rust
 * deletes the schedule once it's gone.
 */
function archiveSchedule(schedule: Schedule, rows: Row[]) {
  hideSchedule(schedule.id, true);
  leaveIfOpen(rows.map((row) => row.id));
  if (waitingOf(window.location.hash) === schedule.id) window.location.hash = "";
  for (const row of rows) archive(row);
  let undone = false;
  const toast = toastManager.add({
    title: SCHEDULE_WORDS.archived,
    type: "neutral",
    timeout: 4000,
    data: {
      actions: [
        {
          label: SCHEDULE_WORDS.undo,
          run: () => {
            undone = true;
            toastManager.close(toast);
            hideSchedule(schedule.id, false);
            for (const row of rows) restore(row);
          },
        },
      ],
    },
    onClose: () => void (undone || (deleteSchedule(schedule.id), hideSchedule(schedule.id, false))),
  });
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

// Hovered, its two actions take the mark's place, as a chat row's.
const ROOM = "group-hover/row:pe-16 group-has-focus-visible/row:pe-16 group-has-data-popup-open/row:pe-16";
const SLOT = "flex h-5 shrink-0 items-center";

/** How long a run has been going, from when it started: "4 min". */
const goingWords = (since: number, now: number) => tookWords(Math.max(now - since, 60_000));

/**
 * One schedule, as a chat row: a click opens its run that waits or works, else its newest, else the wait before its
 * first. Its chevron unfolds its older runs under it. Its menu is a chat's, on its newest run, with the schedule's own
 * first; Archive and Delete take the schedule with every chat it started.
 */
function ScheduleRow({ listed, badged, active, row }: { listed: Listed; badged: boolean; active: string | null; row: RowOf }) {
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
  const here = opens ? active === opens.id : waiting === schedule.id;
  const kept = folders.some((each) => each.live?.kind === "runs" && each.live.schedule === schedule.id);
  // Older runs: their chats, and quiet lines for the runs that started none.
  const seen = new Set(opens ? [opens.id] : []);
  const older = schedule.runs.flatMap((each): ReactNode[] => {
    const chat = each.session && chats.find((one) => one.row.id === each.session)?.row;
    if (chat) return seen.has(chat.id) ? [] : (seen.add(chat.id), [row({ ...chat, title: runTime(each.ran ?? each.due) }, false, 2)]);
    const words = each.session ? null : runWords(each);
    return words ? [<QuietLine key={each.due} id={`${schedule.id}:${each.due}`} depth={2} title={words}>{`${runTime(each.due)} · ${words.split(",")[0]}`}</QuietLine>] : [];
  });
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
      <span className={cx(SLOT, "pe-0.5 text-xs text-faint-foreground tabular-nums")}>{schedule.on && schedule.next ? soonWords(schedule.next, now) : SCHEDULE_WORDS.paused}</span>
    );
  const archiveItem = (
    <DropdownMenuItem onClick={() => archiveSchedule(schedule, live)}>
      <Archive />
      Archive
    </DropdownMenuItem>
  );
  const deleteItem = (
    <DropdownMenuItem variant="destructive" onClick={() => setDeleting(true)}>
      <Trash />
      {SCHEDULE_WORDS.delete}
    </DropdownMenuItem>
  );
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
      {chats[0] ? (
        <RowMenuItems row={chats[0].row} project={project} onRename={() => setRenaming(true)} end={<>{archiveItem}{deleteItem}</>} />
      ) : (
        <>
          <DropdownMenuItem onClick={() => setRenaming(true)}>
            <Pencil />
            Rename
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          {deleteItem}
        </>
      )}
    </>
  );
  const title = schedule.name;
  return (
    <li data-flip={`s:${schedule.id}`}>
      <ContextMenu>
        <ContextMenuTrigger render={<div data-schedule={schedule.id} className="group/row relative" />}>
          <HoverCard beside card={<ScheduleCard {...listed} space={space} place={project?.name ?? SCHEDULE_WORDS.noProject} chats={chats} />}>
            <NavRow aria-current={here ? "page" : undefined} {...stepIn(1)} className={cx("pe-1.5 page-current:font-semibold", ROOM)} onClick={() => (opens ? openChat(opens.id) : openWaiting(schedule.id))}>
              {older.length > 0 ? (
                <span
                  role="button"
                  aria-label={unfolded ? SCHEDULE_WORDS.olderHide : SCHEDULE_WORDS.olderShow}
                  aria-expanded={unfolded}
                  onClick={(event) => (event.stopPropagation(), setUnfolded(!unfolded))}
                  className="-ms-0.5 flex size-icon-lg shrink-0 cursor-pointer items-center justify-center rounded-xs text-faint-foreground hover:text-foreground"
                >
                  <ChevronRight className={cx("size-icon-sm transition-transform motion-reduce:transition-none", unfolded && "rotate-90")} />
                </span>
              ) : (
                <Clock aria-hidden className="size-icon-md shrink-0 text-muted-foreground" />
              )}
              <span className="min-w-0 flex-1 truncate">{title}</span>
              {badged && space && <FromSpace space={space} />}
              <span className={cx("me-0.5 flex shrink-0 empty:hidden", HIDE_ON_HOVER)}>{end}</span>
            </NavRow>
          </HoverCard>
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
                <TooltipTrigger render={<RowAction thread aria-label="Archive" onClick={() => archiveSchedule(schedule, live)} />}>
                  <Archive />
                </TooltipTrigger>
                <TooltipContent side="bottom">Archive</TooltipContent>
              </Tooltip>
            )}
          </RowActionsSlot>
        </ContextMenuTrigger>
        <ContextMenuContent>{items}</ContextMenuContent>
      </ContextMenu>
      {older.length > 0 && (
        <Drawer open={unfolded} under>
          <ul className="flex flex-col gap-px">{older}</ul>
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

const closed = closedIn("scheduled.folded");

export function ScheduledFolder({ space, active, row }: { space: string; active: string | null; row: RowOf }) {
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
      {listed.map((each) => <ScheduleRow key={each.schedule.id} listed={each} badged={space === ALL} active={active} row={row} />)}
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
