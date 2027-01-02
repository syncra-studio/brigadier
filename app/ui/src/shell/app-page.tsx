import { Activity, type ReactNode, use, useEffect, useRef, useState } from "react";

import { Button } from "../components/button";
import { useOnline } from "../daemon";
import { useSessionDevices } from "../device/views";
import { ArrowRight, Plus } from "../icons";
import { NO_PROJECT } from "../note/top-bar";
import { NotesPage } from "../notes/page";
import { notesPageOf, type OpenNote, peekStartProject, setStartProject, shownProject } from "../notes/route";
import { useProjects } from "../projects/projects";
import { ScheduleTools } from "../scheduled/bar";
import { Failed } from "../scheduled/coming";
import { MenuButton, RunItems } from "../scheduled/menus";
import { ScheduledPage, useWriting } from "../scheduled/page";
import { backToSchedules, editInPage, newSchedule, openRun } from "../scheduled/route";
import { useBriefs } from "../scheduled/state";
import { dismissFailed, useScheduled } from "../scheduled/store";
import { RowsHere, SessionThread } from "../session/thread";
import { SettingsFrame } from "../settings/shell";
import { Crumbs } from "../settings-panel/parts";
import { useShown } from "../sidebar/actions";
import { PinButton } from "../sidebar/pin-menu";
import { pageIcon } from "../sidebar/pins-look";
import { useSameRow } from "../sidebar/words";
import { NOTE_WORDS } from "../../../shared/notes";
import { nameOf, runTime, SCHEDULE_WORDS as W, textOf } from "../../../shared/scheduled";
import { useNoteTitle } from "../note/meta";
import { NoteTab } from "./note-tab";
import { stepUp } from "./page-place";
import { PageEnd } from "./path-bar";
import { TabBar } from "./tab-bar";
import { CHAT, type Page, pageOwner, PAGES, runAt, stripOf } from "./tab-store";
import { KeepsPlace } from "./tab-views";
import { blocked, tabsBlocked } from "./titlebar";

/** One of the app's own pages at `at`: its list, or what's open in it over the list, which waits as it was left. */
export function AppPage({ page, at }: { page: Page; at: string }) {
  const run = runAt(at);
  useStepUp(run);
  // The last chat's picture in picture leaves with it.
  useSessionDevices(run === null ? pageOwner(page) : null);
  if (page === "notes") return <Notes open={notesPageOf(at) || null} />;
  return (
    <>
      <Activity mode={run === null ? "visible" : "hidden"}>
        <Schedules />
      </Activity>
      {run !== null && <Run id={run} />}
    </>
  );
}

/** Escape and Close tab go one step up. Over a schedule's chat Close tab is its tabs' (window-tabs.tsx), and Escape theirs while one is in front. */
function useStepUp(run: string | null): void {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || blocked()) return;
      const { target } = event;
      // Words being written keep it; an empty search doesn't.
      if (target instanceof HTMLElement && (target.isContentEditable || target instanceof HTMLTextAreaElement || (target instanceof HTMLInputElement && target.value))) return;
      if (run !== null && stripOf(run).active !== CHAT) return;
      event.preventDefault();
      stepUp();
    };
    addEventListener("keydown", onKeyDown);
    return () => removeEventListener("keydown", onKeyDown);
  }, [run]);
  useEffect(() => {
    if (run !== null) return;
    window.brigadier?.closesTab(true);
    const off = window.brigadier?.onMenu((command) => command === "close-tab" && !tabsBlocked() && stepUp());
    return () => {
      window.brigadier?.closesTab(false);
      off?.();
    };
  }, [run === null]); // eslint-disable-line react-hooks/exhaustive-deps
}

/**
 * A page under its breadcrumb. The row's end, which never scrolls away, has the list's star and `tools`; with something
 * `open` the page's name goes back to the list, and the end has that one's tools (PageEnd).
 */
function Frame({ page, step, open, tools, children }: { page: Page; step: string; open: boolean; tools?: ReactNode; children: ReactNode }) {
  const [end, setEnd] = useState<HTMLElement | null>(null);
  const row = "app-no-drag ms-auto flex shrink-0 items-center gap-1.5";
  return (
    <SettingsFrame
      title={PAGES[page].name}
      icon={pageIcon(page, PAGES[page].ink)}
      onTitle={open ? stepUp : undefined}
      steps={[{ name: step }]}
      end={
        open ? (
          <div key="open" ref={setEnd} className={row} />
        ) : (
          <div key="list" className={row}>
            <PinButton place={{ kind: "page", page }} />
            {tools}
          </div>
        )
      }
    >
      <PageEnd value={end}>{children}</PageEnd>
    </SettingsFrame>
  );
}

