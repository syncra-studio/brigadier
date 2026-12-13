// Spaces the user makes, holding the projects and chats they put in them, drawn on the real shell (scheduled/real.tsx's)
// and the real sidebar's parts on a fake daemon, before any of it is built. Not the app.
//   v=groups (default)  inside Work: loose chats and folders, then each project as a group, then Add project
//   v=list              inside Work: one list newest first, each chat badged, the projects as a filter row above
// Shared views, on the groups layout: `new=1` + made a space, `swipe=1` the pull past the last space, `add=1` the New
// project page adding to Work, `picker=1` the composer's project pill, `switch=1` the switcher, `menu=1` a space's
// menu, `menu=2` a project's, `drag=1` a chat held over Main's icon, `drag=2` a project, `first=1` after the update,
// `inbox=1` the Inbox across spaces.
import "./shim";
// First, as main.tsx starts with Git's panel: it sets the daemon's Git handler once the daemon has loaded.
import "../../src/panel/git";
import { type ReactNode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";

import "./mockup.css";
import { SidebarProvider } from "../../src/components/sidebar";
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
import { Lights } from "../pages/project";
import { ThreadBody } from "../pages/thread";
import { fakeDaemon, IN_WORK, MAIN, projectOf, PROJECTS, ROWS, rowsOf, spaceIdOf, UNTITLED, WORK } from "./fake";
import { BadgeRow, Caption, Column, type Drag, EmptyNewSpace, Foot, type FootIcon, FolderRow, Group, HeldChat, Header, Hint, ProjectMenuItems, QuietRow, Row, SpaceMenuItems, SpaceProjectSheet, Switcher } from "./parts";

const query = new URLSearchParams(location.search);
const list = query.get("v") === "list";
const flag = (key: string) => query.get(key) === "1";
const menu = query.get("menu");
const drag = query.get("drag");
const [making, swiping, adding, picking, switching, first, inbox] = ["new", "swipe", "add", "picker", "switch", "first", "inbox"].map(flag);
const home = making || picking;

// The New project page, headed for the space it adds to.
if (adding) Object.assign(ADD_WORDS as Record<string, unknown>, { field: "Add to Work" });

const spaceOf = (project: Project, everything = false): Space => ({ id: project.id, project, rows: everything ? ROWS : ROWS.filter((each) => spaceIdOf(each) === project.id) });
const all: Space = { id: ALL, rows: ROWS };
// After the update Main holds everything; else Work has been made and three projects moved in.
const main = spaceOf(MAIN, first);
const work = spaceOf(WORK);
const SPACES = first ? [all, main] : [all, main, work];
const here = inbox ? all : first ? main : work;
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

/** Work, as project groups. */
function Groups() {
  return (
    <>
      <QuietRow>New chat</QuietRow>
      <ClearLine rows={work.rows} />
      <ul className="sidebar-drop flex flex-col gap-px pb-2">
        <FolderRow name="Launch week" open badged rows={rowsOf("w1", "c3", "b5")} />
        {rows(["c1", "c2"])}
      </ul>
      <div className="flex flex-col gap-2 pb-2">
        <Group project={projectOf("brigadier")} open menu={<ProjectMenuItems to={[MAIN]} />} menuOpen={menu === "2"}>
          <FolderRow name="Sidebar" open={false} rows={rowsOf("b2", "b3")} />
          {rows(["s1", "b4", "b6"])}
        </Group>
        <Group project={projectOf("website")} open>
          {row("w2")}
        </Group>
        <Group project={projectOf("relay")} open={false} held={drag === "2"}>
          {row("r1")}
        </Group>
        <QuietRow>Add project</QuietRow>
      </div>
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
        <FolderRow name="Launch week" open badged rows={rowsOf("w1", "c3", "b5")} />
        {row("c1", true)}
        <FolderRow name="Sidebar" open={false} badged rows={rowsOf("b2", "b3")} />
        {rows(["b4", "r1", "c2", "r2", "b6", "w2"], true)}
      </ul>
    </>
  );
}

/** Main just after the update: all six projects, the loose chats, and the one-time line. */
function First() {
  const closed = (id: string, ids: string[] = []) => (
    <Group key={id} project={projectOf(id)} open={false}>
      {ids.length > 0 && rows(ids)}
    </Group>
  );
  return (
    <>
      <QuietRow>New chat</QuietRow>
      <Hint>All your projects are here, in Main. Press + at the bottom to make a space and split them up.</Hint>
      <ClearLine rows={main.rows} />
      <ul className="sidebar-drop flex flex-col gap-px pb-2">{rows(["c4", "c1", "c3", "c2"])}</ul>
      <div className="flex flex-col gap-2 pb-2">
        <Group project={projectOf("brigadier")} open>
          {rows(["s1", "b2", "b3"])}
        </Group>
        {closed("website", ["w1"])}
        {closed("mobile")}
        {closed("relay", ["r1"])}
        {closed("docs")}
        {closed("dotfiles")}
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
    <Column pull={swiping} foot={footer} header={<Header space={here} menu={first ? undefined : <SpaceMenuItems space={WORK} back="Main" />} menuOpen={menu === "1"} switcher={switcher || undefined} />}>
      {first ? <First /> : list ? <List /> : <Groups />}
    </Column>
  );
}

const CAPTION = making
  ? "New space: made at once as Untitled, its name selected. Nothing is kept until you name it, add a project or send a chat: swipe back from it untouched and no space is left behind"
  : swiping
    ? "Let go: New space"
    : adding
      ? "Add to Work: today's New project page, whole, landing in this space. The Library's New project stays, and lands in the space you came from"
      : picking
        ? "The composer's project pill in Work: this space's projects, the last used ticked, No project, Add a project…"
        : switching
          ? "The switcher: the Inbox, your spaces, New space"
          : menu === "1"
            ? "A space's menu: deleting it sends its projects and chats back to Main"
            : menu === "2"
              ? "A project's menu: move it to another space, or remove it from Brigadier"
              : drag === "1"
                ? "A chat dragged onto another space's icon: Move to Main"
                : drag === "2"
                  ? "A project dragged onto another space's icon: Move relay to Main"
                  : first
                    ? "After the update: every project in Main, and one line saying + makes a space to split them up"
                    : inbox
                      ? "The Inbox spans every space: each row shows its space. It has no Add project; its + is still New space"
                      : list
                        ? "Inside a space, as one list: newest first, each chat with its project's badge, the badges above to show one project"
                        : "Inside a space, as groups: loose chats and folders first, then each project with its chats, then Add project";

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
  const body: ReactNode = home ? <HomeDraft /> : <ThreadBody row={ROWS[0]!} />;
  return (
    <div className="fixed inset-0">
      <SidebarProvider open onOpenChange={() => {}} className="frame-ground" data-tint={tint ?? undefined} data-library="projects">
        <Sidebar />
        <div className="content-card flex min-w-0 flex-1 flex-col overflow-x-clip">
          <TabbedMain owner={home ? HOME : "s1"} archived={false}>
            {ready && body}
          </TabbedMain>
        </div>
        <TabBar owner={home ? HOME : "s1"} offline={false} />
        <TitlebarNav hash={home ? "" : "#thread/s1"} rows={ROWS} />
      </SidebarProvider>
      <Lights className="fixed top-4 left-4" />
      {making && ready && <NoProjectPill />}
      {picking && sheet && <SpaceProjectSheet projects={IN_WORK.map(projectOf)} picked="brigadier" />}
      <Caption>{CAPTION}</Caption>
    </div>
  );
}

fakeDaemon();
createRoot(document.getElementById("root")!).render(<Page />);
