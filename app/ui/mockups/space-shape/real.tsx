// The inside of a space and the sidebar's top, rethought, drawn on the real shell and the real sidebar's parts on a
// fake daemon (../spaces/real.tsx's way), at 1440x900. Not the app.
// The list, under the pill as it is today:
//   v=today         the layout today: loose chats and folders unheaded, then each project, rows at the badge's x
//   v=chats-first   (default) Chats a group like a project's, above the projects; every group's rows a step in
//   v=chats-last    the same, Chats after the projects, before Add project
//   v=chats-folded  Chats closed: only the open chat, and what's hidden rolled into one mark
//   v=no-loose      Main with projects and no loose chat: no Chats header
//   v=only-loose    Personal, loose chats and no project
//   v=drag          a loose chat held over brigadier's chats: refused, as drop.ts does today
// The top, over chats-first, each with no chat open and (`-chat`) a chat open on a branch:
//   v=pill-gone, pill-gone-chat   no pill: Search in the strip after Back and Forward, the branch in the title bar
//   v=pill-new, pill-new-chat     the pill is New chat ⌘N with Search at its end; no New chat row
//   v=pill-kept, pill-kept-chat   the pill as today
// The second round, the top as the space's own control: top.tsx's views.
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
import { Pins } from "../../src/sidebar/pins";
import { tintOf } from "../../src/sidebar/row";
import { ALL, type Space, TopPill } from "../../src/sidebar/space";
import { attentionOf, type Project } from "../../../shared/rows";
import { Lights } from "../pages/project";
import { ThreadBody } from "../pages/thread";
import { Held } from "../spaces/folders";
import { Caption, type FootIcon, Foot, Header, HeldChat } from "../spaces/parts";
import { ALL_ROWS, fakeDaemon, MAIN, PERSONAL, row, rowsInSpace, WORK } from "./data";
import { BranchPill, Column, type Layout, NewChatPill, SpaceList, StripSearch, TitleBranch } from "./parts";
import { isTop, TOP_CAPTIONS, topActive, topHere, TopSidebar, topStripSearch } from "./top";

const v = new URLSearchParams(location.search).get("v") ?? "chats-first";
const second = isTop(v);
const pill = v.startsWith("pill-") ? v.split("-")[1]! : "kept";
const open = !v.startsWith("pill-") || v.endsWith("-chat");
const folded = v === "chats-folded";
/** The chat showing: none on Home; in Chats while it's folded, so it peeks out; else brigadier's running one. */
const active = second ? topActive : !open ? null : folded ? "c1" : v === "only-loose" ? "p1" : v === "no-loose" ? "m2" : "s1";
const BRANCH = "sam/split-invoice-export-by-month";
const layout: Layout = v === "today" ? "today" : v === "chats-last" ? "last" : "first";

const here: Project = second ? topHere() : v === "no-loose" ? MAIN : v === "only-loose" ? PERSONAL : WORK;
const spaceOf = (project: Project): Space => ({ id: project.id, project, rows: rowsInSpace(project.id) });
const SPACES: Space[] = [{ id: ALL, rows: ALL_ROWS }, spaceOf(MAIN), spaceOf(WORK), spaceOf(PERSONAL)];
const foot: FootIcon[] = SPACES.map((space) => {
  const pressed = space.id === here.id;
  const count = ALL_ROWS.filter((each) => each.id !== active && attentionOf([each], active ?? "")).length;
  return space.project ? { space, pressed, dot: !pressed && attentionOf(space.rows, active ?? "") } : { space, count };
});
const PROJECTS_IN: Record<string, { id: string; open: boolean }[]> = {
  work: [
    { id: "brigadier", open: true },
    { id: "website", open: true },
    { id: "relay", open: false },
  ],
  main: [
    { id: "mobile", open: true },
    { id: "docs", open: true },
    { id: "dotfiles", open: false },
  ],
  personal: [],
};

