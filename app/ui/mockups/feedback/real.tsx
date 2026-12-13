// Send feedback remade, drawn on the real shell (scheduled/real.tsx's, on its fake daemon) over a running chat, before
// any of it is built. Not the app. `?v=` picks the view; `&theme=light` the shortcut light theme (theme.css).
// Option A, a glass bar in ⌘K's place:
//   palette    ⌘K with "bug" typed: Send feedback found by its other words
//   empty      the bar as it opens: focus in the field, the screenshot and diagnostics already attached
//   typed      words typed, both chips (default)
//   list       the diagnostics chip open: everything that leaves the Mac, each to leave out
//   markup     the screenshot opened from its chip: the bar grows, the tools on top, the note kept
//   signin     first send, not signed in to GitHub: the code in the bar, the words kept
//   no-gh      no GitHub CLI on this Mac: the note opens filled in on GitHub instead
//   duplicate  a likely duplicate under the field, Add yours there chosen
//   sending, sent, error, offline
// Option B: `v=b`, a sheet with the screenshot large beside the field.
import "../scheduled/shim";
// First, as main.tsx starts with Git's panel: it sets the daemon's Git handler once the daemon has loaded.
import "../../src/panel/git";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";

import "./mockup.css";
import { SidebarProvider } from "../../src/components/sidebar";
import { TabBar } from "../../src/shell/tab-bar";
import { TabbedMain } from "../../src/shell/tab-views";
import { TitlebarNav } from "../../src/shell/titlebar";
import { AppSidebar } from "../../src/sidebar/sidebar";
import { tintOf } from "../../src/sidebar/row";
import { Lights } from "../pages/project";
import { ThreadBody } from "../pages/thread";
import { fakeDaemon, PROJECTS, ROWS } from "../scheduled/fake";
import { FeedbackBar, FeedbackSheet, PaletteRow, type View } from "./bar";

const query = new URLSearchParams(location.search);
const view = query.get("v") ?? "typed";
const here = PROJECTS[0]!;
if (query.get("theme") === "light") document.documentElement.classList.add("theme-light");
window.location.hash = "#thread/s1";

function Page() {
  // A step taken once the fake daemon is up, so the composer's first asks aren't refused as disconnected.
  const [ready, setReady] = useState(false);
  useEffect(() => void setTimeout(() => setReady(true), 150), []);
  return (
    <>
      <div data-shell className="fixed inset-0">
        <SidebarProvider open onOpenChange={() => {}} className="frame-ground" data-tint={tintOf(here)} data-library="projects">
          <AppSidebar rows={ROWS} projects={PROJECTS} active="s1" space={here.id} onSpace={() => {}} offline={false} onOpen={() => {}} onNewSession={() => {}} page={null} />
          <div className="content-card flex min-w-0 flex-1 flex-col overflow-x-clip">
            <TabbedMain owner="s1" archived={false}>
              {ready && <ThreadBody row={ROWS[0]!} />}
            </TabbedMain>
          </div>
          <TabBar owner="s1" offline={false} />
          <TitlebarNav hash="#thread/s1" rows={ROWS} />
        </SidebarProvider>
        <Lights className="fixed top-4 left-4" />
      </div>
      {ready && (view === "palette" ? <PaletteRow /> : view === "b" ? <FeedbackSheet /> : <FeedbackBar view={view as View} />)}
    </>
  );
}

fakeDaemon();
createRoot(document.getElementById("root")!).render(<Page />);
