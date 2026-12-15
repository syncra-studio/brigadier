import { useEffect, useRef, useState } from "react";

import { useNow } from "../accounts/api";
import { Button } from "../components/button";
import { ConfirmDialog } from "../components/confirm-dialog";
import { cx } from "../components/cx";
import { EmptyState } from "../components/empty-state";
import { ErrorLine } from "../components/error-line";
import { TooltipIconButton } from "../components/icon-button";
import { Input } from "../components/input";
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "../components/menu";
import { Segmented } from "../components/segmented";
import { RowText, SettingsCard } from "../components/settings-card";
import { Skeleton } from "../components/skeleton";
import { Switch } from "../components/switch";
import { useDaemon } from "../daemon";
import { Branch, Bug, DotsHorizontal, Folder, HandRaised, ListBullets, Pencil, Play, Plus, Search } from "../icons";
import { Eye } from "../icons/settings";
import { BarChart } from "../icons/sidebar";
import { Clock } from "../icons/source";
import { Globe, Trash } from "../icons/thread";
import { StarterCard } from "../notes/starters";
import { leavePlace } from "../sidebar/in-place";
import { keepRuns } from "../sidebar/live";
import { spaceToAdd } from "../sidebar/here";
import { ProjectBadge } from "../sidebar/row";
import { deleteFolder, useSpaces } from "../sidebar/spaces";
import type { Schedule } from "../../../shared/schedules";
import { flagValue, nextWords, placeWords, SCHEDULE_STARTERS, SCHEDULE_WORDS as W, whenWords } from "../../../shared/scheduled";
import { ScheduleForm, type Seed } from "./form";
import { formAsked, openScheduled } from "./route";
import { Runs } from "./runs";
import { deleteSchedule, dismissFailed, rereadScheduled, runSchedule, setScheduleOn, useScheduled, useWaitingRuns } from "./store";

const STARTER_ICONS = [ListBullets, Bug, Branch, Globe, BarChart, Eye];
const TABS = [
  { value: "schedules", label: W.schedules },
  { value: "runs", label: W.runs },
] as const;

/** The Scheduled page: the schedules, or every run of theirs; six to start from while there are none. */
export function ScheduledPage({ picked }: { picked: string }) {
  const { daemon } = useDaemon();
  const { schedules, error, failed } = useScheduled();
  const [tab, setTab] = useState<"schedules" | "runs">("schedules");
  const [query, setQuery] = useState("");
  const [form, setForm] = useState<Seed | null>(null);
  const asked = formAsked.use();
  useEffect(() => {
    if (!asked) return;
    formAsked.set(false);
    setForm({});
  }, [asked]);
  // Opened on one from outside: its row shows, whatever was searched.
  useEffect(() => {
    if (picked) (setTab("schedules"), setQuery(""));
  }, [picked]);
  const match = (words: string) => words.toLowerCase().includes(query.trim().toLowerCase());
  const some = Boolean(schedules?.length);
  return (
    <main className="page-card flex-1">
      <div className="@container flex min-h-0 flex-1 flex-col gap-4.5 overflow-y-auto px-5.5 pt-4.5 pb-5.5">
        <header className="flex min-h-9 shrink-0 flex-wrap items-center gap-3">
          <h1 className="truncate text-nav-title font-semibold">{W.title}</h1>
          {some && (
            <div className="shrink-0">
              <Segmented fill label={W.title} value={tab} options={TABS} onChange={setTab} />
            </div>
          )}
          <span className="flex-1" />
          {some && (
            <div className="relative w-52.5">
              <Search aria-hidden className="pointer-events-none absolute start-2.5 top-1/2 size-icon-sm -translate-y-1/2 text-quiet-foreground" />
              <Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder={W.search} aria-label={W.search} className="ps-8" />
            </div>
          )}
          <Button onClick={() => setForm({})}>
            <Plus />
            {W.new}
          </Button>
        </header>
        {failed && <ErrorLine size="sm" error={W.failed(failed)} actions={<Button variant="link-blue" size={null} onClick={dismissFailed}>{W.dismiss}</Button>} />}
        {!daemon && <p className="text-xs text-faint-foreground">{W.offline}</p>}
        {schedules === null ? (
          error ? (
            <div className="flex flex-col items-start gap-1">
              <ErrorLine size="sm" error={`${W.loadFailed} ${error}`} />
              <Button variant="link-blue" size="inline" onClick={rereadScheduled}>
                {W.retry}
              </Button>
            </div>
          ) : (
            <div aria-label={daemon ? "Loading schedules" : W.offline} className="flex flex-col gap-2">
              <Skeleton className="h-4 w-4/5" />
              <Skeleton className="h-4 w-3/5" />
            </div>
          )
        ) : !some ? (
          <Empty onNew={setForm} />
        ) : tab === "runs" ? (
          <Runs schedules={schedules} match={match} />
        ) : (
          <List schedules={schedules.filter((each) => match(`${each.name} ${flagValue(each.start, "--text") ?? ""}`))} picked={picked} onEdit={(schedule) => setForm({ schedule })} />
        )}
      </div>
      {form && <ScheduleForm seed={form} onClose={() => setForm(null)} />}
    </main>
  );
}

