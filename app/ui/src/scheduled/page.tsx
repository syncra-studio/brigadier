import { use, useEffect, useState } from "react";

import { useNow } from "../accounts/api";
import { Badge } from "../components/badge";
import { Button } from "../components/button";
import { ConfirmDialog } from "../components/confirm-dialog";
import { cx } from "../components/cx";
import { Dialog, DialogContent } from "../components/dialog";
import { ErrorLine } from "../components/error-line";
import { TooltipIconButton } from "../components/icon-button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../components/menu";
import { NavList, NavRow, NavSection } from "../components/nav";
import { RowAction, RowActionsSlot } from "../components/row-action";
import { SettingsCard } from "../components/settings-card";
import { Skeleton } from "../components/skeleton";
import { Switch } from "../components/switch";
import { useDaemon } from "../daemon";
import { Branch, Bug, Chat, DotsHorizontal, HandRaised, ListBullets, Play, Plus } from "../icons";
import { Eye } from "../icons/settings";
import { BarChart } from "../icons/sidebar";
import { Globe, Trash } from "../icons/thread";
import { StarterCard } from "../notes/starters";
import { RowsHere } from "../session/thread";
import { useArchiveSplit } from "../sessions/archive";
import { DeleteForm } from "../sessions/archived";
import { SearchField } from "../settings/archived-toolbar";
import { useShown } from "../sidebar/actions";
import { CardButton } from "../sidebar/card-button";
import { WaitsMark } from "../sidebar/live";
import { openChat } from "../sidebar/live-parts";
import { HIDE_ON_HOVER, ProjectBadge, RowMark } from "../sidebar/row";
import { useStored } from "../sidebar/sidebar";
import { type SessionRow, statusWords } from "../sidebar/words";
import type { Schedule } from "../../../shared/schedules";
import { flagValue, nextWords, placeWords, SCHEDULE_STARTERS, SCHEDULE_WORDS as W, soonWords, whenWords } from "../../../shared/scheduled";
import { DETAIL_HEAD, ScheduleForm } from "./form";
import { editInPage, formAsked, newSchedule, newScheduleFrom, openScheduled } from "./route";
import { Runs } from "./runs";
import { deleteSchedule, dismissFailed, rereadScheduled, runSchedule, setScheduleOn, useScheduled, useWaitingRuns } from "./store";

const STARTER_ICONS = [ListBullets, Bug, Branch, Globe, BarChart, Eye];

/** One function for good: a new one each render would scroll the list back to the picked row every time. */
const reveal = (row: HTMLElement | null) => row?.scrollIntoView({ block: "nearest" });

/**
 * The Scheduled page, laid out as Notes: the chats setting one up and the schedules in a list card, then the chosen one, its Edit form, or the
 * starters while there are none. New schedule is a tab of its own (new.tsx).
 */
export function ScheduledPage({ picked }: { picked: string }) {
  const { daemon } = useDaemon();
  const { schedules, error, failed } = useScheduled();
  const now = useNow();
  const waiting = useWaitingRuns();
  const [query, setQuery] = useState("");
  const [folded, setFolded] = useStored<string[]>("scheduled.sections.folded", []);
  // Kept, hidden, while another schedule is looked at, so nothing typed is lost.
  const [form, setForm] = useState<Schedule | null>(null);
  const asked = formAsked.use();
  useEffect(() => {
    if (!asked) return;
    const editing = schedules?.find((each) => each.id === asked);
    if (!editing) return;
    formAsked.set(false);
    setForm(editing);
  }, [asked, schedules]);
  const typed = query.trim().toLowerCase();
  const found = schedules?.filter((each) => `${each.name} ${flagValue(each.start, "--text") ?? ""}`.toLowerCase().includes(typed)) ?? [];
  // As they show in the app: still starting, answered or being deleted.
  const setups = useArchiveSplit(useShown(use(RowsHere))).live?.filter((row) => row.scheduling && !row.worker) ?? [];
  const settingUp = setups.filter((row) => titleOf(row).toLowerCase().includes(typed)).sort((a, b) => b.sent - a.sent);
  // Opened on one from outside: its row shows, whatever was searched.
  useEffect(() => {
    if (picked && !found.some((each) => each.id === picked)) setQuery("");
  }, [picked]);
  const sections: [string, Schedule[]][] = [
    ["Active", found.filter((each) => each.on && !each.archived)],
    [W.paused, found.filter((each) => !each.on && !each.archived)],
    ["Archived", found.filter((each) => each.archived)],
  ];
  const chosen = schedules?.find((each) => each.id === picked) ?? sections.flatMap(([, list]) => list)[0] ?? schedules?.[0];
  const fold = (title: string) => ({ title, open: !folded.includes(title), onOpenChange: (on: boolean) => setFolded(on ? folded.filter((each) => each !== title) : [...folded, title]) });
  const writing = form && form.id === chosen?.id;
  return (
    <>
      <nav aria-label={W.title} className="page-card w-68 shrink-0 gap-2.5 px-2 pt-2 pb-3">
        <div className="flex h-9 shrink-0 items-center ps-2">
          <h1 className="min-w-0 flex-1 truncate text-nav-title font-semibold">{W.title}</h1>
          <TooltipIconButton look="bar" className="rounded-capsule" tooltip={W.new} onClick={newSchedule}>
            <Plus />
          </TooltipIconButton>
        </div>
        <div className="flex shrink-0">
          <SearchField label={W.search} value={query} onChange={setQuery} />
        </div>
        {failed && <ErrorLine className="px-2" size="sm" wrap error={W.failed(failed)} actions={<Button variant="link-blue" size="inline" onClick={dismissFailed}>{W.dismiss}</Button>} />}
        {!daemon && <p className="px-2 text-xs text-faint-foreground">{W.offline}</p>}
        <div className="scroll-edge-fade edge-fade-sidebar flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto">
          {settingUp.length > 0 && (
            <NavSection {...fold(W.settingUp)}>
              <NavList>
                {settingUp.map((row) => (
                  <SetupRow key={row.id} row={row} />
                ))}
              </NavList>
            </NavSection>
          )}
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
            !settingUp.length && <p className="px-2 py-1 text-sm text-faint-foreground">{schedules.length || setups.length ? W.noMatch : W.none}</p>
          ) : (
            sections.map(([title, list]) => list.length > 0 && (
              <NavSection key={title} {...fold(title)}>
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
            <ScheduleForm key={form.id} schedule={form} onClose={() => setForm(null)} />
          </div>
        )}
        {!writing && (chosen ? <Detail key={chosen.id} schedule={chosen} /> : schedules && <Starters />)}
      </main>
    </>
  );
}

