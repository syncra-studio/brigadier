import { use, useEffect, useState } from "react";

import { Badge } from "../components/badge";
import { Button } from "../components/button";
import { ConfirmDialog } from "../components/confirm-dialog";
import { Dialog, DialogContent } from "../components/dialog";
import { ErrorLine } from "../components/error-line";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "../components/menu";
import { SettingsCard } from "../components/settings-card";
import { Skeleton } from "../components/skeleton";
import { Switch } from "../components/switch";
import { useDaemon } from "../daemon";
import { Archive, Branch, Bug, Chat, DotsHorizontal, HandRaised, ListBullets, PauseCircle, Play, PlayCircle } from "../icons";
import { Eye } from "../icons/settings";
import { BarChart } from "../icons/sidebar";
import { Clock } from "../icons/source";
import { EditPencil, Globe, Trash } from "../icons/thread";
import { Group, LibraryPage, LibraryRow, NoMatch, useTick } from "../notes/library";
import { ALL } from "../notes/route";
import { StarterCard } from "../notes/starters";
import { RowsHere } from "../session/thread";
import { useArchiveSplit } from "../sessions/archive";
import { DeleteForm } from "../sessions/archived";
import { allTabs, closeTab } from "../shell/tab-store";
import { useShown } from "../sidebar/actions";
import { CardButton } from "../sidebar/card-button";
import { WaitsMark } from "../sidebar/live";
import { openChat } from "../sidebar/live-parts";
import { ProjectBadge, RowMark } from "../sidebar/row";
import { type SessionRow, statusWords } from "../sidebar/words";
import type { Schedule } from "../../../shared/schedules";
import { atWords, flagValue, placeWords, SCHEDULE_STARTERS, SCHEDULE_WORDS as W, whenWords } from "../../../shared/scheduled";
import { editInPage, newSchedule, newScheduleFrom, openScheduled } from "./route";
import { Runs } from "./runs";
import { archiveSchedule, deleteSchedule, dismissFailed, editSchedule, rereadScheduled, runSchedule, setScheduleOn, useScheduled, useWaitingRuns } from "./store";

const STARTER_ICONS = [ListBullets, Bug, Branch, Globe, BarChart, Eye];
const projectOf = (schedule: Schedule) => flagValue(schedule.start, "--project") ?? "";
const sentence = (words: string) => words.charAt(0).toUpperCase() + words.slice(1);
const titleOf = (row: SessionRow) => row.title || "New chat";

