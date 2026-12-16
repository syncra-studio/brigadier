import { lazy, type ReactNode, Suspense, useEffect, useState } from "react";

import { cx } from "../components/cx";
import { EmptyState } from "../components/empty-state";
import { NavRow } from "../components/nav";
import { useSessionDevices } from "../device/views";
import { StickyNote } from "../icons";
import { FileViewer } from "../files/viewer";
import { useHomeProject, useStart } from "../home/start";
import { Actions } from "../landing/actions";
import { HostOf } from "../landing/host";
import { LivePrTab } from "../landing/live";
import { BackgroundHistory } from "../panel/background-history";
import { useFileRead } from "../panel/git";
import { ago } from "../panel/words";
import { useDaemonProjects, useRow } from "../daemon";
import { useNoteRun } from "../note/run";
import { BrowserPins, BrowserRecents, LocalServers, NewTabSearch, useBrowserNewTab } from "../browser/new-tab";
import { BrowserTab } from "../browser/tab";
import { TeamTab } from "../workers/live";
import { AttachmentTab } from "./attachment-tab";
import { UNTITLED_NOTE } from "../../../shared/notes";
import { Side, useDevicesExpanded } from "./right-panel";
import { SummarySlot } from "./summary-card";
import { Pips } from "../device/places";

const LazyReviewView = lazy(() => import("../review/view").then((m) => ({ default: m.ReviewView })));
const LazyPrInbox = lazy(() => import("../pull-requests/inbox").then((m) => ({ default: m.PrInbox })));
const LazyMockupTab = lazy(() => import("../mockup/live").then((m) => ({ default: m.MockupTab })));
const LazyMockupsTab = lazy(() => import("../mockup/list").then((m) => ({ default: m.MockupsTab })));
const LazyNoteTab = lazy(() => import("./note-tab").then((m) => ({ default: m.NoteTab })));
import { TerminalPanel } from "../terminal/panel";
import { onStrip } from "../terminal/dock";
import { CHAT, HOME, isRef, openTab, replaceTab, revealOf, type Tab, TAB_KINDS, useTabs } from "./tab-store";

// Where an older build kept each project's account.
for (const key of Object.keys(localStorage)) if (key.startsWith("pullRequests.account.")) localStorage.removeItem(key);

/**
 * The New tab, under the browser's toolbar, laid out as the browsers' own: one centred column in the page's upper middle, a
 * search box, then the pinned sites' shortcuts; below, quieter, what they lack: live local servers, recent sites and notes
 * [D361, D388, D244, D508].
 */
function NewTab({ owner, tab, active }: { owner: string; tab: Tab; active: boolean }) {
  const openUrl = (url: string) => replaceTab(owner, tab.id, "browser", url);
  const { data, pinSite, unpinSite } = useBrowserNewTab(owner, tab, active);
  return (
    <div data-slot="new-tab-page" className="@container w-full min-w-0 overflow-y-auto px-5 pt-16 pb-10 text-label text-foreground @new-tab:pt-28">
      <div className="mx-auto flex w-full max-w-140 flex-col gap-6">
        <NewTabSearch />
        <BrowserPins data={data} onOpen={openUrl} onPin={pinSite} onUnpin={unpinSite} />
        <div className="mt-6 flex flex-col gap-6">
          <LocalServers owner={owner} active={active} onOpen={openUrl} />
          <BrowserRecents data={data} onOpen={openUrl} onPin={pinSite} onUnpin={unpinSite} />
          <NoteList owner={owner} active={active} onOpen={(note) => replaceTab(owner, tab.id, "note", note)} />
        </div>
      </div>
    </div>
  );
}

/** The project's notes, newest first, as the old New tab's Recents listed pages; read again each time it shows [D244]. */
function NoteList({ owner, active, onOpen }: { owner: string; active: boolean; onOpen: (note: string) => void }) {
  const [notes, setNotes] = useState<{ id: string; title: string; at: number }[]>([]);
  const run = useNoteRun(owner);
  useEffect(() => {
    if (!active) return;
    let live = true;
    void run(["list"]).then((reply) => live && reply.ok && setNotes(reply.notes.slice(0, 20)));
    return () => {
      live = false;
    };
  }, [run, active]);
  if (notes.length === 0) return null;
  return (
    <section aria-label="Notes" className="flex flex-col gap-1.5">
      <h2 className="text-xs font-medium text-muted-foreground">Notes</h2>
      <ul className="flex flex-col">
        {notes.map((note) => (
          <li key={note.id}>
            <NavRow onClick={() => onOpen(note.id)} className="text-label text-foreground">
              <StickyNote className="text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate">{note.title || UNTITLED_NOTE}</span>
              <span className="shrink-0 text-muted-foreground">{ago(note.at, Date.now())}</span>
            </NavRow>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The Pull Requests page's inbox as a tab, preset to the session's project and its GitHub account; a PR
 *  opens in its own tab [D314]. */
function PrListTab({ owner, tab }: { owner: string; tab: Tab }) {
  const projects = useDaemonProjects();
  const row = useRow(owner);
  const home = useHomeProject();
  const id = owner === HOME ? home?.id : row?.project;
  const account = projects?.find((each) => each.id === id)?.github_account ?? null;
  // Preset once the project's known; the menus then keep what's picked here.
  // shortcut: a closed tab's filters stay in localStorage (a few bytes each); keep them in Rust's tab record if that grows.
  if ((owner !== HOME && !row) || !projects) return null;
  return <LazyPrInbox tab={{ key: `pullRequests.tab.${tab.id}`, preset: id ? { project: id } : {}, account, open: (ref) => openTab(owner, "pr", ref) }} />;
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
const REVIEW = "@";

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
        <div data-slot="page-surface" className={cx("relative flex min-h-0 min-w-0 flex-1 overflow-clip rounded-content-card bg-background", expanded && "hidden")}>
          <Pips owner={owner} active={!expanded} />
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
              {/* On Home a PR named in full (`host/owner/name#n`) is read by the Pull Requests page's own owner, needing no checkout [D159]. */}
              <HostOf.Provider key={host} value={owner === HOME && tab.kind === "pr" && isRef(tab.target) ? REVIEW : host}>
                <Suspense fallback={null}>
                {tab.kind === "pr" && tab.target === "list" ? (
                  <PrListTab owner={owner} tab={tab} />
                ) : owner === HOME && !host && (tab.kind === "actions" || (tab.kind === "pr" && !isRef(tab.target))) ? (
                  <EmptyState variant="centered" icon={TAB_KINDS[tab.kind].icon} title={TAB_KINDS[tab.kind].name} detail="Pick a project to read its repository" className="m-auto" />
                ) : tab.kind === "file" ? (
                  <FileTab key={tab.target} owner={owner} tab={tab} active={tab.id === active} />
                ) : tab.kind === "pr" ? (
                  <LivePrTab key={tab.target} owner={owner} target={tab.target ?? ""} />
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