/** No schedules yet: what one is, and six to start from, as Notes' starters are drawn. */
function Empty({ onNew }: { onNew: (seed: Seed) => void }) {
  return (
    <div className="m-auto flex w-full max-w-160 flex-col items-center gap-5">
      <EmptyState variant="centered" icon={Clock} title={W.none} detail={W.noneLine} className="-mb-8" />
      {/* Two to a row where the page is narrow (the Library's pane). */}
      <div className="grid w-full grid-cols-2 gap-3 @min-card-one-row:grid-cols-3">
        {SCHEDULE_STARTERS.map(({ line, ...seed }, at) => (
          <StarterCard key={seed.name} icon={STARTER_ICONS[at]!} name={seed.name} line={line} onClick={() => onNew(seed)} />
        ))}
      </div>
    </div>
  );
}

function List({ schedules, picked, onEdit }: { schedules: Schedule[]; picked: string; onEdit: (schedule: Schedule) => void }) {
  if (!schedules.length) return <EmptyState title={W.noMatch} className="px-1" />;
  return (
    <>
      <SettingsCard className="shrink-0">
        {schedules.map((each) => (
          <ScheduleRow key={each.id} schedule={each} picked={each.id === picked} onEdit={() => onEdit(each)} />
        ))}
      </SettingsCard>
      <p className="text-xs text-faint-foreground">{W.foot}</p>
    </>
  );
}

/** A schedule: what it is, opening it to change; what's next, or the chat waiting for you; its switch and its menu. */
function ScheduleRow({ schedule, picked, onEdit }: { schedule: Schedule; picked: boolean; onEdit: () => void }) {
  const [deleting, setDeleting] = useState(false);
  const { daemon, projects } = useDaemon();
  const now = useNow();
  const waiting = useWaitingRuns().find((run) => run.schedule === schedule.id);
  const row = useRef<HTMLDivElement>(null);
  useEffect(() => void (picked && row.current?.scrollIntoView({ block: "nearest" })), [picked]);
  const project = projects?.find((each) => each.id === flagValue(schedule.start, "--project"));
  // Its runs folder: in its project's space, a loose one's in the space this window adds to.
  const spaces = useSpaces();
  const kept = spaces.folders.find((each) => each.live?.kind === "runs" && each.live.schedule === schedule.id);
  const space = spaces.list.find((each) => each.id === (kept?.space ?? (project ? spaces.ofProject(project) : spaceToAdd()))) ?? spaces.list[0]!;
  return (
    <div ref={row} className={cx("flex items-center gap-3 px-4", picked && "bg-fill-subtle")}>
      <button type="button" aria-label={`${W.editItem} ${schedule.name}`} onClick={onEdit} className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-sm py-2.5 text-start focus-visible:focus-ring">
        {project ? (
          <ProjectBadge id={project.id} name={project.name} icon={project.icon} colour={project.colour} />
        ) : (
          <span className="flex size-icon-md shrink-0 items-center justify-center rounded-badge bg-fill text-marker-foreground">
            <Clock className="size-icon-xs" />
          </span>
        )}
        <RowText truncate title={schedule.name} line={[whenWords(schedule.when, now), placeWords(schedule.start, project), schedule.same && "same chat"].filter(Boolean).join(" · ")} />
      </button>
      {waiting ? (
        <button type="button" onClick={() => (leavePlace(), void (window.location.hash = `#thread/${encodeURIComponent(waiting.id)}`))} className="flex shrink-0 cursor-pointer items-center gap-1 rounded-sm text-xs text-group-yellow focus-visible:focus-ring">
          <HandRaised className="size-icon-sm" />
          {W.waiting}
        </button>
      ) : (
        <span className="shrink-0 text-xs text-faint-foreground">{!schedule.on ? W.paused : schedule.next && nextWords(schedule.next, now)}</span>
      )}
      <Switch aria-label={`${W.on}, ${schedule.name}`} checked={schedule.on} disabled={!daemon} onCheckedChange={(on) => setScheduleOn(schedule.id, on)} />
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger render={<TooltipIconButton look="bar" tooltip={W.more} />}>
          <DotsHorizontal />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onClick={onEdit}>
            <Pencil />
            {W.editItem}
          </DropdownMenuItem>
          <DropdownMenuItem disabled={!daemon} onClick={() => runSchedule(schedule.id)}>
            <Play />
            {W.runNow}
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
      <ConfirmDialog
        open={deleting}
        onOpenChange={setDeleting}
        title={W.deleteTitle}
        description={`“${schedule.name}” ${W.deleted}`}
        confirm={W.delete}
        destructive
        onConfirm={() => (setDeleting(false), deleteSchedule(schedule.id), picked && openScheduled())}
      />
    </div>
  );
}
