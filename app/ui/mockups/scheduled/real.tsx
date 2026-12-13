// Scheduled's real screens on the real shell (main.tsx's Shell, copied, as pages/real.tsx does) on a fake daemon that
// answers the contract: `?v=` picks where it opens, and everything in it works from there. Not the app.
//   page       the Scheduled sheet over a running chat, Morning triage picked
//   empty      the same sheet with nothing scheduled
//   library    the Library with Scheduled in its rail; `&pinned=1` the sidebar with Scheduled pinned and the runs' rows
//   create-a   Home's composer with a prompt typed: its Schedule beside the moon
//   create-b   New schedule over the sheet; `&edit=1` Edit on Morning triage
// `&state=` loading, error (the list can't be read), refuse (each change is refused) or offline (no daemon).
import "./shim";
// First, as main.tsx starts with Git's panel: it sets the daemon's Git handler once the daemon has loaded.
import "../../src/panel/git";
import { useEffect, useState, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";

import "./mockup.css";
import { Sheet } from "../../src/components/dialog";
import { SidebarProvider, useSidebar } from "../../src/components/sidebar";
import { Toaster } from "../../src/components/toast";
import { HomeDraft } from "../../src/home/home";
import { setHomeDraft } from "../../src/home/start";
import { ScheduleForm } from "../../src/scheduled/form";
import { ScheduledPage } from "../../src/scheduled/page";
import { scheduledPageOf } from "../../src/scheduled/route";
import { useScheduled, useScheduledFromRust } from "../../src/scheduled/store";
import { HOME } from "../../src/shell/tab-store";
import { TabBar } from "../../src/shell/tab-bar";
import { TabbedMain } from "../../src/shell/tab-views";
import { TitlebarNav } from "../../src/shell/titlebar";
import { Library } from "../../src/sidebar/library";
import { AppSidebar } from "../../src/sidebar/sidebar";
import { tintOf } from "../../src/sidebar/row";
import { Lights } from "../pages/project";
import { ThreadBody } from "../pages/thread";
import { fakeDaemon, type Mode, PROJECTS, ROWS } from "./fake";

const query = new URLSearchParams(location.search);
const view = query.get("v") ?? "page";
const pinned = query.get("pinned") === "1";
const state = query.get("state");
const here = PROJECTS[0]!;
const home = view === "create-a";
window.location.hash = view === "page" ? "#scheduled/sch-triage" : view === "empty" || view === "create-b" ? "#scheduled" : "";

const onHash = (listener: () => void) => (addEventListener("hashchange", listener), () => removeEventListener("hashchange", listener));
const useHash = () => useSyncExternalStore(onHash, () => window.location.hash);

/** The Library shown, as its icon opens it. */
function OpenLibrary() {
  const { setLibrary } = useSidebar();
  useEffect(() => setLibrary(true), []);
  return null;
}

/** New schedule, or Edit on Morning triage once the list is in. */
function Form() {
  const [open, setOpen] = useState(true);
  const triage = useScheduled().schedules?.find((each) => each.id === "sch-triage");
  if (!open || (query.get("edit") === "1" && !triage)) return null;
  return <ScheduleForm seed={query.get("edit") === "1" ? { schedule: triage } : {}} onClose={() => setOpen(false)} />;
}

function Page() {
  useScheduledFromRust();
  const hash = useHash();
  const picked = scheduledPageOf(hash);
  // A step taken once the fake daemon is up, so the composer's first asks aren't refused as disconnected.
  const [ready, setReady] = useState(false);
  useEffect(() => {
    setHomeDraft({ project: here.id });
    setTimeout(() => setReady(true), 150);
  }, []);
  const onHome = hash === "" || !hash.startsWith("#thread/") && home;
  return (
    <div className="fixed inset-0">
      <SidebarProvider open onOpenChange={() => {}} className="frame-ground" data-tint={tintOf(here)} data-library="projects">
        <AppSidebar
          rows={ROWS}
          projects={PROJECTS}
          active={onHome ? null : "s1"}
          space={here.id}
          onSpace={() => {}}
          offline={state === "offline"}
          onOpen={(id) => void (window.location.hash = `#thread/${id}`)}
          onNewSession={() => {}}
          page={onHome ? "home" : null}
          rail={({ spaces, onRename }) => <Library spaces={spaces} space={here.id} active="s1" offline={false} onOpen={() => {}} onRename={onRename} onSpace={() => {}} />}
        />
        {view === "library" && !pinned && <OpenLibrary />}
        <div className="content-card flex min-w-0 flex-1 flex-col overflow-x-clip">
          <TabbedMain owner={onHome ? HOME : "s1"} archived={false}>
            {ready && (onHome ? <HomeDraft /> : <ThreadBody row={ROWS[0]!} />)}
          </TabbedMain>
        </div>
        <TabBar owner={onHome ? HOME : "s1"} offline={false} under={picked !== null} />
        <TitlebarNav hash={onHome ? "" : "#thread/s1"} rows={ROWS} />
      </SidebarProvider>
      <Lights className="fixed top-4 left-4" />
      <Sheet open={picked !== null} onClose={() => void (window.location.hash = "#thread/s1")} title="Scheduled" page>
        <div className="@container flex min-h-0 flex-1">{picked !== null && <ScheduledPage picked={picked} />}</div>
      </Sheet>
      {view === "create-b" && ready && <Form />}
      <Toaster className="top-titlebar pt-2" />
    </div>
  );
}

const modes: Record<string, Mode> = { loading: "loading", error: "error", refuse: "refuse" };
if (state !== "offline") fakeDaemon({ pinned, typed: home ? "Triage new issues and label them" : "", mode: view === "empty" ? "none" : (modes[state ?? ""] ?? "rust") });
createRoot(document.getElementById("root")!).render(<Page />);
