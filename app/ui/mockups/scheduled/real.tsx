// The Scheduled feature drawn on the real shell (main.tsx's Shell, copied, as pages/real.tsx does) on a fake daemon,
// before any of it is built: `?v=` picks the drawing. Not the app.
//   page       the Scheduled sheet over a running chat, Morning triage picked
//   empty      the same sheet with nothing scheduled
//   library    the Library with Scheduled in its rail; `&pinned=1` the sidebar with Scheduled pinned and a run's row
//   create-a   Home's composer with its Schedule chip open; `&when=weekly` its days; `&done=1` set, and its toast
//   create-b   New schedule as a form over the sheet
import "./shim";
// First, as main.tsx starts with Git's panel: it sets the daemon's Git handler once the daemon has loaded.
import "../../src/panel/git";
import { type ReactNode, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { createRoot } from "react-dom/client";

import "./mockup.css";
import { Sheet } from "../../src/components/dialog";
import { SidebarProvider, useSidebar } from "../../src/components/sidebar";
import { showToast, Toaster } from "../../src/components/toast";
import { HomeDraft } from "../../src/home/home";
import { setHomeDraft } from "../../src/home/start";
import { Clock } from "../../src/icons/source";
import { HOME } from "../../src/shell/tab-store";
import { TabBar } from "../../src/shell/tab-bar";
import { TabbedMain } from "../../src/shell/tab-views";
import { TitlebarNav } from "../../src/shell/titlebar";
import { Library } from "../../src/sidebar/library";
import { AppSidebar } from "../../src/sidebar/sidebar";
import { tintOf } from "../../src/sidebar/row";
import { Lights } from "../pages/project";
import { ThreadBody } from "../pages/thread";
import { fakeDaemon, PROJECTS, ROWS } from "./fake";
import { LibraryRail, NewScheduleDialog, ScheduleChip, ScheduledDetail, ScheduledEmpty, ScheduledList } from "./parts";

const query = new URLSearchParams(location.search);
const view = query.get("v") ?? "page";
const pinned = query.get("pinned") === "1";
const done = query.get("done") === "1";
const here = PROJECTS[0]!;
const home = view === "create-a";

/** Puts `children` into the real app's markup once `selector` has drawn in sight: right after it, or in it before its `before`
 *  child, else at its end. */
function Into({ selector, after, before, children }: { selector: string; after?: boolean; before?: string; children: ReactNode }) {
  const [spot, setSpot] = useState<HTMLElement | null>(null);
  useEffect(() => {
    let frame = 0;
    const look = () => {
      // The sidebar keeps copies of its lists off screen; the one in sight is the one to draw on.
      const at = [...document.querySelectorAll<HTMLElement>(selector)].find((each) => each.getBoundingClientRect().left >= 0);
      if (!at) return void (frame = requestAnimationFrame(look));
      const span = document.createElement("span");
      span.className = "contents";
      if (after) at.after(span);
      else at.insertBefore(span, before ? at.querySelector(before) : null);
      setSpot(span);
    };
    look();
    return () => cancelAnimationFrame(frame);
  }, []);
  return spot && createPortal(children, spot);
}

/** The Library shown, as its icon opens it. */
function OpenLibrary() {
  const { setLibrary } = useSidebar();
  useEffect(() => setLibrary(true), []);
  return null;
}

function Page() {
  // A step taken once the fake daemon is up, so the composer's first asks aren't refused as disconnected.
  const [ready, setReady] = useState(false);
  useEffect(() => {
    setHomeDraft({ project: here.id });
    setTimeout(() => setReady(true), 150);
    if (home && done) setTimeout(() => showToast("Scheduled. First run tomorrow at 09:00.", { stays: true, actions: [{ label: "Run now", run: () => {} }, { label: "View", run: () => {} }] }), 400);
  }, []);
  const sheet = view === "page" || view === "empty" || view === "create-b";
  const library = view === "library" && !pinned;
  return (
    <div className="fixed inset-0">
      <SidebarProvider open onOpenChange={() => {}} className="frame-ground" data-tint={tintOf(here)} data-library="projects">
        <AppSidebar
          rows={ROWS}
          projects={PROJECTS}
          active={home ? null : "s1"}
          space={here.id}
          onSpace={() => {}}
          offline={false}
          onOpen={() => {}}
          onNewSession={() => {}}
          page={home ? "home" : null}
          rail={({ spaces, onRename }) => (
            <div data-mock-library className="flex h-full">
              <LibraryRail />
              <Library spaces={spaces} space={here.id} active="s1" offline={false} onOpen={() => {}} onRename={onRename} onSpace={() => {}} />
            </div>
          )}
        />
        {library && <OpenLibrary />}
        <div className="content-card flex min-w-0 flex-1 flex-col overflow-x-clip">
          <TabbedMain owner={home ? HOME : "s1"} archived={false}>
            {ready && (home ? <HomeDraft /> : <ThreadBody row={ROWS[0]!} />)}
          </TabbedMain>
        </div>
        <TabBar owner={home ? HOME : "s1"} offline={false} under={sheet} />
        <TitlebarNav hash={home ? "" : "#thread/s1"} rows={ROWS} />
      </SidebarProvider>
      <Lights className="fixed top-4 left-4" />
      <Sheet open={sheet} onClose={() => {}} title="Scheduled" page>
        <div className="@container flex min-h-0 flex-1 gap-2.5">
          {view === "empty" ? (
            <>
              <ScheduledList empty />
              <ScheduledEmpty />
            </>
          ) : (
            <>
              <ScheduledList picked="triage" />
              <ScheduledDetail />
            </>
          )}
        </div>
      </Sheet>
      {view === "create-b" && <NewScheduleDialog />}
      {home && ready && (
        <Into selector='[data-slot="overnight-pill"]' after>
          <ScheduleChip open={!done} often={query.get("when") === "weekly" ? "Weekly" : "Weekdays"} done={done} />
        </Into>
      )}
      {/* The pinned tile and the run's row: Scheduled's Clock where the app has none yet. */}
      {pinned && (
        <>
          <Into selector='[data-pin-slot="page:scheduled"] button'>
            <Clock aria-hidden />
          </Into>
          <Into selector='[data-row-id="run1"] > button' before="span">
            <Clock aria-hidden className="size-icon-md shrink-0 text-muted-foreground" />
          </Into>
        </>
      )}
      <Toaster className="top-titlebar pt-2" />
    </div>
  );
}

fakeDaemon({ pinned, typed: home ? "Triage new issues and label them" : "" });
createRoot(document.getElementById("root")!).render(<Page />);
