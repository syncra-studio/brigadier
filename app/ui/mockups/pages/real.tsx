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
import { fakeDaemon, PROJECTS, ROWS } from "./fake";
import { Lights, ProjectDialog, ProjectPage, SettingsWindowDrawing } from "./project";

const view = new URLSearchParams(location.search).get("v") ?? "ext-1-mcp";
const EXT: Record<string, ExtView> = { "ext-1-mcp": "mcp", "ext-2-browse": "browse", "ext-3-builtin": "voice", "ext-4-service": "linear", "ext-5-skills": "skills" };
const [ledger, shop] = PROJECTS as [(typeof PROJECTS)[0], (typeof PROJECTS)[0]];
const here = view === "ps-A-page-folder" ? shop : ledger;

function Page() {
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
