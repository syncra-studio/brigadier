import { useEffect, useState } from "react";

import { Button } from "../components/button";
import { ConfirmDialog } from "../components/confirm-dialog";
import { cx } from "../components/cx";
import { EmptyState } from "../components/empty-state";
import { ErrorLine } from "../components/error-line";
import { TooltipIconButton } from "../components/icon-button";
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "../components/menu";
import { NavList, NavRow, NavSection } from "../components/nav";
import { Skeleton } from "../components/skeleton";
import { Switch } from "../components/switch";
import { useDaemon } from "../daemon";
import { Bug, DotsHorizontal, Folder, ListBullets, Pencil, Play, Plus, PullRequestOpen } from "../icons";
import { Clock } from "../icons/source";
import { Trash } from "../icons/thread";
import { StarterCard } from "../notes/starters";
import { useModelGroups } from "../session/model";
import { useMark } from "../session/turn";
import { leavePlace } from "../sidebar/in-place";
import { keepRuns, WaitsMark } from "../sidebar/live";
import { spaceToAdd } from "../sidebar/here";
import { ProjectBadge, SidebarMark } from "../sidebar/row";
import { deleteFolder, useSpaces } from "../sidebar/spaces";
import { type SessionRow, useStatusWords } from "../sidebar/words";
import { LEVEL_WORDS } from "../../../shared/session/composer";
import type { Schedule, ScheduleRun } from "../../../shared/schedules";
import { atWords, flagValue, runTime, runWords, SCHEDULE_STARTERS, SCHEDULE_WORDS as W, soonWords, whenWords } from "../../../shared/scheduled";
import { ScheduleForm, type Seed } from "./form";
import { formAsked, openScheduled } from "./route";
import { deleteSchedule, dismissFailed, rereadScheduled, runSchedule, setScheduleOn, useScheduled, useWaitingRuns } from "./store";

const STARTER_ICONS = [ListBullets, Bug, PullRequestOpen];

function Badge({ project }: { project: string | undefined }) {
  const each = useDaemon().projects?.find((one) => one.id === project);
  return each ? <ProjectBadge id={each.id} name={each.name} icon={each.icon} colour={each.colour} /> : <ProjectBadge name={null} />;
}

/** The Scheduled page: its list card, then the picked schedule, or what one is and three to start from. */
export function ScheduledPage({ picked }: { picked: string }) {
  const { daemon } = useDaemon();
  const { schedules, error, failed } = useScheduled();
  const waiting = useWaitingRuns();
  const [form, setForm] = useState<Seed | null>(null);
  const asked = formAsked.use();
  useEffect(() => {
    if (!asked) return;
    formAsked.set(false);
    setForm({});
  }, [asked]);
  const shown = schedules?.find((each) => each.id === picked) ?? schedules?.[0];
  return (
    <>
      <nav aria-label={W.title} className={cx("page-card w-68 shrink-0 gap-2.5 px-2 pt-2 pb-3", shown ? "@max-card-one-row:hidden" : "@max-card-one-row:flex-1")}>
        <div className="flex h-9 shrink-0 items-center ps-2">
          <h1 className="min-w-0 flex-1 truncate text-nav-title font-semibold">{W.title}</h1>
          <TooltipIconButton look="bar" className="rounded-capsule" tooltip={W.new} onClick={() => setForm({})}>
            <Plus />
          </TooltipIconButton>
        </div>
        <div className="scroll-edge-fade edge-fade-sidebar flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto">
          {schedules === null ? (
            error ? (
              <div className="flex flex-col items-start gap-1 px-2 py-1">
                <ErrorLine size="sm" error={`${W.loadFailed} ${error}`} />
                <Button variant="link-blue" size="inline" onClick={rereadScheduled}>
                  {W.retry}
                </Button>
              </div>
            ) : (
              <div aria-label={daemon ? "Loading schedules" : W.offline} className="flex flex-col gap-2 px-2 py-1">
                <Skeleton className="h-4 w-4/5" />
                <Skeleton className="h-4 w-3/5" />
              </div>
            )
          ) : schedules.length === 0 ? (
            <p className="px-2 py-1 text-sm text-faint-foreground">{W.noSchedules}</p>
          ) : (
            <NavList>
              {schedules.map((each) => (
                <li key={each.id} className="group/row relative">
                  <NavRow aria-current={each === shown ? "page" : undefined} className="gap-2.5 py-2" onClick={() => openScheduled(each.id)}>
                    <Badge project={flagValue(each.start, "--project")} />
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate">{each.name}</span>
                      <span className="truncate text-xs text-faint-foreground">{whenWords(each.when)}</span>
                    </span>
                    {waiting.some((run) => run.schedule === each.id) ? <WaitsMark /> : <span className="shrink-0 text-xs text-faint-foreground">{each.on && each.next ? soonWords(each.next) : W.paused}</span>}
                  </NavRow>
                </li>
              ))}
            </NavList>
          )}
        </div>
        {!daemon && <p className="px-2 text-xs text-faint-foreground">{W.offline}</p>}
      </nav>
      <main className={cx("page-card flex-1", !shown && "@max-card-one-row:hidden")}>
        {failed && (
          <div className="mx-auto w-full max-w-reading px-8 pt-4">
            <ErrorLine size="sm" error={W.failed(failed)} actions={<Button variant="link-blue" size={null} onClick={dismissFailed}>{W.dismiss}</Button>} />
          </div>
        )}
        {shown ? <Detail key={shown.id} schedule={shown} onEdit={() => setForm({ schedule: shown })} /> : schedules && <Empty onNew={setForm} />}
      </main>
      {form && <ScheduleForm seed={form} onClose={() => setForm(null)} />}
    </>
  );
}

