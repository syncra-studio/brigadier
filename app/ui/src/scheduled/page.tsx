import { useEffect, useState } from "react";

import { useNow } from "../accounts/api";
import { Badge } from "../components/badge";
import { Button } from "../components/button";
import { ConfirmDialog } from "../components/confirm-dialog";
import { cx } from "../components/cx";
import { ErrorLine } from "../components/error-line";
import { TooltipIconButton } from "../components/icon-button";
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "../components/menu";
import { NavList, NavRow, NavSection } from "../components/nav";
import { SettingsCard } from "../components/settings-card";
import { Skeleton } from "../components/skeleton";
import { Switch } from "../components/switch";
import { useDaemon } from "../daemon";
import { Branch, Bug, DotsHorizontal, Folder, HandRaised, ListBullets, Play, Plus } from "../icons";
import { Eye } from "../icons/settings";
import { BarChart } from "../icons/sidebar";
import { Globe, Trash } from "../icons/thread";
import { StarterCard } from "../notes/starters";
import { SearchField } from "../settings/archived-toolbar";
import { CardButton } from "../sidebar/card-button";
import { leavePlace } from "../sidebar/in-place";
import { keepRuns, WaitsMark } from "../sidebar/live";
import { spaceToAdd } from "../sidebar/here";
import { ProjectBadge } from "../sidebar/row";
import { useStored } from "../sidebar/sidebar";
import { deleteFolder, useSpaces } from "../sidebar/spaces";
import type { Schedule } from "../../../shared/schedules";
import { flagValue, nextWords, placeWords, SCHEDULE_STARTERS, SCHEDULE_WORDS as W, soonWords, whenWords } from "../../../shared/scheduled";
import { DETAIL_HEAD, ScheduleForm, type Seed } from "./form";
import { formAsked, openScheduled } from "./route";
import { Runs } from "./runs";
import { deleteSchedule, dismissFailed, rereadScheduled, runSchedule, setScheduleOn, useScheduled, useWaitingRuns } from "./store";

const STARTER_ICONS = [ListBullets, Bug, Branch, Globe, BarChart, Eye];

/** One function for good: a new one each render would scroll the list back to the picked row every time. */
const reveal = (row: HTMLElement | null) => row?.scrollIntoView({ block: "nearest" });

/**
 * The Scheduled page, laid out as Notes: the schedules in a list card, then the chosen one, its form, or the starters
 * while there are none. `here` is the Library's, whether its pane shows; a hidden one leaves New schedule to the sheet.
 */
export function ScheduledPage({ picked, here = true }: { picked: string; here?: boolean }) {
  const { daemon } = useDaemon();
  const { schedules, error, failed } = useScheduled();
  const now = useNow();
  const waiting = useWaitingRuns();
  const [query, setQuery] = useState("");
  const [folded, setFolded] = useStored<string[]>("scheduled.sections.folded", []);
  // Kept, hidden, while another schedule is looked at, so nothing typed is lost.
  const [form, setForm] = useState<Seed | null>(null);
  const [made, setMade] = useState("");
  const asked = formAsked.use();
  const write = (seed: Seed) => {
    setForm(seed);
    openScheduled(seed.schedule?.id);
  };
  useEffect(() => {
    if (!asked || !here) return;
    const editing = typeof asked === "string" && schedules?.find((each) => each.id === asked);
    if (typeof asked === "string" && !editing) return;
    formAsked.set(false);
    setForm(editing ? { schedule: editing } : {});
  }, [asked, here, schedules]);
  const typed = query.trim().toLowerCase();
  const found = schedules?.filter((each) => `${each.name} ${flagValue(each.start, "--text") ?? ""}`.toLowerCase().includes(typed)) ?? [];
  // Opened on one from outside: its row shows, whatever was searched.
  useEffect(() => {
    if (picked && !found.some((each) => each.id === picked)) setQuery("");
  }, [picked]);
  const sections: [string, Schedule[]][] = [
    ["Active", found.filter((each) => each.on && !each.archived)],
    [W.paused, found.filter((each) => !each.on && !each.archived)],
    ["Archived", found.filter((each) => each.archived)],
  ];
  // The one picked, else the one just made (under an id of the page's own until Rust answers), else the first.
  const chosen =
    schedules?.find((each) => each.id === picked) ??
    (form && !form.schedule ? undefined : (schedules?.findLast((each) => each.id.startsWith("new-") || each.id === made) ?? sections.flatMap(([, list]) => list)[0] ?? schedules?.[0]));
  const writing = form && form.schedule?.id === chosen?.id;
  return (
    <>
      <nav aria-label={W.title} className="page-card w-68 shrink-0 gap-2.5 px-2 pt-2 pb-3">
        <div className="flex h-9 shrink-0 items-center ps-2">
          <h1 className="min-w-0 flex-1 truncate text-nav-title font-semibold">{W.title}</h1>
          <TooltipIconButton look="bar" className="rounded-capsule" tooltip={W.new} onClick={() => write({})}>
            <Plus />
          </TooltipIconButton>
        </div>
        <div className="flex shrink-0">
          <SearchField label={W.search} value={query} onChange={setQuery} />
        </div>
        {failed && <ErrorLine className="px-2" size="sm" wrap error={W.failed(failed)} actions={<Button variant="link-blue" size="inline" onClick={dismissFailed}>{W.dismiss}</Button>} />}
        {!daemon && <p className="px-2 text-xs text-faint-foreground">{W.offline}</p>}
        <div className="scroll-edge-fade edge-fade-sidebar flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto">
          {schedules === null ? (
            error ? (
              <ErrorLine className="px-2" size="sm" wrap error={`${W.loadFailed} ${error}`} actions={<Button variant="link-blue" size="inline" onClick={rereadScheduled}>{W.retry}</Button>} />
            ) : (
              <div aria-label={daemon ? "Loading schedules" : W.offline} className="flex flex-col gap-2 px-2 py-1">
                <Skeleton className="h-4 w-4/5" />
                <Skeleton className="h-4 w-3/5" />
              </div>
            )
          ) : !found.length ? (
            <p className="px-2 py-1 text-sm text-faint-foreground">{schedules.length ? W.noMatch : W.none}</p>
          ) : (
            sections.map(([title, list]) => list.length > 0 && (
              <NavSection key={title} title={title} open={!folded.includes(title)} onOpenChange={(on) => setFolded(on ? folded.filter((each) => each !== title) : [...folded, title])}>
                <NavList>
                  {list.map((each) => (
                    <li key={each.id} ref={each.id === picked ? reveal : undefined}>
                      <NavRow title={whenWords(each.when, now)} aria-current={each === chosen ? "page" : undefined} onClick={() => openScheduled(each.id)}>
                        <span aria-hidden className="flex w-icon-md shrink-0 justify-center">
                          <span className={cx("size-1.5 rounded-capsule", each.on && !each.archived ? "bg-group-green" : "bg-fill-active")} />
                        </span>
                        <span className="min-w-0 flex-1 truncate">{each.name}</span>
                        {waiting.some((run) => run.schedule === each.id) ? <WaitsMark /> : <span className="shrink-0 text-2xs text-faint-foreground">{each.archived ? "Archived" : !each.on ? W.paused : each.next && soonWords(each.next, now)}</span>}
                      </NavRow>
                    </li>
                  ))}
                </NavList>
              </NavSection>
            ))
          )}
        </div>
      </nav>
      <main className="page-card flex-1">
        {form && (
          <div hidden={!writing} className="flex min-h-0 flex-1 flex-col">
            <ScheduleForm key={form.schedule?.id ?? form.name ?? ""} seed={form} onClose={() => setForm(null)} onMade={setMade} />
          </div>
        )}
        {!writing && (chosen ? <Detail key={chosen.id} schedule={chosen} onEdit={() => write({ schedule: chosen })} /> : schedules && <Starters onPick={write} />)}
      </main>
    </>
  );
}

