import { lazy, type ReactNode, Suspense, useEffect, useState } from "react";

import { Button } from "../components/button";
import { cx } from "../components/cx";
import { EmptyState } from "../components/empty-state";
import { NavRow } from "../components/nav";
import { Kbd } from "../components/kbd";
import { Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip";
import { useSessionDevices } from "../device/views";
import { Dock, Plus, PullRequestOpen, StickyNote } from "../icons";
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
import { newId } from "../session/store";
import { keysOf } from "../shortcuts";
import { BrowserRecents, hasSites, LocalServers, useBrowserNewTab, useLocalServers } from "../browser/new-tab";
import { BrowserPins } from "../browser/new-tab-pins";
import { BrowserTab } from "../browser/tab";
import { TeamTab } from "../workers/live";
import { AttachmentTab } from "./attachment-tab";
import { UNTITLED_NOTE } from "../../../shared/notes";
import { MOCKUPS_WORDS } from "../../../shared/mockup";
import { Grid } from "../icons/tab";
import { useSessionMockups } from "../mockup/store";
import { Side, useDevicesExpanded } from "./right-panel";
import { SummarySlot } from "./summary-card";
import { Pips } from "../device/places";

const LazyTerminalTab = lazy(() => import("../terminal/terminal").then((m) => ({ default: m.TerminalTab })));
const LazyReviewView = lazy(() => import("../review/view").then((m) => ({ default: m.ReviewView })));
const LazyPrInbox = lazy(() => import("../pull-requests/inbox").then((m) => ({ default: m.PrInbox })));
const LazyMockupTab = lazy(() => import("../mockup/live").then((m) => ({ default: m.MockupTab })));
const LazyMockupsTab = lazy(() => import("../mockup/list").then((m) => ({ default: m.MockupsTab })));
const LazyNoteTab = lazy(() => import("./note-tab").then((m) => ({ default: m.NoteTab })));
import { CHAT, HOME, isRef, openTab, replaceTab, revealOf, type Tab, TAB_KINDS, useTabs } from "./tab-store";

// Where an older build kept each project's account.
for (const key of Object.keys(localStorage)) if (key.startsWith("pullRequests.account.")) localStorage.removeItem(key);

const CARD = "flex min-w-0 items-center rounded-session-tab bg-fill-faint not-has-disabled:hover:bg-fill has-data-popup-open:bg-fill";
/** A tile [D438]: its icon and key along the top, its name under them. */
const TOOL = "flex w-full min-w-0 flex-1 cursor-pointer flex-col items-start gap-3 rounded-session-tab p-3 text-start focus-visible:focus-ring disabled:cursor-not-allowed disabled:opacity-disabled";
const TOP = "flex min-h-4.5 w-full items-center justify-between gap-2"; // a key's height, so every tile is as tall
const ICON = "size-icon-md shrink-0 text-muted-foreground";
const LABEL = "w-full min-w-0 truncate";

/** A tile's card. Every tile is always drawn; one that can't be used here says why on hover, the tip hung on its card, as
 *  a disabled button hears no pointer. */
function Card({ why, children }: { why: string | null; children: ReactNode }) {
  if (!why) return <div className={CARD}>{children}</div>;
  return (
    <Tooltip>
      <TooltipTrigger render={<div className={CARD} />}>{children}</TooltipTrigger>
      <TooltipContent>{why}</TooltipContent>
    </Tooltip>
  );
}

/** The New tab, under the browser's toolbar: tools, a strip of pins, then recent sites beside live local servers and notes [D361, D388, D244, D508]. */
function NewTab({ owner, tab, archived, active }: { owner: string; tab: Tab; archived: boolean; active: boolean }) {
  const shut = archived ? "This chat is archived." : null;
  const mockups = useSessionMockups(owner).length;
  const openUrl = (url: string) => replaceTab(owner, tab.id, "browser", url);
  const { data, pinSite, unpinSite } = useBrowserNewTab(owner, tab, active);
  const servers = useLocalServers(owner, active);
  const notes = useNotes(owner, active);
  const left = hasSites(data);
  const right = servers.length > 0 || notes.length > 0;
  const both = left && right;
  const newNote = () => replaceTab(owner, tab.id, "note", newId());
  return (
    <div data-slot="new-tab-page" className="@container w-full min-w-0 overflow-y-auto text-label text-foreground">
      <div className="mx-auto flex w-full max-w-285 flex-col gap-7 px-8 pt-5 pb-8">
        <section aria-label="Tools" className="flex flex-col gap-2">
          <h2 className="text-xs font-medium text-muted-foreground">Tools</h2>
          <div className={cx("grid grid-cols-2 gap-2.5", mockups > 0 ? "@reading:grid-cols-4" : "@reading:grid-cols-3")}>
            <Card why={shut}>
              <button type="button" disabled={archived} onClick={() => replaceTab(owner, tab.id, "terminal")} className={TOOL}>
                <span className={TOP}>
                  <Dock className={ICON} />
                  <Kbd>{keysOf("terminal")[0]}</Kbd>
                </span>
                <span className={LABEL}>Terminal</span>
              </button>
            </Card>
            <Card why={shut}>
              <button type="button" disabled={archived} onClick={newNote} className={TOOL}>
                <span className={TOP}>
                  <StickyNote className={ICON} />
                  <Kbd>{keysOf("new-note")[0]}</Kbd>
                </span>
                <span className={LABEL}>New note</span>
              </button>
            </Card>
            <Card why={null}>
              <button type="button" onClick={() => replaceTab(owner, tab.id, "pr", "list")} className={TOOL}>
                <span className={TOP}>
                  <PullRequestOpen className={ICON} />
                </span>
                <span className={LABEL}>Pull requests</span>
              </button>
            </Card>
            {mockups > 0 && (
              <Card why={null}>
                <button type="button" onClick={() => replaceTab(owner, tab.id, "mockups")} className={TOOL}>
                  <span className={TOP}>
                    <Grid className={ICON} />
                    <span className="text-xs text-muted-foreground tabular-nums">{mockups}</span>
                  </span>
                  <span className={LABEL}>{MOCKUPS_WORDS.name}</span>
                </button>
              </Card>
            )}
          </div>
        </section>
        <BrowserPins data={data} onOpen={openUrl} onPin={pinSite} onUnpin={unpinSite} />
        {(left || right) && (
          <div className={cx("grid grid-cols-1 gap-8", both && "@settings:grid-cols-12")}>
            <BrowserRecents data={data} className={cx(both && "@settings:col-span-7")} onOpen={openUrl} onPin={pinSite} onUnpin={unpinSite} />
            {right && (
              <div className={cx("flex min-w-0 flex-col gap-7", both && "@settings:col-span-5")}>
                <LocalServers servers={servers} onOpen={openUrl} />
                <NoteList notes={notes} archived={archived} onNew={newNote} onOpen={(note) => replaceTab(owner, tab.id, "note", note)} />
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

type Note = { id: string; title: string; at: number };

/** The project's notes, newest first, as the old New tab's Recents listed pages; read again each time it shows [D244]. */
function useNotes(owner: string, active: boolean): Note[] {
  const [notes, setNotes] = useState<Note[]>([]);
  const run = useNoteRun(owner);
  useEffect(() => {
    if (!active) return;
    let live = true;
    void run(["list"]).then((reply) => live && reply.ok && setNotes(reply.notes.slice(0, 20)));
    return () => {
      live = false;
    };
  }, [run, active]);
  return notes;
}

function NoteList({ notes, archived, onNew, onOpen }: { notes: readonly Note[]; archived: boolean; onNew: () => void; onOpen: (note: string) => void }) {
  if (notes.length === 0) return null;
  return (
    <section aria-label="Notes" className="flex flex-col gap-1.5">
      <div className="flex h-6 items-center justify-between">
        <h2 className="text-xs font-medium text-muted-foreground">Notes</h2>
        <Button size="xs" variant="ghost" disabled={archived} onClick={onNew} className="-me-1.5 text-muted-foreground">
          <Plus />
          New
        </Button>
      </div>
      <ul className="flex flex-col">
        {notes.map((note) => (
          <li key={note.id}>
            <NavRow onClick={() => onOpen(note.id)} className="text-label text-foreground">
              <StickyNote className="text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate">{note.title || UNTITLED_NOTE}</span>
              <span className="shrink-0 text-xs text-muted-foreground">{ago(note.at, Date.now())}</span>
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
      <div data-slot="page-surface" className={cx("relative flex min-h-0 min-w-0 flex-1 overflow-clip rounded-content-card bg-background", expanded && "hidden")}>
        <Pips owner={owner} active={!expanded} />
        <div inert={active !== CHAT} className="flex min-h-0 min-w-0 flex-1 space-tint">
          <SummarySlot owner={owner}>{children}</SummarySlot>
        </div>
        {tabs.map((tab) => (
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
              ) : tab.kind === "terminal" ? (
                <LazyTerminalTab owner={owner} tab={tab.id} active={tab.id === active} />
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
                  <NewTab owner={owner} tab={tab} archived={archived} active={tab.id === active} />
                </BrowserTab>
              )}
              </Suspense>
            </HostOf.Provider>
          </div>
        ))}
      </div>
      <Side owner={owner} project={project} />
    </main>
  );
}