/** No schedules yet: what one is, New schedule, and three to start from, as Notes' starters are drawn. */
function Empty({ onNew }: { onNew: (seed: Seed) => void }) {
  return (
    <div className="@container m-auto flex w-full max-w-lg flex-col items-center gap-5 px-6">
      <EmptyState variant="centered" icon={Clock} title={W.none} detail={W.noneLine} className="py-0" />
      <Button onClick={() => onNew({})}>
        <Plus />
        {W.new}
      </Button>
      {/* Two to a row where the page is narrow (the Library's pane). */}
      <div className="grid w-full grid-cols-2 gap-3 @min-card-narrow:grid-cols-3">
        {SCHEDULE_STARTERS.map((each, at) => (
          <StarterCard key={each.name} icon={STARTER_ICONS[at]!} name={each.name} line={whenWords(each.when)} onClick={() => onNew({ name: each.name, prompt: each.prompt, when: each.when })} />
        ))}
      </div>
    </div>
  );
}

/** The picked schedule: its name and controls, one line of what it runs, its prompt, then its runs. */
function Detail({ schedule, onEdit }: { schedule: Schedule; onEdit: () => void }) {
  const [deleting, setDeleting] = useState(false);
  const { daemon, projects } = useDaemon();
  const groups = useModelGroups();
  const arg = (flag: string) => flagValue(schedule.start, flag);
  const project = projects?.find((each) => each.id === arg("--project"));
  const model = groups?.find((each) => each.provider === arg("--backend"))?.models.find((each) => each.id === arg("--model"))?.name ?? arg("--model");
  const level = LEVEL_WORDS.find((each) => each.level === arg("--level"))?.label;
  const next = schedule.on && schedule.next ? `next ${atWords(schedule.next)}` : W.paused;
  // Its runs folder: in its project's space, a loose one's in the space this window adds to.
  const spaces = useSpaces();
  const kept = spaces.folders.find((each) => each.live?.kind === "runs" && each.live.schedule === schedule.id);
  const space = spaces.list.find((each) => each.id === (kept?.space ?? (project ? spaces.ofProject(project) : spaceToAdd()))) ?? spaces.list[0]!;
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <div className="mx-auto flex w-full max-w-reading flex-col gap-5 px-8 pt-6 pb-8">
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center gap-3">
            <h1 className="min-w-0 flex-1 truncate text-lg font-semibold">{schedule.name}</h1>
            <Switch aria-label={W.on} checked={schedule.on} disabled={!daemon} onCheckedChange={(on) => setScheduleOn(schedule.id, on)} />
            <Button variant="outline" size="sm" disabled={!daemon} onClick={() => runSchedule(schedule.id)}>
              <Play />
              {W.runNow}
            </Button>
            <DropdownMenu modal={false}>
              <DropdownMenuTrigger render={<TooltipIconButton look="bar" tooltip={W.more} />}>
                <DotsHorizontal />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onClick={onEdit}>
                  <Pencil />
                  {W.editItem}
                </DropdownMenuItem>
                <DropdownMenuCheckboxItem checked={Boolean(kept)} onCheckedChange={(on) => void (on ? keepRuns(schedule, space.id, project?.id ?? null) : kept && deleteFolder(kept, []))}>
                  <Folder />
                  Keep runs in a folder
                </DropdownMenuCheckboxItem>
                <p className="max-w-56 px-2 pt-0.5 pb-1.5 text-2xs text-faint-foreground">{`Its runs gather in a folder in ${space.name}${project ? `, where ${project.name} is` : ""}.`}</p>
                <DropdownMenuSeparator />
                <DropdownMenuItem variant="destructive" onClick={() => setDeleting(true)}>
                  <Trash />
                  {W.delete}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
          <p className="text-sm text-faint-foreground">{[project?.name, whenWords(schedule.when), next, model, level].filter(Boolean).join(" · ")}</p>
        </div>
        <p className="rounded-settings border border-divider bg-fill-faint px-4 py-3 text-sm whitespace-pre-wrap">{arg("--text")}</p>
        <NavSection title={W.runs}>
          <NavList>
            {schedule.runs.length === 0 && <li className="flex min-h-nav-row items-center px-2 text-sm text-faint-foreground">{W.noRuns}</li>}
            {schedule.runs.map((run) => (
              <Run key={run.due} run={run} />
            ))}
          </NavList>
        </NavSection>
        <p className="text-xs text-faint-foreground">{W.foot}</p>
      </div>
      <ConfirmDialog
        open={deleting}
        onOpenChange={setDeleting}
        title={W.deleteTitle}
        description={`“${schedule.name}” ${W.deleted}`}
        confirm={W.delete}
        destructive
        onConfirm={() => (setDeleting(false), deleteSchedule(schedule.id), openScheduled())}
      />
    </div>
  );
}