function Notes({ open }: { open: OpenNote | null }) {
  const filter = shownProject.use();
  const project = useProjects()?.find((each) => each.id === filter);
  const title = useNoteTitle(open?.note ?? "");
  // Opened by its address alone, it's read where that says.
  if (open && peekStartProject(open.note) === undefined) setStartProject(open.note, open.project);
  return (
    <Frame page="notes" open={open !== null} step={open ? title : filter === "" ? NO_PROJECT : (project?.name ?? NOTE_WORDS.all)}>
      <Activity mode={open ? "hidden" : "visible"}>
        <NotesPage />
      </Activity>
      {open && (
        <div key={open.note} className="relative flex min-h-0 flex-1 flex-col">
          <NoteTab owner={pageOwner("notes")} note={open.note} active />
          <KeepsPlace id={open.note} active />
        </div>
      )}
    </Frame>
  );
}

function Schedules() {
  const { writing, fresh } = useWriting();
  return (
    <Frame
      page="scheduled"
      open={writing !== undefined}
      step={!writing ? "All schedules" : fresh ? W.new : writing.name.trim() || nameOf(textOf(writing.start)) || W.new}
      tools={
        <Button size="sm" onClick={newSchedule}>
          <Plus />
          {W.new}
        </Button>
      }
    >
      <ScheduledPage />
    </Frame>
  );
}

/** A schedule's chat: its breadcrumb with what the schedule's bar has, then the chat as any other, under its own tabs. */
function Run({ id }: { id: string }) {
  const offline = !useOnline();
  const briefs = useBriefs();
  const { failed } = useScheduled();
  const row = useSameRow(useShown(use(RowsHere))?.find((each) => each.id === id));
  const brief = briefs?.find((each) => each.ran.some((ran) => ran.run.session === id));
  const run = brief?.ran.find((each) => each.run.session === id);
  // Deleted while it's open: its schedule's newest chat takes its place, else the list.
  const was = useRef<string>(undefined);
  useEffect(() => {
    if (brief) was.current = brief.each.id;
    if (brief || !briefs || !was.current) return;
    const left = briefs.find((each) => each.each.id === was.current)?.ran.find((each) => each.row && !each.row.archived);
    was.current = undefined;
    if (left) openRun(left.row!.id);
    else backToSchedules();
  }, [brief, briefs]);
  const next = briefs?.filter((each) => each !== brief && !each.each.archived && each.news && each.news.kind !== "working").sort((a, b) => Number(b.news!.kind === "needs") - Number(a.news!.kind === "needs") || a.news!.ran.at - b.news!.ran.at)[0];
  const name = { name: brief?.name ?? row?.title ?? W.runs };
  return (
    // Not SettingsFrame: its look for settings' cards would reach the thread's.
    <main aria-label={PAGES.scheduled.name} className="@container flex min-h-0 flex-1 flex-col">
      <div className="settings-top shrink-0 px-4.5">
        <Crumbs
          title={PAGES.scheduled.name}
          icon={pageIcon("scheduled", PAGES.scheduled.ink)}
          onTitle={backToSchedules}
          steps={brief && run && brief.ran.some((each) => each.row && each.row.id !== id) ? [{ ...name, onOpen: () => editInPage(brief.each.id) }, { name: runTime(run.at) }] : [name]}
          end={
            brief && (
              <ScheduleTools brief={brief} className="text-end">
                {run && (
                  <MenuButton name="Chat">
                    <RunItems brief={brief} ran={run} open />
                  </MenuButton>
                )}
                {next && (
                  <Button variant="ghost" size="xs" title={next.name} className="max-w-48 min-w-0 shrink text-muted-foreground" onClick={() => openRun(next.news!.ran.row!.id)}>
                    <span className="truncate">Next: {next.name}</span>
                    <ArrowRight />
                  </Button>
                )}
              </ScheduleTools>
            )
          }
        />
      </div>
      {failed && (
        <div className="px-4.5 pb-2">
          <Failed error={W.failed(failed)} action={W.dismiss} onAction={dismissFailed} />
        </div>
      )}
      <div data-tabs-on-page className="flex min-h-0 flex-1 flex-col px-2.5 pb-2.5">
        <TabBar owner={id} row={row} offline={offline} tools={null} />
        <SessionThread id={id} />
      </div>
    </main>
  );
}