/** With none yet: six to start from, each opening the form already filled in. */
function Starters({ onPick }: { onPick: (seed: Seed) => void }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <div className="m-auto flex w-full max-w-lg flex-col gap-5 px-6 py-4">
        <div className="flex flex-col gap-1">
          <h2 className="text-lg font-semibold text-foreground">{W.none}</h2>
          <p className="text-sm text-quiet-foreground">{W.noneLine}</p>
        </div>
        <div className="grid grid-cols-2 gap-3">
          {SCHEDULE_STARTERS.map(({ line, ...seed }, at) => (
            <StarterCard key={seed.name} icon={STARTER_ICONS[at]!} name={seed.name} line={line} onClick={() => onPick(seed)} />
          ))}
        </div>
      </div>
    </div>
  );
}

/** The chosen schedule: when it runs, its switch and what it can do, its prompt and where it works, then its runs. */
function Detail({ schedule, onEdit }: { schedule: Schedule; onEdit: () => void }) {
  const [deleting, setDeleting] = useState(false);
  const { daemon, projects } = useDaemon();
  const now = useNow();
  const waiting = useWaitingRuns().find((run) => run.schedule === schedule.id);
  const project = projects?.find((each) => each.id === flagValue(schedule.start, "--project"));
  // Its runs folder: in its project's space, a loose one's in the space this window adds to.
  const spaces = useSpaces();
  const kept = spaces.folders.find((each) => each.live?.kind === "runs" && each.live.schedule === schedule.id);
  const space = spaces.list.find((each) => each.id === (kept?.space ?? (project ? spaces.ofProject(project) : spaceToAdd()))) ?? spaces.list[0]!;
  return (
    <section aria-label={schedule.name} className="flex min-h-0 flex-1 flex-col">
      <header className={DETAIL_HEAD}>
        <div className="flex min-w-0 flex-1 flex-col">
          <h2 className="truncate text-sm font-semibold">{schedule.name}</h2>
          <p className="truncate text-xs text-quiet-foreground">{[whenWords(schedule.when, now), !schedule.on ? W.paused : schedule.next && nextWords(schedule.next, now)].filter(Boolean).join(" · ")}</p>
        </div>
        <Button variant="outline" size="sm" disabled={!daemon} onClick={() => runSchedule(schedule.id)}>
          <Play />
          {W.runNow}
        </Button>
        <Button variant="outline" size="sm" onClick={onEdit}>
          {W.editItem}
        </Button>
        {/* Picked too: it changes section, and one shown only for being first would give way to the next. */}
        <Switch aria-label={`${W.on}, ${schedule.name}`} checked={schedule.on && !schedule.archived} disabled={!daemon} onCheckedChange={(on) => (openScheduled(schedule.id), setScheduleOn(schedule.id, on))} />
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger render={<CardButton tip={W.more} />}>
            <DotsHorizontal />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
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
      </header>
      <div className="scroll-edge-fade flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 pt-2 pb-4">
        {waiting && (
          <button type="button" onClick={() => (leavePlace(), void (window.location.hash = `#thread/${encodeURIComponent(waiting.id)}`))} className="flex shrink-0 cursor-pointer items-center gap-1 self-start rounded-sm text-xs text-group-yellow focus-visible:focus-ring">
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
    </section>
  );
}
