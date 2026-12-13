// Mockup only: making a space, its look, its settings and the foot's +, drawn on the real redesign sidebar and window
// (the space-shape drawings' list and chats). One view per `v=`:
//   Create: pull, create, create-filled, create-projects.
//   Theme and icon: theme, theme-soft, theme-light, icon, icon-icons, icon-image, look, look-in-place.
//   Managing: manage-rest, manage-hover, manage-page, manage-panel, menu-today.
//   The +: plus, plus-live, plus-tight.
// Any view: `theme=light`, the mockups' light theme (theme.css's theme-light), which has no thread yet, so the window
// shows Home's composer.
import "../spaces/shim";
import "../../src/panel/git";

import { type ReactNode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";

import "./mockup.css";
import { cx } from "../../src/components/cx";
import { SidebarProvider } from "../../src/components/sidebar";
import { HomeDraft } from "../../src/home/home";
import { setHomeDraft } from "../../src/home/start";
import { TabBar } from "../../src/shell/tab-bar";
import { HOME } from "../../src/shell/tab-store";
import { TabbedMain } from "../../src/shell/tab-views";
import { TitlebarNav } from "../../src/shell/titlebar";
import { Pins } from "../../src/sidebar/pins";
import { TopPill } from "../../src/sidebar/space";
import { attentionOf } from "../../../shared/rows";
import { Lights } from "../pages/project";
import { ThreadBody } from "../pages/thread";
import { ALL_ROWS, fakeDaemon, project, row, rowsInSpace } from "../space-shape/data";
import { SpaceList } from "../space-shape/parts";
import { type Appearance, DEFAULT, FRESH, type Look, PERSONAL, PICKED, PROJECTS_IN, RESEARCH, WORK, WORK_IMAGE } from "./data";
import { IconBody, type IconTab, LookBody, ThemeBody } from "./look";
import { CreatePage, ManagePage, ManagePanel, type Open } from "./page";
import { Caption, Column, Foot, type FootIcon, Header, type HeaderState, Switcher } from "./parts";
import { PlusItems, TightItems, TodayItems } from "./plus";

const v = new URLSearchParams(location.search).get("v") ?? "create";
const light = new URLSearchParams(location.search).get("theme") === "light" || v === "theme-light";
if (light) document.documentElement.classList.add("theme-light");
const mode: Appearance = light ? "light" : "auto";

const EMOJI_RESEARCH: Look = { ...RESEARCH, icon: "emoji:🧪" };

/** What each view draws: the column's page (or the list, with its header's control), the window's tint, its parts. */
type View = { caption: string; page?: ReactNode; look?: Look; header?: { state: HeaderState; control?: "dots"; surface?: ReactNode; menu?: ReactNode }; fresh?: Look; plus?: ReactNode; pull?: boolean; switcher?: boolean; soft?: boolean; home?: boolean };

const open = (at: Open["at"], body: ReactNode): Open => ({ at, body });
const icon = (look: Look, tab: IconTab) => open("icon", <IconBody look={look} tab={tab} />);

const VIEWS: Record<string, () => View> = {
  pull: () => ({ pull: true, caption: "1a: pulled past the last space, the list holds back and the + fills at the edge; let go and Create opens in the column" }),
  create: () => ({ page: <CreatePage look={FRESH} />, look: FRESH, fresh: FRESH, home: true, caption: "1b: Create in the sidebar's own column, the name ready to type; the window already wears the next free tint, its icon lit in the foot" }),
  "create-filled": () => ({ page: <CreatePage look={RESEARCH} picked={PICKED} />, look: RESEARCH, fresh: RESEARCH, home: true, caption: "1c: named, one of our icons, Sky: Create space is live; two projects will move in" }),
  "create-projects": () => ({ page: <CreatePage look={RESEARCH} picked={PICKED} projects />, look: RESEARCH, fresh: RESEARCH, home: true, caption: "1c: Projects opened in place: pick what starts here, each saying where it is now" }),
  theme: () => ({ page: <CreatePage look={RESEARCH} mode={mode} open={open("theme", <ThemeBody look={RESEARCH} mode={mode} />)} />, look: RESEARCH, fresh: RESEARCH, home: true, caption: "2a: Theme beside the sidebar: light, dark or the Mac's, the ten tints, how strong; the window follows as you pick" }),
  "theme-soft": () => ({ page: <CreatePage look={RESEARCH} mode={mode} open={open("theme", <ThemeBody look={RESEARCH} mode={mode} intensity={40} />)} />, look: RESEARCH, fresh: RESEARCH, soft: true, home: true, caption: "2a: Intensity down to 40 %: the window's wash fades toward the plain ground" }),
  "theme-light": () => ({ page: <CreatePage look={RESEARCH} mode="light" open={open("theme", <ThemeBody look={RESEARCH} mode="light" />)} />, look: RESEARCH, fresh: RESEARCH, home: true, caption: "2a: Light picked for this space alone: it draws light whatever the Mac is" }),
  icon: () => ({ page: <CreatePage look={EMOJI_RESEARCH} open={icon(EMOJI_RESEARCH, "emoji")} />, look: EMOJI_RESEARCH, fresh: EMOJI_RESEARCH, home: true, caption: "2b: the icon well opens icon and colour together: Emoji, as today" }),
  "icon-icons": () => ({ page: <CreatePage look={RESEARCH} open={icon(RESEARCH, "icons")} />, look: RESEARCH, fresh: RESEARCH, home: true, caption: "2b: Icons: our own set, drawn on the space's tint" }),
  "icon-image": () => ({ page: <ManagePage look={WORK_IMAGE} open={icon(WORK_IMAGE, "image")} />, look: WORK_IMAGE, caption: "2b: Image: your own, kept square and rounded to the badge; seen at the sizes it shows" }),
  look: () => ({ page: <CreatePage look={RESEARCH} mode={mode} open={open("icon", <LookBody look={RESEARCH} tab="icons" mode={mode} />)} />, look: RESEARCH, fresh: RESEARCH, home: true, caption: "2c (recommended): one surface for the whole look, the badge on top, then its icon, then its theme" }),
  "look-in-place": () => ({ look: WORK_IMAGE, switcher: true, caption: "After: Work's own image in its header, the switcher and the foot; Research wears one of our icons" }),
  "manage-rest": () => ({ header: { state: "rest" }, caption: "3a, 3b at rest: the settings slider sits faint at the header's end, so it's found without hunting" }),
  "manage-hover": () => ({ header: { state: "hover" }, caption: "3a, 3b pointed at: the row lights and the slider names itself" }),
  "manage-page": () => ({ page: <ManagePage look={WORK} hovered="website" />, caption: "3a (recommended), open: Create's page, for this space: its look, View, finished chats, its projects; Done goes back" }),
  "manage-panel": () => ({ header: { state: "open", surface: <ManagePanel look={WORK} /> }, caption: "3b, open: the same rows in a panel from the header, the list still behind it" }),
  "menu-today": () => ({ header: { state: "open", control: "dots", menu: <TodayItems /> }, caption: "3c: today's \"…\" menu, to compare: the name, icon and colour each a step away, no settings at all" }),
  plus: () => ({ plus: <PlusItems />, caption: "4a (recommended): the + as our menu: what you write first, then what makes the sidebar; shortcuts where they exist" }),
  "plus-live": () => ({ plus: <PlusItems live />, caption: "4a: Live folder opened: pull requests, or a schedule's runs" }),
  "plus-tight": () => ({ plus: <TightItems />, caption: "4b: only what makes something in the sidebar" }),
};

const view: View = (VIEWS[v] ?? (() => ({ caption: `No view ${v}` })))();
const here = view.look ?? WORK;
// The pull starts from the last space, so Work sits last there.
const SPACES: Look[] = view.pull ? [DEFAULT, PERSONAL, WORK] : [DEFAULT, here.id === "work" ? here : WORK, PERSONAL, ...(v === "look-in-place" ? [RESEARCH] : [])];
const active = "s1";
const projects = [
  { id: "brigadier", open: true },
  { id: "website", open: true },
  { id: "relay", open: false },
];
const foot: FootIcon[] = [
  { count: ALL_ROWS.filter((each) => each.id !== active && attentionOf([each], active)).length },
  ...SPACES.map((look) => ({ look, pressed: look.id === here.id, dot: look.id !== here.id && attentionOf(rowsInSpace(look.id), active) })),
];

function Sidebar() {
  const head = view.header;
  const top = <TopPill active={active} row={row(active)} project={project(row(active).project!)} onRename={() => {}} />;
  const holds = (look: Look) => `${(PROJECTS_IN[look.id] ?? []).length || ""}`;
  return (
    <Column
      page={view.page}
      pull={view.pull}
      top={top}
      pins={<Pins active={active} rows={ALL_ROWS} />}
      header={<Header look={here} state={head?.state} control={head?.control} surface={head?.surface} menu={head?.menu} switcher={view.switcher ? <Switcher spaces={SPACES} here={here.id} holds={holds} /> : undefined} />}
      foot={<Foot icons={foot} fresh={view.fresh} plus={view.plus} />}
    >
      <SpaceList space="work" projects={projects} active={active} layout="today" />
    </Column>
  );
}

function Page() {
  // A step taken once the fake daemon is up, so the composer's first asks aren't refused as disconnected.
  const [ready, setReady] = useState(false);
  const home = light || view.home;
  useEffect(() => {
    if (home) setHomeDraft({ project: null });
    setTimeout(() => setReady(true), 150);
  }, [home]);
  const owner = home ? HOME : active;
  return (
    <div className="fixed inset-0">
      <SidebarProvider open onOpenChange={() => {}} className={cx("frame-ground", view.soft && "tint-soft")} data-tint={here.colour} data-library="projects">
        <Sidebar />
        <div className="content-card flex min-w-0 flex-1 flex-col overflow-x-clip">
          <TabbedMain owner={owner} archived={false}>
            {ready && (home ? <HomeDraft /> : <ThreadBody row={row(active)} />)}
          </TabbedMain>
        </div>
        <TabBar owner={owner} row={home ? undefined : row(active)} offline={false} />
        <TitlebarNav hash={home ? "" : `#thread/${active}`} rows={ALL_ROWS} />
      </SidebarProvider>
      <Lights className="fixed top-4 left-4" />
      <Caption>{view.caption}</Caption>
    </div>
  );
}

fakeDaemon();
createRoot(document.getElementById("root")!).render(<Page />);
