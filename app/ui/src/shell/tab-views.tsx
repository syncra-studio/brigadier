import { lazy, type ReactNode, Suspense } from "react";

import { cx } from "../components/cx";
import { EmptyState } from "../components/empty-state";
import { useSessionDevices } from "../device/views";
import { FileViewer } from "../files/viewer";
import { useHomeProject, useStart } from "../home/start";
import { Actions } from "../landing/actions";
import { HostOf } from "../landing/host";
import { BackgroundHistory } from "../panel/background-history";
import { useFileRead } from "../panel/git";
import { useRow } from "../daemon";
import { BrowserPins, LocalServers, useBrowserNewTab } from "../browser/new-tab";
import { BrowserTab } from "../browser/tab";
import { TeamTab } from "../workers/live";
import { AttachmentTab } from "./attachment-tab";
import { Side, useDevicesExpanded } from "./right-panel";
import { SummarySlot } from "./summary-card";

const LazyReviewView = lazy(() => import("../review/view").then((m) => ({ default: m.ReviewView })));
const LazyMockupTab = lazy(() => import("../mockup/live").then((m) => ({ default: m.MockupTab })));
const LazyMockupsTab = lazy(() => import("../mockup/list").then((m) => ({ default: m.MockupsTab })));
const LazyNoteTab = lazy(() => import("./note-tab").then((m) => ({ default: m.NoteTab })));
const LazyScheduleTab = lazy(() => import("../scheduled/tab").then((m) => ({ default: m.ScheduleTab })));
import { TerminalPanel } from "../terminal/panel";
import { onStrip } from "../terminal/dock";
import { CHAT, HOME, replaceTab, revealOf, type Tab, TAB_KINDS, useTabs } from "./tab-store";

// Where an older build kept each project's account.
for (const key of Object.keys(localStorage)) if (key.startsWith("pullRequests.account.")) localStorage.removeItem(key);

/**
 * The New tab, under the browser's toolbar, whose address field has the keyboard and suggests the recent sites: one calm
 * centred column with the pinned sites' shortcuts, then the session's live local servers [D361, D388, D508].
 */
function NewTab({ owner, tab, active }: { owner: string; tab: Tab; active: boolean }) {
  const openUrl = (url: string) => replaceTab(owner, tab.id, "browser", url);
  const { data, pinSite, unpinSite } = useBrowserNewTab(owner, tab, active);
  return (
    <div data-slot="new-tab-page" className="@container w-full min-w-0 overflow-y-auto px-5 text-label text-foreground">
      <div className="mx-auto flex w-full max-w-reading flex-col gap-8 pt-12 pb-10 @new-tab:pt-20">
        <BrowserPins data={data} onOpen={openUrl} onPin={pinSite} onUnpin={unpinSite} />
        <LocalServers owner={owner} active={active} onOpen={openUrl} />
      </div>
    </div>
  );
}

/** A checkout file, read by Rust [D1002]. */
function FileTab({ owner, tab, active }: { owner: string; tab: Tab; active: boolean }) {
  const path = tab.target ?? "";
  return <FileViewer owner={owner} path={path} read={useFileRead(owner, path, active)} line={tab.line ?? null} reveal={revealOf(tab.id)} active={active} />;
}

/** Whether `owner` is in a project: Home's picked one, or the session's (kept while not known yet). */
function useInProject(owner: string): boolean {
  const home = useHomeProject();
  const row = useRow(owner);
  const start = useStart(owner);
  return owner === HOME ? Boolean(home) : (row ?? start)?.project !== null;
}

/**
 * The page under the tab bar: the chat, which stays as it was (scrolled, its draft typed) under the open tabs, each
 * keeping its place too, with only the one in front showing: the main card. Beside it, the side's cards.
 */