const titleOf = (row: SessionRow) => row.title || "New chat";

/** A chat setting a schedule up, till it's saved: a click or Continue opens it, Delete asks first as any chat's. */
function SetupRow({ row }: { row: SessionRow }) {
  const [deleting, setDeleting] = useState<SessionRow[] | null>(null);
  const title = titleOf(row);
  return (
    <li className="group/row relative">
      <NavRow className="group-hover/row:pe-9 group-has-focus-visible/row:pe-9 group-has-data-popup-open/row:pe-9" title={title} onClick={() => openChat(row.id)}>
        <span aria-hidden className="flex w-icon-md shrink-0 justify-center">
          <span className="size-1.5 rounded-capsule bg-fill-active" />
        </span>
        <span className="min-w-0 flex-1 truncate">{title}</span>
        <span className={cx("flex shrink-0 text-2xs text-faint-foreground", HIDE_ON_HOVER)}>
          {row.mark === "needs" ? <WaitsMark label={W.waiting} /> : row.mark === "amber" ? <RowMark mark="amber" label={statusWords(row) ?? ""} row={row} /> : row.mark === "working" ? W.setupWorking : W.notSaved}
        </span>
      </NavRow>
      <RowActionsSlot thread>
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger render={<RowAction thread aria-label={`${title} actions`} />}>
            <DotsHorizontal />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            <DropdownMenuItem onClick={() => openChat(row.id)}>
              <Chat />
              {W.continue}
            </DropdownMenuItem>
            <DropdownMenuItem variant="destructive" onClick={() => setDeleting([row])}>
              <Trash />
              {W.delete}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </RowActionsSlot>
      {/* In the sheet, not the sidebar's: a press in that one would close the sheet. Deleting the chat under the sheet leaves for Home; the page stays. */}
      <Dialog open={deleting !== null} onOpenChange={(open) => !open && setDeleting(null)}>
        <DialogContent showCloseButton={false}>
          {deleting && <DeleteForm rows={deleting} onClose={() => setDeleting(null)} onDeleted={() => openScheduled()} />}
        </DialogContent>
      </Dialog>
    </li>
  );
}

/** With none yet: six to start from, each opening New schedule already filled in. */
function Starters() {
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <div className="m-auto flex w-full max-w-lg flex-col gap-5 px-6 py-4">
        <div className="flex flex-col gap-1">
          <h2 className="text-lg font-semibold text-foreground">{W.none}</h2>
          <p className="text-sm text-quiet-foreground">{W.noneLine}</p>
        </div>
        <div className="grid grid-cols-2 gap-3">
          {SCHEDULE_STARTERS.map(({ name, line, prompt }, at) => (
            <StarterCard key={name} icon={STARTER_ICONS[at]!} name={name} line={line} onClick={() => newScheduleFrom(prompt)} />
          ))}
        </div>
      </div>
    </div>
  );
}

/** The chosen schedule: when it runs, its switch and what it can do, its prompt and where it works, then its runs. */
function Detail({ schedule }: { schedule: Schedule }) {
  const now = useNow();
  return (
    <section aria-label={schedule.name} className="flex min-h-0 flex-1 flex-col">
      <header className={DETAIL_HEAD}>
        <div className="flex min-w-0 flex-1 flex-col">
          <h2 className="truncate text-sm font-semibold">{schedule.name}</h2>
          <p className="truncate text-xs text-quiet-foreground">{[whenWords(schedule.when, now), !schedule.on ? W.paused : schedule.next && nextWords(schedule.next, now)].filter(Boolean).join(" · ")}</p>
        </div>
        {/* Picked too: it changes section, and one shown only for being first would give way to the next. */}
        <ScheduleActions schedule={schedule} onSwitch={() => openScheduled(schedule.id)} onDeleted={() => openScheduled()} />
      </header>
      <div className="scroll-edge-fade flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 pt-2 pb-4">
        <ScheduleBody schedule={schedule} />
      </div>
    </section>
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