/** The full-page Scheduled tab: search, project filter, New schedule, and Active / Paused / Archived rows. */
export function ScheduledPage({ active = true }: { active?: boolean }) {
  const { daemon } = useDaemon();
  const { schedules, error, failed } = useScheduled();
  useEffect(() => {
    if (daemon && active) rereadScheduled();
  }, [daemon, active]);
  const now = useTick();
  const waiting = useWaitingRuns();
  const [query, setQuery] = useState("");
  const [project, setProject] = useState<string>(ALL);
  const words = query.trim().toLowerCase();
  const here = schedules?.filter((each) => project === ALL || projectOf(each) === project);
  const found = here?.filter((each) => `${each.name} ${flagValue(each.start, "--text") ?? ""}`.toLowerCase().includes(words)) ?? [];
  const setups = useArchiveSplit(useShown(use(RowsHere))).live?.filter((row) => row.scheduling && !row.worker && (project === ALL || (row.project ?? "") === project)) ?? [];
  const settingUp = setups.filter((row) => titleOf(row).toLowerCase().includes(words)).sort((a, b) => b.sent - a.sent);
  const soonest = (a: Schedule, b: Schedule) => (a.next ?? 0) - (b.next ?? 0);
  const group = (title: string, list: Schedule[], end: (each: Schedule) => string) =>
    list.length > 0 && (
      <Group title={title}>
        {list.map((each) => (
          <ScheduleLine key={each.id} schedule={each} end={end(each)} waiting={waiting.some((run) => run.schedule === each.id)} now={now} />
        ))}
      </Group>
    );
  // Adopted setup chats (no turn) and skipped/missed entries (no ran) aren't real runs.
  const last = (each: Schedule) => {
    const ran = each.runs.find((run) => Boolean(run.turn) && run.ran !== undefined);
    return ran ? `Ran ${new Date(ran.ran!).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}` : W.noRuns;
  };
  return (
    <LibraryPage
      slot="scheduled-path"
      title={W.title}
      make={W.new}
      onMake={newSchedule}
      search="Search schedules"
      query={query}
      onQuery={setQuery}
      project={project}
      onProject={setProject}
      notice={
        <>
          {failed && <ErrorLine className="px-6 pb-2" size="sm" wrap error={W.failed(failed)} actions={<Button variant="link-blue" size="inline" onClick={dismissFailed}>{W.dismiss}</Button>} />}
          {!daemon && <p className="px-6 pb-2 text-xs text-faint-foreground">{W.offline}</p>}
        </>
      }
    >
      {settingUp.length > 0 && (
        <Group title={W.settingUp}>
          {settingUp.map((row) => (
            <SetupLine key={row.id} row={row} />
          ))}
        </Group>
      )}
      {schedules === null ? (
        error ? (
          <ErrorLine className="px-2" size="sm" wrap error={`${W.loadFailed} ${error}`} actions={<Button variant="link-blue" size="inline" onClick={rereadScheduled}>{W.retry}</Button>} />
        ) : (
          <div aria-label={daemon ? "Loading schedules" : W.offline} className="flex flex-col gap-3 px-2 py-1">
            <Skeleton className="h-9 w-full" />
            <Skeleton className="h-9 w-full" />
            <Skeleton className="h-9 w-3/4" />
          </div>
        )
      ) : here && found.length > 0 ? (
        <>
          {group("Active", found.filter((each) => each.on && !each.archived).toSorted(soonest), (each) => (each.next ? sentence(atWords(each.next, now)) : ""))}
          {group(W.paused, found.filter((each) => !each.on && !each.archived), last)}
          {group("Archived", found.filter((each) => each.archived), last)}
        </>
      ) : here && here.length > 0 ? (
        !settingUp.length && <NoMatch words="No schedules match." />
      ) : (
        !settingUp.length && (
          <div className="m-auto flex w-full max-w-lg flex-col gap-5 px-6">
            <div className="flex flex-col gap-1">
              <h1 className="text-lg font-semibold text-foreground">{W.none}</h1>
              <p className="text-sm text-quiet-foreground">{W.noneLine}</p>
            </div>
            <div className="grid grid-cols-2 gap-3">
              {SCHEDULE_STARTERS.map(({ name, line, prompt }, at) => (
                <StarterCard key={name} icon={STARTER_ICONS[at]!} name={name} line={line} onClick={() => newScheduleFrom(prompt)} />
              ))}
            </div>
          </div>
        )
      )}
    </LibraryPage>
  );
}

function SetupLine({ row }: { row: SessionRow }) {
  const [deleting, setDeleting] = useState<SessionRow[] | null>(null);
  const title = titleOf(row);
  const status =
    row.mark === "needs" ? <WaitsMark label={W.waiting} /> : row.mark === "amber" ? <RowMark mark="amber" label={statusWords(row) ?? ""} row={row} /> : row.mark === "working" ? W.setupWorking : W.notSaved;
  return (
    <LibraryRow
      mark={<Clock className="text-faint-foreground" />}
      name={title}
      typed={title}
      label="Setup chat"
      line={W.setupLine}
      project={row.project ?? ""}
      end={status}
      onOpen={() => openChat(row.id)}
      items={() => (
        <>
          <DropdownMenuItem onClick={() => openChat(row.id)}>
            <Chat />
            {W.continue}
          </DropdownMenuItem>
          <DropdownMenuItem variant="destructive" onClick={() => setDeleting([row])}>
            <Trash />
            {W.delete}
          </DropdownMenuItem>
        </>
      )}
    >
      <Dialog open={deleting !== null} onOpenChange={(open) => !open && setDeleting(null)}>
        <DialogContent showCloseButton={false}>
          {deleting && <DeleteForm rows={deleting} onClose={() => setDeleting(null)} />}
        </DialogContent>
      </Dialog>
    </LibraryRow>
  );
}