/** A run that started a chat opens it, with the sidebar's dot and words; one that didn't says why. */
function Run({ run }: { run: ScheduleRun }) {
  const row = useDaemon().rows?.find((each) => each.id === run.session) as SessionRow | undefined;
  const said = runWords(run);
  if (!row)
    return (
      <li className="flex min-h-nav-row items-center gap-2 ps-2 pe-1.5 text-sm text-faint-foreground">
        <span className="w-5.25 shrink-0" />
        <span className="w-30 shrink-0">{runTime(run.due)}</span>
        <span className="min-w-0 flex-1 truncate">{said ?? (run.session ? W.chatGone : "")}</span>
      </li>
    );
  return <SessionRun row={row} run={run} said={said} />;
}

function SessionRun({ row, run, said }: { row: SessionRow; run: ScheduleRun; said: string | null }) {
  const mark = useMark(row, false);
  const words = useStatusWords(row);
  const took = mark !== "working" && row.finished > row.sent ? `${Math.max(1, Math.round((row.finished - row.sent) / 60_000))} min` : null;
  return (
    <li>
      <NavRow onClick={() => (leavePlace(), void (window.location.hash = `#thread/${encodeURIComponent(row.id)}`))}>
        <span className="flex w-5.25 shrink-0 justify-center">
          <SidebarMark mark={mark} label={words ?? ""} row={row} />
        </span>
        <span className="w-30 shrink-0 text-quiet-foreground">{runTime(run.due)}</span>
        <span className="min-w-0 flex-1 truncate">{said ?? words ?? row.title}</span>
        {took && <span className="shrink-0 text-xs text-faint-foreground">{took}</span>}
      </NavRow>
    </li>
  );
}
