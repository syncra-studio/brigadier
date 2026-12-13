// Spaces the user makes, holding the projects and chats they put in them, drawn on the real shell (scheduled/real.tsx's)
// and the real sidebar's parts on a fake daemon, before any of it is built. Not the app.
//   v=groups (default)  inside Work: loose chats and folders, then each project as a group, then Add project
//   v=list              inside Work: one list newest first, each chat badged, the projects as a filter row above
// Shared views, on the groups layout: `new=1` + made a space, `swipe=1` the pull past the last space, `add=1` the New
// project page adding to Work, `picker=1` the composer's project pill, `switch=1` the switcher, `menu=1` a space's
// menu (`&confirm=1` its Delete asking), `menu=2` a project's, `drag=1` a chat held over Main's icon, `drag=2` a project,
// `first=1` after the update, `inbox=1` the Inbox across spaces.
// Folders: `folder=` new, naming, closed, hover, drag, into, menu. Windows: `win=` two, menu, elsewhere, list.
// Live folders: `live=` runs, runs-closed, runs-menu, prs, prs-empty, prs-menu, make, keep, both. Any view: `theme=light`.
// `frame=1` is one window of `win=two`, uncaptioned; with `space=main&chat=c4` it's on Main and its loose chat.
import "./shim";
// First, as main.tsx starts with Git's panel: it sets the daemon's Git handler once the daemon has loaded.
import "../../src/panel/git";
import { type ReactNode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";

import "./mockup.css";
import { ConfirmDialog } from "../../src/components/confirm-dialog";
import { Sheet } from "../../src/components/dialog";
import { DropdownMenuItem } from "../../src/components/menu";
import { SidebarProvider } from "../../src/components/sidebar";
import { ExternalLink, FolderPlus } from "../../src/icons";
import { HomeDraft } from "../../src/home/home";
import { setHomeDraft } from "../../src/home/start";
import { NextSpace } from "../../src/projects/next-space";
import { useWarmProjects } from "../../src/projects/adding";
import { TabBar } from "../../src/shell/tab-bar";
import { HOME } from "../../src/shell/tab-store";
import { TabbedMain } from "../../src/shell/tab-views";
import { TitlebarNav } from "../../src/shell/titlebar";
import { tintOf } from "../../src/sidebar/row";
import { ALL, ClearLine, SectionLabel, type Space } from "../../src/sidebar/space";
import { ADD_WORDS } from "../../../shared/projects";
import { attentionOf, needsYou, type Project } from "../../../shared/rows";
import type { SessionRow } from "../../src/sidebar/words";
import { Lights } from "../pages/project";
import { ThreadBody } from "../pages/thread";
import { ACTIVE, fakeDaemon, IN_WORK, MAIN, projectOf, PROJECTS, PULLS, ROWS, RUNS, rowsIn, rowsOf, spaceIdOf, UNTITLED, WORK } from "./fake";
import { ChatMenu, FolderMenuItems, FolderRow, Group, Held, InsertBar, RightClick, Row } from "./folders";
import { CLOCK, PR, PullRow, PullsMenuItems, QuietLine, RunsMenuItems, ScheduleRowMenu, SpaceRightClick } from "./live";
import { ScheduledDetail, ScheduledList } from "../scheduled/parts";
import { ElsewhereRow, OtherThread, TwoWindows, WindowMenu } from "./windows";
import { BadgeRow, Caption, Column, type Drag, EmptyNewSpace, Foot, type FootIcon, HeldChat, Header, Hint, ProjectMenuItems, QuietRow, SpaceMenuItems, SpaceProjectSheet, Switcher } from "./parts";

const query = new URLSearchParams(location.search);
const list = query.get("v") === "list";
const flag = (key: string) => query.get(key) === "1";
const menu = query.get("menu");
const drag = query.get("drag");
const [making, swiping, adding, picking, switching, first, inbox] = ["new", "swipe", "add", "picker", "switch", "first", "inbox"].map(flag);
const folder = query.get("folder");
const win = query.get("win");
const live = query.get("live");
// Light: the mockups' light theme (theme.css's theme-light), which has no thread yet, so the window shows Home's composer.
const light = query.get("theme") === "light";
if (light) document.documentElement.classList.add("theme-light");
const [framed, onMain, confirming] = ["frame", "space", "confirm"].map((key) => Boolean(query.get(key)));
const home = making || picking || light;

// The New project page, headed for the space it adds to.
if (adding) Object.assign(ADD_WORDS as Record<string, unknown>, { field: "Add to Work" });

const spaceOf = (project: Project, everything = false): Space => ({ id: project.id, project, rows: everything ? ROWS : ROWS.filter((each) => spaceIdOf(each) === project.id) });
const all: Space = { id: ALL, rows: ROWS };
// After the update Main holds everything; else Work has been made and three projects moved in.
const main = spaceOf(MAIN, first);
const work = spaceOf(WORK);
const SPACES = first ? [all, main] : [all, main, work];
const here = inbox ? all : first || onMain ? main : work;
const untitled: Space = { id: UNTITLED.id, project: UNTITLED, rows: [] };

const waiting = (space: Space) => attentionOf(space.rows, "s1");
/** The foot's icons, `here` lit (none while a new space is): the Inbox counts what waits, a space shows its dot. */
const foot: FootIcon[] = SPACES.map((space) => {
  const pressed = !making && space === here;
  return space.project ? { space, pressed, dot: !pressed && waiting(space) } : { space, pressed, count: pressed ? 0 : ROWS.filter((each) => each.id !== "s1" && attentionOf([each], "s1")).length };
});
const loose = (space: Space) => space.rows.filter((each) => !each.project).length;
const countOf = (space: Space) => (space.project ? `${new Set(space.rows.flatMap((each) => each.project ?? [])).size} projects · ${loose(space)} chat${loose(space) === 1 ? "" : "s"}` : `${ROWS.filter(needsYou).length} need you`);
const row = (id: string, badged = false) => <Row key={id} row={rowsOf(id)[0]!} badged={badged} />;
const rows = (ids: string[], badged = false) => ids.map((id) => row(id, badged));

const HELD: Record<string, Drag> = {
  "1": { held: <HeldChat title={rowsOf("c1")[0]!.title} />, over: "main", label: "Move to Main" },
  "2": { held: <HeldChat project={projectOf("relay")} title="relay" />, over: "main", label: "Move relay to Main" },
};

const LAUNCH = rowsOf("w1", "c3", "r2");
const c1 = rowsOf("c1")[0]!;
const holding = (
  <Held>
    <HeldChat title={c1.title} />
  </Held>
);
const firstItem = (icon: ReactNode, words: string) => (
  <DropdownMenuItem>
    {icon}
    {words}
  </DropdownMenuItem>
);
// c1's right-click menu, opened, where a view adds to it: New Folder first, or Open in New Window.
const C1_MENU = folder === "new" ? firstItem(<FolderPlus />, "New Folder") : win === "menu" ? firstItem(<ExternalLink />, "Open in New Window") : null;

// The new pull request, rolled into the closed Pull requests folder's mark.
const FRESH = [{ id: "pr", mark: "unread" } as unknown as SessionRow];

/** The two live folders, as `live=` shows them: Morning triage's runs and Work's pull requests waiting on you. */
function LiveFolders() {
  const runs = live === "runs" || live === "runs-menu";
  const pulls = live === "prs" || live === "prs-empty" || live === "prs-menu" || live === "both";
  const empty = live === "prs-empty";
  const runItems = (
    <>
      {RUNS.slice(0, 1).map((each) => <Row key={each.id} row={each} indent />)}
      <QuietLine>Fri · skipped, Mac asleep</QuietLine>
      {RUNS.slice(1).map((each) => <Row key={each.id} row={each} indent />)}
    </>
  );
  return (
    <>
      <FolderRow
        name="Morning triage"
        open={runs}
        rows={RUNS}
        menu={<RunsMenuItems />}
        menuOpen={live === "runs-menu"}
        live={{ mark: CLOCK, count: 12, tip: live === "runs" ? "Next run tomorrow at 09:00 · Weekdays" : undefined, items: runItems }}
      />
      <FolderRow
        name="Pull requests"
        open={pulls}
        rows={empty ? [] : FRESH}
        menu={<PullsMenuItems />}
        menuOpen={live === "prs-menu"}
        live={{ mark: PR, count: empty ? 0 : PULLS.length, items: empty ? <QuietLine>No pull requests waiting</QuietLine> : PULLS.map((each) => <PullRow key={each.number} pull={each} />) }}
      />
    </>
  );
}

/** Work, as project groups: New chat, its loose chats and folders, each project with its chats, Add project. */
function Groups() {
  const closed = ["closed", "hover", "into"].includes(folder ?? "") || (Boolean(live) && live !== "both");
  const lifted = folder === "drag" || folder === "into";
  return (
    <>
      <QuietRow>New chat</QuietRow>
      <ClearLine rows={work.rows} />
      <ul className="sidebar-drop flex flex-col gap-px pb-2">
        {folder === "naming" && <FolderRow name="Untitled" open naming rows={[c1]} />}
        <FolderRow
          name="Launch week"
          open={!closed}
          badged
          rows={LAUNCH}
          peek={folder === "hover"}
          lit={folder === "into"}
          menu={<FolderMenuItems count={LAUNCH.length} />}
          menuOpen={folder === "menu"}
          held={folder === "into" && holding}
          insert={folder === "drag" ? { at: 2, bar: <InsertBar indent held={holding} /> } : undefined}
        />
        {live && live !== "make" && live !== "keep" && <LiveFolders />}
        {folder !== "naming" && <Row row={c1} menu={C1_MENU && <ChatMenu row={c1} first={C1_MENU} />} dim={lifted} />}
        {row("c2")}
      </ul>
      <div className="flex flex-col gap-2 pb-2">
        <Group project={projectOf("brigadier")} rows={rowsIn("brigadier")} open more={3} menu={<ProjectMenuItems to={[MAIN]} />} menuOpen={menu === "2"}>
          <FolderRow name="Sidebar" open={false} rows={folder === "closed" ? rowsOf("s1", "b2", "b3") : rowsOf("b2", "b3")} />
          {rows(folder === "closed" ? ["b4", "b6"] : ["s1", "b4", "b6"])}
        </Group>
        <Group project={projectOf("website")} rows={rowsOf("w2", "w3")} open>
          {row("w2")}
          {win === "elsewhere" ? <ElsewhereRow row={rowsOf("w3")[0]!} /> : row("w3")}
        </Group>
        <Group project={projectOf("relay")} rows={rowsOf("r1")} open={false} held={drag === "2"} />
        <QuietRow>Add project</QuietRow>
        {live === "make" && <SpaceRightClick />}
      </div>
      {C1_MENU && <RightClick id="c1" />}
    </>
  );
}

/** Work, as one list, newest first; a folder sits where its newest chat would. */
function List() {
  return (
    <>
      <QuietRow>New chat</QuietRow>
      <ClearLine rows={work.rows} />
      <BadgeRow projects={IN_WORK.map(projectOf)} />
      <ul className="sidebar-drop flex flex-col gap-px pb-2">
        {row("s1", true)}
        <FolderRow name="Launch week" open badged rows={LAUNCH} />
        {row("c1", true)}
        <FolderRow name="Sidebar" open={false} badged rows={rowsOf("b2", "b3")} />
        {rows(["b4", "r1", "c2", "b6", "w2", "w3"], true)}
      </ul>
    </>
  );
}

/** Main, as a window shows it: its loose chat, then mobile, docs and dotfiles. */
function MainGroups() {
  return (
    <>
      <QuietRow>New chat</QuietRow>
      <ul className="sidebar-drop flex flex-col gap-px pb-2">{row("c4")}</ul>
      <div className="flex flex-col gap-2 pb-2">
        {["mobile", "docs"].map((id) => (
          <Group key={id} project={projectOf(id)} rows={rowsIn(id)} open>
            {rows(rowsIn(id).map((each) => each.id))}
          </Group>
        ))}
        <Group project={projectOf("dotfiles")} rows={rowsIn("dotfiles")} open={false} />
        <QuietRow>Add project</QuietRow>
      </div>
    </>
  );
}

/** Main just after the update: all six projects, the loose chats, and the one-time line. */
function First() {
  return (
    <>
      <QuietRow>New chat</QuietRow>
      <Hint>All your projects are here, in Main. Press + at the bottom to make a space and split them up.</Hint>
      <ClearLine rows={main.rows} />
      <ul className="sidebar-drop flex flex-col gap-px pb-2">{rows(["c4", "c1", "c3", "c2"])}</ul>
      <div className="flex flex-col gap-2 pb-2">
        <Group project={projectOf("brigadier")} rows={rowsIn("brigadier")} open more={5}>
          {rows(["s1", "b2", "b3"])}
        </Group>
        {["website", "mobile", "relay", "docs", "dotfiles"].map((id) => (
          <Group key={id} project={projectOf(id)} rows={rowsIn(id)} open={false} />
        ))}
        <QuietRow>Add project</QuietRow>
      </div>
    </>
  );
}

/** The Inbox across spaces, as All's sections: each row badged with its space. No Add project: there's no list to add to. */
function Inbox() {
  const spaced = (ids: string[]) => ids.map((id) => {
    const each = rowsOf(id)[0]!;
    return <Row key={id} row={each} space={spaceIdOf(each) === "main" ? MAIN : WORK} />;
  });
  return (
    <>
      <section>
        <SectionLabel>Needs you</SectionLabel>
        <ul className="sidebar-drop flex flex-col gap-px">{spaced(["b2", "c4", "m1", "r2"])}</ul>
      </section>
      <section className="pt-2">
        <SectionLabel>Working</SectionLabel>
        <ul className="sidebar-drop flex flex-col gap-px">{spaced(["s1", "w1", "b3", "b4", "r1", "c2"])}</ul>
      </section>
      <section className="pt-2">
        <SectionLabel>Quiet</SectionLabel>
        <ul className="sidebar-drop flex flex-col gap-px">{spaced(["c1", "d1", "b6", "w2"])}</ul>
      </section>
    </>
  );
}

function Sidebar() {
  const footer = <Foot icons={foot} fresh={making ? untitled : undefined} drag={drag ? HELD[drag] : undefined} plusTip={inbox} />;
  if (making)
    return (
      <Column foot={footer} header={<Header space={untitled} naming />}>
        <EmptyNewSpace from={PROJECTS.map((project) => ({ project, space: IN_WORK.includes(project.id) ? "Work" : "Main" }))} />
      </Column>
    );
  if (adding)
    return (
      <Column page foot={footer}>
        <NextSpace initial="" next={3} active offline={false} onPreview={() => {}} onCancel={() => {}} />
      </Column>
    );
  if (inbox)
    return (
      <Column foot={footer} header={<Header space={all} />}>
        <Inbox />
      </Column>
    );
  const switcher = switching && <Switcher rows={SPACES.map((space, at) => ({ space, count: countOf(space), here: space === here, dot: waiting(space), key: at + 1 }))} />;
  return (
    <Column pull={swiping} foot={footer} header={<Header space={here} menu={<SpaceMenuItems only={first} />} menuOpen={menu === "1" && !confirming} switcher={switcher || undefined} />}>
      {first ? <First /> : onMain ? <MainGroups /> : list ? <List /> : <Groups />}
    </Column>
  );
}

const inWork = ROWS.filter((each) => spaceIdOf(each) === "work").length;
const CAPTIONS: [boolean, string][] = [
  [making, "New space: made at once as Untitled, its name selected. Nothing is kept until you name it, add a project or send a chat: swipe back from it untouched and no space is left behind"],
  [swiping, "Let go: New space. The list slides, cut at the sidebar's padding"],
  [adding, "Add to Work: today's New project page, whole, landing in this space. The Library's New project stays, and lands in the space you came from"],
  [picking, "The composer's project pill in Work: this space's projects, the last used ticked, No project, Add a project…"],
  [switching, "The switcher: the Inbox, your spaces, New space"],
  [menu === "1" && confirming, "Deleting a space says in one line where its projects and chats go"],
  [menu === "1", "A space's menu: any space can be deleted, unless it's the only one"],
  [menu === "2", "A project's menu: move it to another space, or remove it from Brigadier"],
  [drag === "1", "A chat dragged onto another space's icon, held up and right of the pointer: Move to Main"],
  [drag === "2", "A project dragged onto another space's icon, held up and right of the pointer: Move relay to Main"],
  [first, "After the update: every project in Main, and one line saying + makes a space to split them up"],
  [inbox, "The Inbox spans every space: each row shows its space. It has no Add project; its + is still New space"],
  [folder === "new", "Right-click a chat or the list's empty space: New Folder comes first"],
  [folder === "naming", "New Folder: an Untitled folder holding the chat you right-clicked, its name selected to type over"],
  [folder === "closed", "Closed folders: the open chat stays showing under Sidebar; what's hidden rolls into one mark, what needs you first, else a spinner"],
  [folder === "hover", "Resting on a closed folder: its chats beside it, newest first, the search field ready"],
  [folder === "drag", "Dragging a chat: the drop line between two chats, a step in because it's inside Launch week"],
  [folder === "into", "Held over a folder's middle: the row lights, and letting go drops the chat into it"],
  [folder === "menu", "A folder's menu: deleting it keeps its chats, moved up a level"],
  [win === "two", "Each window has its own space, chat, tabs and side panel."],
  [win === "menu", "A chat's menu: Open in New Window. File > New Window (⇧⌘N) opens on the same space with the composer ready"],
  [win === "elsewhere", "Docs search is open in another window: the mark takes you there. A chat shows in one window at a time"],
  [live === "runs", "A live folder: Morning triage keeps the chats it starts, newest first. Its clock marks it, resting shows the next run, a skipped run is a quiet line, the newest unread has its dot. Drag a run out to keep it"],
  [live === "runs-closed", "Live folders closed: a folder like any, with a quiet count, and what waits on you rolled into one dot"],
  [live === "runs-menu", "A schedule's folder menu: open it, run it, pause it, how many runs to keep. Removing the folder keeps the schedule"],
  [live === "prs", "A live folder of Work's pull requests waiting on you: state and number, a new one unread. A click opens it as the Pull requests page does; merged or closed, it leaves by itself"],
  [live === "prs-empty", "Nothing waiting: the folder stays, saying so"],
  [live === "prs-menu", "Pull requests' folder menu: which ones it shows. Removing it closes no pull request"],
  [live === "make", "Right-click the list: Live folder, under New folder, fills one with this space's pull requests or a schedule's runs"],
  [live === "keep", "Or from the Scheduled page: Keep runs in a folder, in the schedule's own menu"],
  [live === "both", "Live folders among the rest: Launch week, Morning triage and Pull requests read as one kind, only the small mark and count differ"],
  [win === "list", "The Window menu: each window as space · chat, the front one ticked"],
  [list, "Inside a space, as one list: newest first, each chat with its project's badge, the badges above to show one project"],
  [true, "Inside a space, as groups: loose chats and folders first, then each project with its chats (a count, and N more where some are left out), then Add project"],
];
const CAPTION = CAPTIONS.find(([on]) => on)![1];

/** Rewords the real pill with no project picked ("Choose project") as a space's new chat would say it. */
function NoProjectPill() {
  useEffect(() => {
    let frame = 0;
    const look = () => {
      const name = document.querySelector('[aria-label^="Where:"] span.truncate');
      if (!name) return void (frame = requestAnimationFrame(look));
      name.textContent = "No project";
    };
    look();
    return () => cancelAnimationFrame(frame);
  }, []);
  return null;
}

function Page() {
  // A step taken once the fake daemon is up, so the composer's first asks aren't refused as disconnected; the pill's
  // sheet a moment later, once the pill is drawn.
  const [ready, setReady] = useState(false);
  const [sheet, setSheet] = useState(false);
  useEffect(() => {
    if (home) setHomeDraft({ project: picking ? "brigadier" : null });
    setTimeout(() => setReady(true), 150);
    setTimeout(() => setSheet(true), 600);
  }, []);
  // The app warms the New project page's nearby folders as it starts; this does the same.
  useWarmProjects();
  const tint = making ? tintOf(UNTITLED) : inbox ? undefined : tintOf(here.project!);
  const shown = rowsOf(ACTIVE)[0]!;
  const body: ReactNode = home ? <HomeDraft /> : onMain ? <OtherThread row={shown} /> : <ThreadBody row={shown} />;
  return (
    <div className="fixed inset-0">
      <SidebarProvider open onOpenChange={() => {}} className="frame-ground" data-tint={tint ?? undefined} data-library="projects">
        <Sidebar />
        <div className="content-card flex min-w-0 flex-1 flex-col overflow-x-clip">
          <TabbedMain owner={home ? HOME : ACTIVE} archived={false}>
            {ready && body}
          </TabbedMain>
        </div>
        <TabBar owner={home ? HOME : ACTIVE} offline={false} />
        <TitlebarNav hash={home ? "" : `#thread/${ACTIVE}`} rows={ROWS} />
      </SidebarProvider>
      <Lights className="fixed top-4 left-4" />
      {making && ready && <NoProjectPill />}
      {picking && sheet && <SpaceProjectSheet projects={IN_WORK.map(projectOf)} picked="brigadier" />}
      {menu === "1" && confirming && (
        <ConfirmDialog open title="Delete Work?" description={`Its ${IN_WORK.length} projects and ${inWork} chats move to Main.`} confirm="Delete space" destructive onConfirm={() => {}} onOpenChange={() => {}} />
      )}
      {live === "keep" && (
        <>
          <Sheet open onClose={() => {}} title="Scheduled" page>
            <div className="@container flex min-h-0 flex-1 gap-2.5">
              <ScheduledList picked="triage" />
              <ScheduledDetail />
            </div>
          </Sheet>
          <ScheduleRowMenu />
        </>
      )}
      {win === "list" && <WindowMenu windows={["Work · Split invoice export", "Work · Docs search", "Main · Plan the Lisbon trip"]} />}
      {!framed && <Caption>{CAPTION}</Caption>}
    </div>
  );
}

fakeDaemon();
createRoot(document.getElementById("root")!).render(
  win === "two" ? (
    <>
      <TwoWindows />
      <Caption>{CAPTION}</Caption>
    </>
  ) : (
    <Page />
  ),
);
