// Three ways projects and spaces could relate, drawn on the real shell (scheduled/real.tsx's) and the real sidebar's
// parts on a fake daemon, before any of it is built: `?v=` picks the model, a flag its state. Not the app.
//   a              A · a space is a project: brigadier's space with two folders. `&new=1` the page past the last space,
//                  `&switch=1` the switcher
//   b              B · a space holds projects, and starts with one: Work, of brigadier, website and relay. `&one=1` docs,
//                  a space of one; `&menu=1` Work's menu, `&menu=2` a project group's; `&drag=1` docs held over Work in
//                  the foot; `&new=1` New space; `&switch=1` the switcher
//   c              C · Inbox is home, spaces are optional: the Inbox, by project. `&space=1` the made space Client work;
//                  `&new=1` New space as a form
import "./shim";
// First, as main.tsx starts with Git's panel: it sets the daemon's Git handler once the daemon has loaded.
import "../../src/panel/git";
import { type ReactNode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";

import "./mockup.css";
import { SidebarProvider } from "../../src/components/sidebar";
import { NavRow } from "../../src/components/nav";
import { Chat, Plus } from "../../src/icons";
import { NextSpace } from "../../src/projects/next-space";
import { useWarmProjects } from "../../src/projects/adding";
import { TabBar } from "../../src/shell/tab-bar";
import { TabbedMain } from "../../src/shell/tab-views";
import { TitlebarNav } from "../../src/shell/titlebar";
import { ProjectMenuItems } from "../../src/sidebar/project-row";
import { tintOf } from "../../src/sidebar/row";
import { ALL, ClearLine, SectionLabel, type Space } from "../../src/sidebar/space";
import { ADD_WORDS } from "../../../shared/projects";
import { attentionOf, needsYou, type Project } from "../../../shared/rows";
import { Lights } from "../pages/project";
import { ThreadBody } from "../pages/thread";
import { CLIENT, fakeDaemon, PERSONAL, projectOf, PROJECTS, ROWS, rowsIn, rowsOf, WORK } from "./fake";
import { Caption, Column, Foot, type FootIcon, FolderRow, Group, GroupMenuItems, Header, NewSessionRow, NewSpaceForm, Row, SpaceMenuItems, Switcher, type SwitchRow } from "./parts";

const query = new URLSearchParams(location.search);
const view = query.get("v") ?? "a";
const flag = (key: string) => query.get(key) === "1";
const menu = query.get("menu");
const making = flag("new");
// The colour no project or space has yet, New space's.
const NEXT = 9;

// New project's page, its words New space's.
Object.assign(ADD_WORDS as Record<string, unknown>, { field: "New space", name: "Name the new space", create: "Create space" });

const inbox: Space = { id: ALL, rows: ROWS };
const spaceOf = (project: Project, ...of: string[]): Space => ({ id: project.id, project, rows: ROWS.filter((each) => (of.length ? of : [project.id]).includes(each.project ?? "")) });
const waiting = (space: Space) => attentionOf(space.rows, "s1");
/** The foot's icons for `spaces`, `here` lit; the Inbox counts what waits, a space shows its dot. */
const footOf = (spaces: Space[], here: string | null): FootIcon[] =>
  spaces.map((space) => (space.project ? { space, pressed: space.id === here, dot: space.id !== here && waiting(space) } : { space, pressed: space.id === here, count: space.id === here ? 0 : ROWS.filter((each) => each.id !== "s1" && attentionOf([each], "s1")).length }));
const countOf = (space: Space) => (space.project ? String(space.rows.length) : `${ROWS.filter(needsYou).length} need you`);
const row = (id: string, badged = false) => <Row key={id} row={rowsOf(id)[0]!} badged={badged} />;
const rows = (ids: string[], badged = false) => ids.map((id) => row(id, badged));

// A: the Inbox and a space per project.
const A_SPACES = [inbox, ...PROJECTS.map((each) => spaceOf(each))];
const brigadier = A_SPACES[1]!;

function DrawA({ onTint }: { onTint: (tint: number) => void }) {
  const foot = <Foot icons={footOf(A_SPACES, making ? null : "brigadier")} newTint={making ? NEXT : undefined} />;
  if (making)
    return (
      <Column page foot={foot}>
        <NextSpace initial="" next={NEXT} active offline={false} onPreview={onTint} onCancel={() => {}} />
      </Column>
    );
  const switcher = flag("switch") && <Switcher placeholder="Jump to a space" rows={A_SPACES.map((space, at): SwitchRow => ({ space, count: countOf(space), here: space === brigadier, dot: waiting(space), key: at + 1 }))} />;
  return (
    <Column foot={foot} header={<Header space={brigadier} menu={<ProjectMenuItems project={brigadier.project!} chats={brigadier.rows} />} switcher={switcher || undefined} />}>
      <ul className="sidebar-drop flex flex-col gap-px">{row("b1")}</ul>
      <ClearLine rows={brigadier.rows} />
      <ul className="sidebar-drop flex flex-1 flex-col gap-px">
        <FolderRow name="Sidebar" open rows={rowsOf("b2", "b3")} />
        <FolderRow name="Release 0.3" open={false} rows={rowsOf("b4", "b5")} />
        {rows(["s1", "b6", "b7"])}
        <li>
          <NewSessionRow />
        </li>
      </ul>
    </Column>
  );
}

// B: the Inbox, then spaces of one project or several.
const work = spaceOf(WORK, "brigadier", "website", "relay");
const personal = spaceOf(PERSONAL, "mobile", "dotfiles");
const docs = spaceOf(projectOf("docs"));
const B_SPACES = [inbox, work, personal, docs];

function DrawB({ onTint }: { onTint: (tint: number) => void }) {
  const here = making ? null : flag("one") ? "docs" : "work";
  const foot = <Foot icons={footOf(B_SPACES, here)} newTint={making ? NEXT : undefined} drag={flag("drag") ? { held: "docs", over: "work", label: "Add docs to Work" } : undefined} />;
  if (making)
    return (
      <Column page foot={foot}>
        <div className="flex min-h-0 flex-1 flex-col gap-2">
          <div className="min-h-0 flex-1">
            <NextSpace initial="" next={NEXT} active offline={false} onPreview={onTint} onCancel={() => {}} />
          </div>
          <p className="shrink-0 px-2 pb-1 text-2xs text-faint-foreground">A space can hold more than one project. Add more any time.</p>
        </div>
      </Column>
    );
  if (here === "docs")
    return (
      <Column foot={foot} header={<Header space={docs} menu={<ProjectMenuItems project={docs.project!} chats={docs.rows} />} />}>
        <ul className="sidebar-drop flex min-h-2 flex-col gap-px" />
        <ClearLine rows={docs.rows} />
        <ul className="sidebar-drop flex flex-1 flex-col gap-px">
          {rows(["d1", "d2"])}
          <li>
            <NewSessionRow />
          </li>
        </ul>
      </Column>
    );
  const switcher =
    flag("switch") && (
      <Switcher
        placeholder="Jump to a space or project"
        rows={B_SPACES.flatMap((space, at): SwitchRow[] => [
          { space, count: countOf(space), here: space === work, dot: waiting(space), key: at + 1 },
          // A space of several lists its projects under it.
          ...(space.project && space !== docs ? [...new Set(space.rows.map((each) => each.project!))].map((id) => ({ space: spaceOf(projectOf(id)), count: String(rowsIn(id).length), under: true })) : []),
        ])}
      />
    );
  return (
    <Column foot={foot} header={<Header space={work} menu={<SpaceMenuItems name="Work" />} menuOpen={menu === "1"} switcher={switcher || undefined} />}>
      <NewSessionRow />
      <ul className="sidebar-drop flex flex-col gap-px">{rows(["b1", "w3"], true)}</ul>
      <ClearLine rows={work.rows} />
      <div className="flex flex-col gap-2 pb-2">
        <ul className="flex flex-col gap-px">
          <FolderRow name="Launch week" open badged rows={rowsOf("w1", "b5")} />
        </ul>
        <Group project={projectOf("brigadier")} open menu={<GroupMenuItems to={[personal, docs]} />} menuOpen={menu === "2"}>
          <FolderRow name="Sidebar" open={false} rows={rowsOf("b2", "b3")} />
          {rows(["s1", "b4", "b6", "b7"])}
        </Group>
        <Group project={projectOf("website")} open>
          {row("w2")}
        </Group>
        <Group project={projectOf("relay")} open={false}>
          {row("r1")}
        </Group>
      </div>
    </Column>
  );
}

// C: the Inbox by project, and one space made on purpose.
const client = spaceOf(CLIENT, "website", "relay");
const C_SPACES = [inbox, client];

function DrawC({ tint, onTint }: { tint: number; onTint: (tint: number) => void }) {
  const here = making ? null : flag("space") ? "client" : ALL;
  const foot = <Foot icons={footOf(C_SPACES, here)} newTint={making ? tint : undefined} />;
  if (making)
    return (
      <Column page foot={foot}>
        <NewSpaceForm tint={tint} onTint={onTint} ticked={["website", "relay"]} />
      </Column>
    );
  if (here === "client")
    return (
      <Column foot={foot} header={<Header space={client} menu={<SpaceMenuItems name="Client work" />} />}>
        <NewSessionRow />
        <ul className="sidebar-drop flex flex-col gap-px">{row("w3", true)}</ul>
        <ClearLine rows={client.rows} />
        <div className="flex flex-col gap-2 pb-2">
          <Group project={projectOf("website")} open>
            {rows(["w1", "w2"])}
          </Group>
          <Group project={projectOf("relay")} open>
            {rows(["r1", "r2"])}
          </Group>
        </div>
      </Column>
    );
  // What needs you comes first, out of its group.
  const closed = (id: string) => (
    <Group key={id} project={projectOf(id)} open={false}>
      {rowsIn(id).filter((each) => each.mark === "working" && !needsYou(each)).map((each) => row(each.id))}
    </Group>
  );
  return (
    <Column foot={foot} header={<Header space={inbox} />}>
      <section>
        <SectionLabel>Needs you</SectionLabel>
        <ul className="sidebar-drop flex flex-col gap-px">{rows(["b2", "m1", "r2"], true)}</ul>
      </section>
      <div className="flex flex-col gap-1 pt-2">
        <Group project={projectOf("brigadier")} open>
          <FolderRow name="Sidebar" open rows={rowsOf("b3")} />
          <FolderRow name="Release 0.3" open={false} rows={rowsOf("b4", "b5")} />
          {row("s1")}
        </Group>
        {["website", "mobile", "relay", "docs"].map(closed)}
        <Group project={projectOf("dotfiles")} open>
          {row("f1")}
        </Group>
        <Group badge={<Chat aria-hidden className="size-icon-md shrink-0" />} name="Chats" open={false}>
          {row("c2", false)}
        </Group>
        <NavRow className="shrink-0 text-faint-foreground">
          <Plus />
          Add project
        </NavRow>
      </div>
    </Column>
  );
}

const CAPTIONS: Record<string, string> = { a: "A · A space is a project", b: "B · A space holds projects, and starts with one", c: "C · Inbox is home, spaces are optional" };
const START: Record<string, number | null> = { a: tintOf(projectOf("brigadier")), b: flag("one") ? tintOf(projectOf("docs")) : tintOf(WORK), c: flag("space") ? tintOf(CLIENT) : null };

function Page() {
  // A step taken once the fake daemon is up, so the composer's first asks aren't refused as disconnected.
  const [ready, setReady] = useState(false);
  const [tint, setTint] = useState<number | null>(making ? NEXT : START[view]!);
  useEffect(() => void setTimeout(() => setReady(true), 150), []);
  const onTint = (next: number) => setTint(next);
  // The app warms New space's nearby folders as it starts; this does the same.
  useWarmProjects();
  const sidebar: ReactNode = view === "b" ? <DrawB onTint={onTint} /> : view === "c" ? <DrawC tint={tint ?? NEXT} onTint={onTint} /> : <DrawA onTint={onTint} />;
  return (
    <div className="fixed inset-0">
      <SidebarProvider open onOpenChange={() => {}} className="frame-ground" data-tint={tint ?? undefined} data-library="projects">
        {sidebar}
        <div className="content-card flex min-w-0 flex-1 flex-col overflow-x-clip">
          <TabbedMain owner="s1" archived={false}>
            {ready && <ThreadBody row={ROWS[0]!} />}
          </TabbedMain>
        </div>
        <TabBar owner="s1" offline={false} />
        <TitlebarNav hash="#thread/s1" rows={ROWS} />
      </SidebarProvider>
      <Lights className="fixed top-4 left-4" />
      <Caption>{CAPTIONS[view] ?? ""}</Caption>
    </div>
  );
}

fakeDaemon();
createRoot(document.getElementById("root")!).render(<Page />);
