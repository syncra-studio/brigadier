// The Extensions page and project settings regrouped, drawn on the real shell (main.tsx's Shell, copied) on a fake
// daemon: `?v=` picks the drawing. Not the app.
import "./shim";
// First, as main.tsx starts with Git's panel: it sets the daemon's Git handler once the daemon has loaded.
import "../../src/panel/git";
import "../../src/settings/pages";
import { type ReactNode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";

import "./mockup.css";
import { loadProfiles } from "../../src/browser/profiles";
import { SidebarProvider } from "../../src/components/sidebar";
import { HomeDraft } from "../../src/home/home";
import { setHomeDraft } from "../../src/home/start";
import { ProjectSettingsHost } from "../../src/projects/settings";
import { openProject } from "../../src/projects/store";
import { HOME } from "../../src/shell/tab-store";
import { TabBar } from "../../src/shell/tab-bar";
import { TabbedMain } from "../../src/shell/tab-views";
import { TitlebarNav } from "../../src/shell/titlebar";
import { AppSidebar } from "../../src/sidebar/sidebar";
import { tintOf } from "../../src/sidebar/row";
import { type ExtView, ExtensionsCards } from "./ext";
import { ExtCard, ExtFront, ExtNav, ExtSheet } from "./ext2";
import { ThreadBody } from "./thread";
import { fakeDaemon, PROJECTS, ROWS } from "./fake";
import { Lights, ProjectDialog, ProjectPage, SettingsWindowDrawing } from "./project";
import { LiveDialog, ProjectCard, ProjectNav, ProjectSide } from "./project2";

const view = new URLSearchParams(location.search).get("v") ?? "ext-1-mcp";
const EXT: Record<string, ExtView> = { "ext-1-mcp": "mcp", "ext-2-browse": "browse", "ext-3-builtin": "voice", "ext-4-service": "linear", "ext-5-skills": "skills" };
const [ledger, shop] = PROJECTS as [(typeof PROJECTS)[0], (typeof PROJECTS)[0]];
const here = view === "ps-A-page-folder" ? shop : ledger;
// The second round: content on the space's tint. Each: what the sidebar shows, what the one main card shows (or a
// running session, with what stands beside or over it), the project's colour if another, and its way in lit.
type Drawing = { nav?: ReactNode; page?: "extensions"; thread?: boolean; card?: ReactNode; side?: ReactNode; over?: ReactNode; tint?: number; wayIn?: boolean };
const ROUND2: Record<string, Drawing> = {
  "ext2-X1a-mcp": { nav: <ExtNav picked="mcp" />, card: <ExtCard view="mcp" /> },
  "ext2-X1b-linear": { nav: <ExtNav picked="mcp" />, card: <ExtCard view="linear" crumb={["MCP servers", "Linear"]} /> },
  "ext2-X1c-browse": { nav: <ExtNav picked="browse" />, card: <ExtCard view="browse" /> },
  "ext2-X2a-front": { page: "extensions", card: <div className="@container flex min-h-0 flex-1 flex-col"><ExtFront /></div> },
  "ext2-X2b-mcp": { page: "extensions", card: <ExtCard view="mcp" crumb={["Extensions", "MCP servers"]} /> },
  "ext2-X3-sheet": { thread: true, over: <ExtSheet view="mcp" /> },
  "ps2-P1a-dialog": { thread: true, wayIn: true, over: <LiveDialog project={ledger} group="project" /> },
  "ps2-P1b-recoloured": { thread: true, tint: 4, over: <LiveDialog project={{ ...ledger, icon: "tag:4" }} group="project" /> },
  "ps2-P2a-project": { nav: <ProjectNav project={ledger} group="project" />, card: <ProjectCard project={ledger} group="project" /> },
  "ps2-P2b-setup": { nav: <ProjectNav project={ledger} group="setup" />, card: <ProjectCard project={ledger} group="setup" /> },
  "ps2-P3-side": { thread: true, wayIn: true, side: <ProjectSide project={ledger} /> },
};

/** Round two: the sidebar (its sessions, or a drilled-in nav), then the one main card on the tint or a running session. */
function Round2({ at }: { at: Drawing }) {
  // A step taken, so the titlebar's Back is lit: Home first, then here.
  const [hash, setHash] = useState("");
  useEffect(() => {
    setTimeout(() => setHash(at.thread ? "#thread/s1" : "#extensions"), 100);
  }, []);
  return (
    <div className="fixed inset-0">
      <SidebarProvider open onOpenChange={() => {}} className="frame-ground" data-tint={tintOf(here)} data-way-in={at.wayIn || undefined}>
        <AppSidebar rows={ROWS} projects={at.tint === undefined ? PROJECTS : PROJECTS.map((each) => (each.id === here.id ? { ...each, icon: `tag:${at.tint}` } : each))} active={at.thread ? "s1" : null} space={here.id} onSpace={() => {}} offline={false} onOpen={() => {}} onNewSession={() => {}} page={at.page ?? null} nav={at.nav} />
        <div data-ground className={at.thread ? "content-card flex min-w-0 flex-1 flex-col overflow-x-clip" : "content-card space-tint flex min-w-0 flex-1 flex-col overflow-x-clip"}>
          {at.thread ? (
            <div className="flex min-h-0 flex-1">
              <TabbedMain owner="s1" archived={false}>
                {/* Once the fake daemon is up, so the composer's first asks aren't refused as disconnected. */}
                {hash && <ThreadBody row={ROWS[0]!} />}
              </TabbedMain>
              {at.side}
            </div>
          ) : (
            <>
              <div className="app-drag -mt-tab-bar h-tab-bar shrink-0" />
              {at.card}
            </>
          )}
        </div>
        {at.thread && <TabBar owner="s1" offline={false} />}
        <TitlebarNav hash={hash} rows={ROWS} />
        {at.over}
      </SidebarProvider>
      <Lights className="fixed top-4 left-4" />
    </div>
  );
}

function Page() {
  if (ROUND2[view]) return <Round2 at={ROUND2[view]} />;
  // What stands over the app comes once it has drawn, as the user would open it.
  const [over, setOver] = useState(false);
  useEffect(() => {
    setHomeDraft({ project: here.id });
    setTimeout(() => (view === "ps-today" ? openProject(here.id) : setOver(true)), 300);
  }, []);
  const ext = EXT[view];
  const split = ext !== undefined || view.startsWith("ps-A");
  let cards: ReactNode = null;
  if (ext) cards = <ExtensionsCards view={ext} />;
  if (split && !ext) cards = <ProjectPage project={here} group={view === "ps-A-page-setup" ? "setup" : "project"} />;
  return (
    <div className="fixed inset-0">
      <SidebarProvider open onOpenChange={() => {}} className="frame-ground" data-tint={tintOf(here)} data-library="pane">
        <AppSidebar rows={ROWS} projects={PROJECTS} active={null} space={here.id} onSpace={() => {}} offline={false} onOpen={() => {}} onNewSession={() => {}} page={ext ? "extensions" : split ? null : "home"} />
        <div className={split ? "content-card flex min-w-0 flex-1 flex-col overflow-x-clip bg-transparent!" : "content-card flex min-w-0 flex-1 flex-col overflow-x-clip"}>
          {split ? (
            <>
              <div className="app-drag -mt-tab-bar h-tab-bar shrink-0" />
              <div className="@container flex min-h-0 flex-1 gap-2.5">{cards}</div>
            </>
          ) : (
            <TabbedMain owner={HOME} archived={false}>
              <HomeDraft />
            </TabbedMain>
          )}
        </div>
        {!split && <TabBar owner={HOME} offline={false} />}
        <TitlebarNav hash="" rows={ROWS} />
      </SidebarProvider>
      <Lights className="fixed top-4 left-4" />
      {over && view === "ps-B-settings" && (
        <div className="fixed inset-0 z-50">
          <SettingsWindowDrawing project={here} />
        </div>
      )}
      {over && view === "ps-C-dialog" && <ProjectDialog project={here} group="sessions" />}
      <ProjectSettingsHost />
    </div>
  );
}

fakeDaemon();
// Once the fake daemon has said it runs, as main.tsx loads them on connecting.
setTimeout(() => void loadProfiles(), 200);
createRoot(document.getElementById("root")!).render(<Page />);