function ScheduleLine({ schedule, end, waiting, now }: { schedule: Schedule; end: string; waiting: boolean; now: number }) {
  const [deleting, setDeleting] = useState(false);
  const live = schedule.on && !schedule.archived;
  const remove = () => {
    deleteSchedule(schedule.id);
    for (const { owner, tab } of allTabs()) if (tab.kind === "schedule" && tab.target === schedule.id) closeTab(owner, tab.id);
  };
  return (
    <LibraryRow
      mark={schedule.archived ? <Archive className="text-faint-foreground" /> : live ? <Clock className="text-quiet-foreground" /> : <PauseCircle className="text-faint-foreground" />}
      name={schedule.name}
      typed={schedule.name}
      label="Schedule name"
      line={`${whenWords(schedule.when, now)} · ${flagValue(schedule.start, "--text") ?? ""}`}
      project={projectOf(schedule)}
      end={waiting ? <WaitsMark /> : end}
      onOpen={() => openScheduled(schedule.id)}
      onRename={(name) => name && editSchedule(schedule.id, { name })}
      items={(rename) => (
        <>
          <DropdownMenuItem onClick={() => runSchedule(schedule.id)}>
            <PlayCircle />
            {W.runNow}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => setScheduleOn(schedule.id, !live)}>
            {live ? <PauseCircle /> : <PlayCircle />}
            {live ? W.pause : W.resume}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => editInPage(schedule.id)}>
            <Clock />
            {W.edit}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={rename}>
            <EditPencil />
            Rename
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          {!schedule.archived && (
            <DropdownMenuItem onClick={() => archiveSchedule(schedule.id, true)}>
              <Archive />
              Archive
            </DropdownMenuItem>
          )}
          <DropdownMenuItem variant="destructive" onClick={() => setDeleting(true)}>
            <Trash />
            {W.delete}
          </DropdownMenuItem>
        </>
      )}
    >
      <ConfirmDialog open={deleting} onOpenChange={setDeleting} title={W.deleteTitle} description={`“${schedule.name}” ${W.deleted}`} confirm={W.delete} destructive onConfirm={() => (setDeleting(false), remove())} />
    </LibraryRow>
  );
}

/** What a schedule can do: run now, its Edit, its switch, and Delete, which asks first. */
export function ScheduleActions({ schedule, onSwitch, onDeleted }: { schedule: Schedule; onSwitch?: () => void; onDeleted: () => void }) {
  const [deleting, setDeleting] = useState(false);
  const { daemon } = useDaemon();
  return (
    <>
      <Button variant="outline" size="sm" disabled={!daemon} onClick={() => runSchedule(schedule.id)}>
        <Play />
        {W.runNow}
      </Button>
      <Button variant="outline" size="sm" onClick={() => editInPage(schedule.id)}>
        {W.editItem}
      </Button>
      <Switch aria-label={`${W.on}, ${schedule.name}`} checked={schedule.on && !schedule.archived} disabled={!daemon} onCheckedChange={(on) => (onSwitch?.(), setScheduleOn(schedule.id, on))} />
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger render={<CardButton tip={W.more} />}>
          <DotsHorizontal />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem variant="destructive" onClick={() => setDeleting(true)}>
            <Trash />
            {W.delete}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <ConfirmDialog
        open={deleting}
        onOpenChange={setDeleting}
        title={W.deleteTitle}
        description={`“${schedule.name}” ${W.deleted}`}
        confirm={W.delete}
        destructive
        onConfirm={() => (setDeleting(false), deleteSchedule(schedule.id), onDeleted())}
      />
    </>
  );
}

/** Its run waiting for you, its prompt, where it works, then its runs. */
export function ScheduleBody({ schedule }: { schedule: Schedule }) {
  const { projects } = useDaemon();
  const waiting = useWaitingRuns().find((run) => run.schedule === schedule.id);
  const project = projects?.find((each) => each.id === flagValue(schedule.start, "--project"));
  return (
    <>
      {waiting && (
        <button type="button" onClick={() => void (window.location.hash = `#thread/${encodeURIComponent(waiting.id)}`)} className="flex shrink-0 cursor-pointer items-center gap-1 self-start rounded-sm text-xs text-group-yellow focus-visible:focus-ring">
          <HandRaised className="size-icon-sm" />
          {W.waiting}
        </button>
      )}
      <SettingsCard split={false} className="shrink-0 px-4 py-3">
        <p className="line-clamp-6 text-sm break-words whitespace-pre-wrap">{flagValue(schedule.start, "--text")}</p>
      </SettingsCard>
      <div className="flex shrink-0 flex-wrap gap-1.5">
        <Badge variant="secondary">
          {project && <ProjectBadge id={project.id} name={project.name} icon={project.icon} colour={project.colour} />}
          {schedule.start.includes("--project") ? placeWords(schedule.start, project) : W.noProject}
        </Badge>
        <Badge variant="secondary">{schedule.same ? W.sameChat : W.newChat}</Badge>
      </div>
      <h3 className="shrink-0 pt-1 text-xs font-medium text-muted-foreground">{W.runs}</h3>
      <Runs schedule={schedule} />
      <p className="shrink-0 text-xs text-faint-foreground">{W.foot}</p>
    </>
  );
}