export function TabbedMain({ owner, archived, children }: { owner: string; archived: boolean; children: ReactNode }) {
  const { tabs, active } = useTabs(owner);
  // Home's tabs read the picked project's repository until the first message makes its session [D279].
  const home = useHomeProject();
  const host = owner === HOME ? (home?.id ?? null) : null;
  const expanded = useDevicesExpanded(owner);
  const project = useInProject(owner);
  useSessionDevices(owner);
  return (
    <main data-slot="tabbed-main" className="relative flex min-h-0 flex-1">
      {/* The main card, the terminal panel under it, a gap between as beside the side. */}
      <div className={cx("relative flex min-h-0 min-w-0 flex-1 flex-col gap-2.5", expanded && "hidden")}>
        {/* Its round corners by clip-path too: under the content card's clip-path, a glass popup over it (the Browser's
            suggestions) drops the rounded overflow clip, and its top corners turn square. */}
        <div data-slot="page-surface" className={cx("relative flex min-h-0 min-w-0 flex-1 overflow-clip rounded-content-card bg-background [clip-path:inset(0_round_var(--radius-content-card))]", expanded && "hidden")}>
          <div inert={active !== CHAT} className="flex min-h-0 min-w-0 flex-1 space-tint">
            <SummarySlot owner={owner}>{children}</SummarySlot>
          </div>
          {tabs.filter(onStrip).map((tab) => (
            <div
              key={tab.id}
              role="tabpanel"
              aria-label={TAB_KINDS[tab.kind].name}
              inert={tab.id !== active}
              className={cx("absolute inset-0 flex flex-col", tab.id === active ? "space-tint" : "undrawn")}
            >
              <HostOf.Provider key={host} value={host}>
                <Suspense fallback={null}>
                {owner === HOME && !host && tab.kind === "actions" ? (
                  <EmptyState variant="centered" icon={TAB_KINDS[tab.kind].icon} title={TAB_KINDS[tab.kind].name} detail="Pick a project to read its repository" className="m-auto" />
                ) : tab.kind === "file" ? (
                  <FileTab key={tab.target} owner={owner} tab={tab} active={tab.id === active} />
                ) : tab.kind === "review" ? (
                  <LazyReviewView owner={owner} target={tab.target} tab={tab.id} kept={tab.scope} active={tab.id === active} />
                ) : tab.kind === "attachment" ? (
                  <AttachmentTab key={tab.target?.split("/")[0]} owner={owner} id={tab.target?.split("/")[0] ?? ""} label={tab.target?.split("/")[1] ?? ""} active={tab.id === active} />
                ) : tab.kind === "background" ? (
                  <BackgroundHistory owner={owner} />
                ) : tab.kind === "actions" ? (
                  <Actions owner={owner} />
                ) : tab.kind === "note" ? (
                  <LazyNoteTab key={tab.target} owner={owner} note={tab.target ?? ""} tabId={tab.id} active={tab.id === active} />
                ) : tab.kind === "browser" ? (
                  <BrowserTab owner={owner} tab={tab} active={tab.id === active} />
                ) : tab.kind === "workers" || tab.kind === "subagents" ? (
                  <TeamTab owner={owner} kind={tab.kind} target={tab.target} />
                ) : tab.kind === "mockup" ? (
                  <LazyMockupTab owner={owner} tab={tab} active={tab.id === active} />
                ) : tab.kind === "schedule" ? (
                  <LazyScheduleTab key={tab.target} owner={owner} tab={tab} active={tab.id === active} />
                ) : tab.kind === "mockups" ? (
                  <LazyMockupsTab owner={owner} />
                ) : (
                  // The New tab is the browser: Enter or a site turns it into the page, drawn anew [D508].
                  <BrowserTab key="new" owner={owner} tab={tab} active={tab.id === active} onNavigate={(url) => replaceTab(owner, tab.id, "browser", url)}>
                    <NewTab owner={owner} tab={tab} active={tab.id === active} />
                  </BrowserTab>
                )}
                </Suspense>
              </HostOf.Provider>
            </div>
          ))}
        </div>
        <TerminalPanel owner={owner} archived={archived} />
      </div>
      <Side owner={owner} project={project} />
    </main>
  );
}
