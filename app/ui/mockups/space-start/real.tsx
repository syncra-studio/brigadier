// Mockup only: how a chat starts, a space's first chat starts and a project is added, drawn four ways (and a fifth, and
// today's to compare) on the real redesign's sidebar and Home, on a fake daemon (../space-manage/real.tsx's way).
//   `d=`: today, a (one row), b (ghost slot), c (welcome in the list), d (Home leads), e (welcome, then one row).
//   `s=`: 1 a new empty space, 2 loose chats only, 3 two projects and chats. Home shows on the right in each.
//   `plus=1`: the foot's + menu open, where Add project lives once the list drops it. `hover=1`: A's row pointed at.
//   `shot=1`: the view in a 1440x900 frame, the app's window.
import "../spaces/shim";
import "../../src/panel/git";

import { type ReactNode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";

import "./mockup.css";
import { SidebarProvider } from "../../src/components/sidebar";
import { HomeDraft } from "../../src/home/home";
import { setHomeDraft } from "../../src/home/start";
import { TabBar } from "../../src/shell/tab-bar";
import { HOME } from "../../src/shell/tab-store";
import { TabbedMain } from "../../src/shell/tab-views";
import { TitlebarNav } from "../../src/shell/titlebar";
import { byLastSend } from "../../src/sidebar/drop";
import { nest } from "../../src/sidebar/folders";
import { Groups, layGroup, QuietRow } from "../../src/sidebar/groups";
import { Pins } from "../../src/sidebar/pins";
import { SessionRowItem } from "../../src/sidebar/row";
import { ClearLine, TopPill } from "../../src/sidebar/space";
import type { SessionRow } from "../../src/sidebar/words";
import { attentionOf } from "../../../shared/rows";
import { Lights } from "../pages/project";
import { PROJECTS } from "../spaces/fake";
import { ALL_ROWS, FOLDERS, fakeDaemon, project, rowsInSpace, within } from "../space-shape/data";
import { DEFAULT, type Look, PERSONAL, RESEARCH, WORK } from "../space-manage/data";
import { Caption, Column, Foot, type FootIcon, Header } from "../space-manage/parts";
import { PlusItems } from "../space-manage/plus";
import { GhostGroup, HomeCards, NewChatRow, OneRow, OpenWhere, Welcome } from "./parts";

const params = new URLSearchParams(location.search);
const d = params.get("d") ?? "a";
const s = Number(params.get("s") ?? 1) as 1 | 2 | 3;
const plus = params.has("plus");
const hover = params.has("hover");
const noop = () => {};

/** The three states: a space just made, one of loose chats only, one with two projects and chats. */
const STATES = {
  1: { look: RESEARCH, rows: [] as SessionRow[], projects: [] as string[] },
  2: { look: PERSONAL, rows: rowsInSpace("personal"), projects: [] as string[] },
  3: { look: WORK, rows: rowsInSpace("work"), projects: ["brigadier", "website"] },
};
const state = STATES[s];
const here = state.look;

/** What each direction puts in the list: the empty space's whole list, the start row, what follows the groups. */
type Way = { name: string; empty: ReactNode; start: ReactNode; after?: ReactNode; today?: boolean; home?: ReactNode; says: Record<1 | 2 | 3, string> };
const WAYS: Record<string, Way> = {
  today: {
    name: "Today",
    empty: (
      <>
        <NewChatRow />
        <QuietRow onClick={noop}>Add project</QuietRow>
      </>
    ),
    start: <NewChatRow />,
    today: true,
    says: { 1: "Today, a new space: New chat and Add project, two twin rows", 2: "Today, loose chats only: Add project under the Chats group", 3: "Today, with projects: New chat alone" },
  },
  a: {
    name: "A · One row",
    empty: <OneRow shown />,
    start: <OneRow shown={s < 3} hover={hover} />,
    says: { 1: "A, a new space: one New chat row, Add project its quiet folder-plus at the end", 2: "A, loose chats only: the folder-plus stays while there's no project", 3: hover ? "A, with projects, pointed at: the folder-plus shows with its tooltip" : "A, with projects: the folder-plus waits for the pointer" },
  },
  b: {
    name: "B · Ghost slot",
    empty: (
      <div className="flex flex-col gap-2">
        <NewChatRow />
        <GhostGroup />
      </div>
    ),
    start: <NewChatRow />,
    after: s === 2 && <GhostGroup />,
    says: { 1: "B, a new space: New chat, then a dashed slot where the first project's group will be", 2: "B, loose chats only: the slot under the Chats group", 3: "B, with projects: the slot is gone; adding is in the foot's + and the space's menu" },
  },
  c: {
    name: "C · Welcome in the list",
    empty: <Welcome look={here} />,
    start: <NewChatRow />,
    says: { 1: "C, a new space: the space's badge, one line, New chat and Add project", 2: "C, loose chats only: a normal list, only New chat", 3: "C, with projects: only New chat" },
  },
  d: {
    name: "D · Home leads",
    empty: <NewChatRow current />,
    start: <NewChatRow current />,
    home: s < 3 ? <HomeCards /> : <OpenWhere />,
    says: { 1: "D, a new space: New chat lit as Home is open; Home offers the project step", 2: "D, loose chats only: the cards stay while there's no project", 3: "D, with projects: the cards are gone; Choose project lists this space's, Add at the end" },
  },
  e: {
    name: "E · Welcome, then one row",
    empty: <Welcome look={here} />,
    start: <OneRow shown={s < 3} hover={hover} />,
    says: { 1: "E, a new space: C's welcome, the one moment that needs it", 2: "E, loose chats only: then A's one row, its folder-plus showing", 3: hover ? "E, with projects, pointed at: A's folder-plus on hover" : "E, with projects: A's one row, the folder-plus on hover" },
  },
};
const way = WAYS[d] ?? WAYS.a!;

const row = (each: SessionRow, badged: boolean, indent?: number) => (
  <SessionRowItem key={each.id} row={each} project={each.project ? project(each.project) : undefined} active={false} badged={badged} indent={indent} onOpen={noop} onRename={noop} />
);

/** The space's list as Slide lays it: the start, the pinned over the Clear line, Chats while it has any, each project a group. */
function List() {
  const { look, rows: all } = state;
  if (all.length === 0) return way.empty;
  const rows = all.filter((each) => !each.pinned).toSorted(byLastSend);
  const nested = (id: string | null) => nest(rows.filter((each) => each.project === id), FOLDERS, within, look.id, id);
  const loose = nested(null);
  const groups = [
    ...(loose.length > 0 ? [layGroup(`chats:${look.id}`, null, rows.filter((each) => !each.project), loose, true, null, [])] : []),
    ...state.projects.map((id) => layGroup(id, project(id), rows.filter((each) => each.project === id), nested(id), true, null, [])),
  ];
  return (
    <>
      {way.start}
      <ul className="sidebar-drop flex min-h-2 shrink-0 flex-col gap-px" />
      <ClearLine rows={all} />
      <Groups groups={groups} add={Boolean(way.today) && state.projects.length === 0} space={look.id} active={null} row={row} drop={() => ({})} under={() => null} />
      {way.after}
      <div aria-hidden className="min-h-8 flex-1" />
    </>
  );
}

const SPACES: Look[] = [DEFAULT, WORK, PERSONAL, RESEARCH];
const foot: FootIcon[] = [
  { count: ALL_ROWS.filter((each) => attentionOf([each], null)).length },
  ...SPACES.map((look) => ({ look, pressed: look.id === here.id, dot: look.id !== here.id && attentionOf(rowsInSpace(look.id), null) })),
];

function Page() {
  // A step taken once the fake daemon is up, so the composer's first asks aren't refused as disconnected.
  const [ready, setReady] = useState(false);
  useEffect(() => {
    setHomeDraft({ project: null });
    setTimeout(() => setReady(true), 150);
  }, []);
  return (
    <div className="fixed inset-0">
      <SidebarProvider open onOpenChange={() => {}} className="frame-ground" data-tint={here.colour} data-library="projects">
        <Column
          top={<TopPill active={null} onRename={noop} />}
          pins={<Pins active={null} rows={ALL_ROWS} />}
          header={<Header look={here} />}
          foot={<Foot icons={foot} plus={plus ? <PlusItems /> : undefined} />}
        >
          <List />
        </Column>
        <div className="content-card flex min-w-0 flex-1 flex-col overflow-x-clip">
          <TabbedMain owner={HOME} archived={false}>
            {ready && <HomeDraft />}
          </TabbedMain>
        </div>
        <TabBar owner={HOME} offline={false} />
        <TitlebarNav hash="" rows={ALL_ROWS} />
      </SidebarProvider>
      {ready && way.home}
      <Lights className="fixed top-4 left-4" />
      <Caption>{plus ? "Where Add project lives once the list drops it: the foot's + menu" : way.says[s]}</Caption>
    </div>
  );
}

/** The view in a 1440x900 frame, the app's window. */
function Shot() {
  const inner = new URLSearchParams(params);
  inner.delete("shot");
  return (
    <div className="fixed inset-0 bg-ground">
      <iframe title={way.name} src={`real.html?${inner}`} className="shot-frame" />
    </div>
  );
}

if (params.has("shot")) createRoot(document.getElementById("root")!).render(<Shot />);
else {
  // Home's picker lists the space's projects: the daemon knows only this space's two (the drawing has no spaces' data).
  if (s === 3) PROJECTS.splice(0, PROJECTS.length, ...PROJECTS.filter((each) => state.projects.includes(each.id)));
  fakeDaemon();
  createRoot(document.getElementById("root")!).render(<Page />);
}