const held = (
  <Held>
    <HeldChat title={row("c1").title} />
  </Held>
);

const CAPTIONS: Record<string, string> = {
  today: "Today: the loose chats and Launch week sit under New chat with no heading, and a project's chats start at its badge's x",
  "chats-first": "Every chat under a named group: Chats first, built as a project's group, then the projects; each group's rows step in to its name",
  "chats-last": "Chats after the projects, before Add project: the newest loose chat is no longer under New chat",
  "chats-folded": "Chats folded: only the open chat shows, and what's hidden rolls into one mark, as a project's does",
  "no-loose": "No loose chats and no loose folders: no Chats header at all",
  "only-loose": "Loose chats and no project yet: Chats alone, then Add project",
  drag: "A loose chat held over brigadier's chats: refused today (drop.ts: a group's list takes only its project's chats). No line, nothing lit; letting go leaves it in Chats",
  "pill-gone": "No pill, no chat open: Search is the strip's icon after Back and Forward (⌘K), the pins move up",
  "pill-gone-chat": "No pill, a chat open on a branch: the branch sits quiet after the chat's title; its menu and the chat's are in the title bar",
  "pill-new": "The pill starts a chat: New chat ⌘N in the space showing, Search a small icon at its end; the New chat row is gone",
  "pill-new-chat": "The pill starts a chat, a chat open on a branch: the branch moves to the title bar",
  "pill-kept": "The pill as today, no chat open: Search or start a session ⌘K",
  "pill-kept-chat": "The pill as today, a chat open on a branch: its branch, Search, the chat's menu",
};

function Top() {
  if (pill === "gone") return null;
  if (pill === "new") return <NewChatPill />;
  // A loose chat has no branch: the pill stays Search, as TopPill does today.
  return active && row(active).project ? <BranchPill branch={BRANCH} /> : <TopPill active={null} onRename={() => {}} />;
}

function Sidebar() {
  return (
    <Column top={<Top />} pins={<Pins active={active} rows={ALL_ROWS} />} header={<Header space={spaceOf(here)} />} foot={<Foot icons={foot} />}>
      <SpaceList
        space={here.id}
        projects={PROJECTS_IN[here.id]!}
        active={active}
        layout={layout}
        chatsOpen={!folded}
        newRow={pill !== "new"}
        skip={v === "no-loose" ? "c4" : undefined}
        drag={v === "drag" ? { chat: "c1", over: "brigadier", held } : undefined}
      />
    </Column>
  );
}

function Page() {
  // A step taken once the fake daemon is up, so the composer's first asks aren't refused as disconnected.
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (!active) setHomeDraft({ project: null });
    setTimeout(() => setReady(true), 150);
  }, []);
  const owner = active ?? HOME;
  const body: ReactNode = active ? <ThreadBody row={row(active)} /> : <HomeDraft />;
  return (
    <div className="fixed inset-0">
      <SidebarProvider open onOpenChange={() => {}} className="frame-ground" data-tint={tintOf(here)} data-library="projects">
        {second ? <TopSidebar /> : <Sidebar />}
        <div className="content-card flex min-w-0 flex-1 flex-col overflow-x-clip">
          <TabbedMain owner={owner} archived={false}>
            {ready && body}
          </TabbedMain>
        </div>
        <TabBar owner={owner} row={active ? row(active) : undefined} offline={false} />
        <TitlebarNav hash={active ? `#thread/${active}` : ""} rows={ALL_ROWS} />
      </SidebarProvider>
      <Lights className="fixed top-4 left-4" />
      {(second ? topStripSearch : pill === "gone") && <StripSearch />}
      {(second ? active : pill !== "kept" && open) && ready && <TitleBranch branch={BRANCH} />}
      <Caption>{TOP_CAPTIONS[v] ?? CAPTIONS[v] ?? `No view ${v}`}</Caption>
    </div>
  );
}

fakeDaemon();
createRoot(document.getElementById("root")!).render(<Page />);
