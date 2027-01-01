import { newWindow, useElsewhere, useWindowShows } from "./windows/windows";
import { PrDialogHost } from "./panel/create-pr";
import { Activity, type ComponentProps, createContext, lazy, type ReactNode, Suspense, use, useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";

import { readAccounts, useFreshAccounts } from "./accounts/api";
import { SidebarProvider } from "./components/sidebar";
import { DrawBoundary } from "./components/thread/error-state";
import { showToast, Toaster, toastManager } from "./components/toast";
import { TooltipProvider } from "./components/tooltip";
import { useDaemonSpaces, useDaemonStatus, useDaemonUsage, useHasRows, useIndexing, useThreadStatus, view } from "./daemon";
import { HomeDraft } from "./home/home";
import { homeProject, newChat, newSession, setHomeDraft, spaceProject, splitNewChat, useHomeDraft, useStartingRows } from "./home/start";
import { useNotesFromRust } from "./notes/nav";
import { NotesPage } from "./notes/page";
import { newNote, notesPageOf, openNote, openNotes } from "./notes/route";
import { newSchedule, openScheduled, scheduledPageOf, takeRun } from "./scheduled/route";
import { ScheduledPage } from "./scheduled/page";
import { useScheduledFromRust } from "./scheduled/store";
import { matches } from "./shortcuts";
import { intro, loadProfile, useProfile } from "./onboarding/api";
import { TourHost } from "./onboarding/tour";
import { endLaunchScreen, Splash } from "./splash";
import { closeSearch, GlobalSearch } from "./palette/palette";
import { ExtensionsSheet } from "./settings/plugins-sheet";
import { AddProjectSheet } from "./projects/sheet";
import { landing, listenToMenu } from "./projects/adding";
import { setShowProject } from "./projects/store";
import { FeedbackBar } from "./feedback/bar";
import { FolderDrop } from "./shell/folder-drop";
import { keepInSidebar, useLeaving, useProjects } from "./projects/projects";
import { RemoveProjectHost } from "./projects/remove";
import { SettingsPage, SetupSettings } from "./settings-panel/page";
import { under, underSettings, viewAt } from "./settings-panel/store";
import { ImageViewerHost } from "./components/image-viewer";
import { RowsHere } from "./session/thread";
import { TabBar } from "./shell/tab-bar";
import { pageInFront, trackPage } from "./shell/page-place";
import { CHAT, HOME, ownerAt, type Page, pageAt, pageOwner, PAGES, setMoved, useChatInFront, useTabs } from "./shell/tab-store";
import { TabbedMain } from "./shell/tab-views";
import { WindowTabs } from "./shell/window-tabs";
import { chatsOf, panesOf, tabOf } from "../../shared/splits";
import { splitOf, useOnScreen } from "./splits/layout";
import { SessionArea } from "./splits/panes";
import { blocked, FakeCaption, TitlebarNav } from "./shell/titlebar";
import { loadSettings, useSettings } from "./settings/api";
import { useNotices } from "./settings/notices";
import { preloadRouting } from "./settings/routing";
import { listenToSettingsKeys, openSettingsRoute, settingsPageOf } from "./settings/shell";
import { useShown } from "./sidebar/actions";
import { peekRow, REST_MS } from "./sidebar/peek-row";
import { usePins } from "./sidebar/pin-store";
import { useSeen } from "./sidebar/seen";
import { AppSidebar, useStored } from "./sidebar/sidebar";
import { lookOf, useWorn, wear } from "./sidebar/look";
import { keepLeft, leftIn, setSpaceHere, switchesSpace, useSpaceHere } from "./sidebar/here";
import { activeSpace, keepPick, projectsHere, seeActive, useActiveSpace } from "./sidebar/active";
import { type SessionRow, useSameRow } from "./sidebar/words";
import { draftSpace, followSplits, keepDraft, putProject, splitsNow, useSpaces } from "./sidebar/spaces";
import { installBrowserAgent } from "./browser/agent";
import { installTabLayer } from "./browser/layer";
import { DeviceWindowPage, useDeviceWindows } from "./device/places";
import { installLinks, takeLinks } from "./browser/links";
import { PeekHost } from "./browser/peek-view";
import "./theme.css";

// daemon.ts has already attached its message listener: ask main for the pre-connected daemon port now instead of waiting for did-finish-load.
window.postMessage("daemon-port-ready", window.location.origin);

const Onboarding = lazy(() => import("./onboarding/onboarding").then((m) => ({ default: m.Onboarding })));
// Never lazy: they open at once, the first time too.
const PAGE_VIEWS = { notes: NotesPage, scheduled: ScheduledPage } satisfies Record<Page, unknown>;
const Demo = lazy(() => import("./session/Demo").then((m) => ({ default: m.Demo })));

// A hash change is in-page, so Electron's will-navigate guard lets it through.
const onHash = (listener: () => void) => {
  window.addEventListener("hashchange", listener);
  return () => window.removeEventListener("hashchange", listener);
};
const useHash = (): string => useSyncExternalStore(onHash, () => window.location.hash);

// The screen that was open comes back when the app reopens. Accounts was a page [D2004, D2054], and a night's morning,
// and pull requests. Settings come back with no hashchange, which would forget what they were open over.
const route = localStorage.getItem("route") ?? "";
if (!window.location.hash && !newWindow) viewAt(route) ? history.replaceState(null, "", route) : (window.location.hash = route);
if (/^#(accounts$|morning|pull-requests)/.test(window.location.hash)) window.location.hash = "";
// A link to Extensions opens its sheet over New chat; the hash is dropped without a hashchange, which would close it.
const linked = settingsPageOf(window.location.hash);
if (linked !== null && !viewAt(window.location.hash)) {
  history.replaceState(null, "", location.pathname + location.search);
  openSettingsRoute(linked);
}

/** `#notes/<project>/<note>` and `#scheduled/<id>`: one note or schedule, opened in its page, whose own address is `#notes` or `#scheduled`. */
function takeLibraryHash(hash: string): boolean {
  const [note, schedule] = [notesPageOf(hash), scheduledPageOf(hash)];
  if (pageAt(hash) || (note === null && schedule === null)) return false;
  history.replaceState(null, "", `${location.pathname}${location.search}${lastAppHash}`);
  if (note) openNote(note);
  else if (schedule) openScheduled(schedule);
  else openNotes();
  return true;
}

let lastAppHash = "";
if (!takeLibraryHash(window.location.hash)) lastAppHash = window.location.hash;
window.addEventListener(
  "hashchange",
  () => {
    const hash = window.location.hash;
    if (takeLibraryHash(hash) || (!splitOf(splitsNow(), openOf(hash)) && takeRun(hash, lastAppHash))) return;
    trackPage(lastAppHash, hash);
    lastAppHash = hash;
    localStorage.setItem("route", hash);
  },
  true,
);
// A tab leaves its strip as its pane comes, in one go.
followSplits(() => setMoved(splitsNow().flatMap((split) => panesOf(split.layout).filter(tabOf))));

/** The chat open at `hash`, or null on Home. */
const openOf = (hash: string): string | null =>
  hash.startsWith("#thread/") ? decodeURIComponent(hash.slice("#thread/".length)) : null;

/** The open chat, read again as the list moves: one under a sheet may go, and New chat takes its place. */
const OpenHere = createContext<string | null>(null);

/** What follows every list update, apart from App: a tick redraws only what reads RowsHere, never the app around it. */
function Live({ children }: { children: ReactNode }) {
  const open = openOf(useHash());
  const rows = useStartingRows(open);
  // One open before the rows said what it is: on launch, or in a new window.
  const { splits } = useSpaces();
  // One in a split is there, not in Scheduled.
  const run = open !== null && !splitOf(splits, open) && Boolean(rows?.find((row) => row.id === open)?.schedule);
  useLayoutEffect(() => void (run && takeRun(window.location.hash, lastAppHash)), [run, open]);
  useDeviceWindows();
  // The schedules, for their page and the sidebar's Clock on the chats their runs started.
  useScheduledFromRust();
  useNotesFromRust();
  useFreshAccounts(useDaemonUsage());
  // Notices and the Dock badge for the app's lifetime [D200, D2012].
  useNotices(useOnScreen(splitOf(splits, open), useChatInFront()));
  return (
    <OpenHere value={open}>
      <RowsHere value={rows}>{children}</RowsHere>
    </OpenHere>
  );
}

function App() {
  const { daemon, refused } = useDaemonStatus();
  const hasRows = useHasRows();
  const hash = useHash();
  const open = use(OpenHere);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      // Over any page or sheet, which closes; not under a dialog or a menu.
      if (blocked("[data-sheet]")) return;
      if (matches(event, "scheduled")) return (event.preventDefault(), openScheduled());
      const page = pageInFront();
      if (page === "notes" && matches(event, "new-note")) return (event.preventDefault(), newNote());
      if (page === "scheduled" && matches(event, "new-schedule")) return (event.preventDefault(), newSchedule());
    };
    addEventListener("keydown", onKeyDown);
    return () => removeEventListener("keydown", onKeyDown);
  }, []);
  // ⌘N and File › New Chat: Home's composer from anywhere, in the space showing [D184].
  useEffect(() => window.brigadier?.onMenu((command) => {
    if (command === "new-session") { closeSearch(); requestAnimationFrame(newChat); }
  }), []);
  useEffect(() => window.brigadier?.onDaemonWarning(daemon?.pid, (warning) => {
    if (warning) showToast("An older Brigadier is still running in the background. Stop it to use this build.", { stays: true, id: "daemon-warning" });
    else toastManager.close("daemon-warning");
  }), [daemon?.pid]);
  const listed = Boolean(daemon) && hasRows;
  useEffect(() => {
    if (listed) void splitNewChat(view.projects!, view.rows!);
  }, [listed]);
  const profile = useProfile();
  // The profile says whether this is the first launch: asked again on each reconnect until known.
  useEffect(() => {
    if (daemon && !profile.value) loadProfile();
  }, [daemon, profile.value]);
  const settings = useSettings();
  // Settings shape the first screen's layout, so ask as soon as the daemon connects.
  useEffect(() => {
    if (daemon) void loadSettings();
  }, [daemon]);
  // A window held clear for the intro (main's intro.ts) shows at once when this version has already been seen.
  const playsIntro = profile.value && profile.value.intro_version < profile.value.intro_current && hash !== "#states";
  const knownNot = playsIntro === false || hash === "#states" || Boolean(refused || profile.error);
  useEffect(() => {
    if (knownNot) void intro.release()?.catch((error: unknown) => console.error(error));
  }, [knownNot]);
  // The launch screen stays until the first screen has loaded under it: the profile, settings, the sidebar's rows and
  // the open chat, so the app appears once with the right layout, an update's handover too [D283, D11]. Why it can't is one quiet line under it [D12].
  const threadStatus = useThreadStatus();
  const settingsReady = settings.value !== undefined || settings.error !== undefined;
  const loaded = hash === "#states" || (profile.value !== undefined && (!profile.value.onboarded || Boolean(playsIntro) || (hasRows && settingsReady && (open === null || (threadStatus.startsWith(`${open}\0`) && !threadStatus.endsWith("\0loading"))))));
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (loaded) setShown(true);
  }, [loaded]);
  // Loaded once per connection after the first screen is in so these don't compete with first paint, yet a limit line and Routing open warm [D460, D321].
  useEffect(() => {
    if (daemon && shown) {
      void readAccounts();
      preloadRouting();
    }
  }, [daemon, shown]);
  useEffect(() => {
    if (loaded) endLaunchScreen(Boolean(playsIntro));
  }, [loaded, playsIntro]);
  useEffect(() => {
    if (loaded) takeLinks();
  }, [loaded]);
  // A page that died comes back where it was (thread/left.ts, Rust's tabs and drafts); the work never stopped. Asked
  // once the launch screen goes, so the line isn't over before it shows; main keeps it until then.
  useEffect(() => {
    if (loaded) void window.brigadier?.recovered?.().then((yes) => yes && showToast("The window stopped unexpectedly and reloaded. Your chats kept running."));
  }, [loaded]);
  if (hash === "#states") return <Suspense fallback={null}><Demo /></Suspense>;
  if (!profile.value) return null;
  if (!profile.value.onboarded || playsIntro) return <><Suspense fallback={null}><Onboarding profile={profile.value} /></Suspense>{!playsIntro && <SetupSettings />}</>;
  if (open !== null) {
    return (
      <Shell hash={hash} active={open}>
        <SessionArea id={open} />
      </Shell>
    );
  }
  const asked = viewAt(hash);
  // The page settings were opened over stays under them, unseen, with what was typed and picked in it.
  const page = pageAt(asked ? under : hash);
  if (asked || page) {
    return (
      <Shell hash={hash} active={null}>
        {page && <Activity key={page} mode={asked ? "hidden" : "visible"}><AppPage page={page} shown={asked ? false : undefined} /></Activity>}
        {asked && <SettingsPage />}
      </Shell>
    );
  }
  return (
    <Shell hash={hash} active={null}>
      <Home>
        <HomeDraft />
      </Home>
    </Shell>
  );
}

// The sidebar beside every screen after onboarding [D173, D174]; shown and its width kept across
// launches. The shell [D69]: no frame, the sidebar flush at the window's start and the main area from its edge to the window's
// end, the titlebar row across both.
function Shell({ hash, active, children }: { hash: string; active: string | null; children: ReactNode }) {
  const offline = useDaemonStatus().daemon === null;
  // With this window's unanswered changes on top, so a pin shows at once [D30, D808].
  const projects = useProjects();
  const [open, setOpen] = useStored("sidebar.open", true);
  const [width, setWidth] = useStored<number | null>("sidebar.width", null);
  // This window's space (sidebar/active.ts), whose colour the window takes; the rest read it as drawn here.
  const kept = useSpaceHere();
  const { spaces: listed } = useDaemonSpaces();
  const seen = useSpaces();
  const draft = draftSpace.use();
  const { space, of: here, projects: inSpace } = useActiveSpace();
  const worn = here ? wear(lookOf(here)) : {};
  useWorn(worn);
  const leaving = useLeaving();
  seeActive(space, seen, projects, leaving);
  const elsewhere = useElsewhere();
  const switched = useRef<string | null>(null);
  const latest = useRef({ space, seen, elsewhere, draft });
  latest.current = { space, seen, elsewhere, draft };
  // A switch the user asks for keeps what this space shows and brings back what the other showed: its chat, while it's
  // still there, its own and in no other window; else its Home, on its project's draft. A chat is kept under its own
  // space, never this one, as the hash follows a switch a moment later.
  const setSpace = useCallback((to: string) => {
    const { space: from, seen, elsewhere, draft } = latest.current;
    if (to === from) return setSpaceHere(to);
    const rowOf = (id: string | null) => (id === null ? undefined : shownRows?.find((row) => row.id === id));
    const open = openOf(window.location.hash);
    const openRow = rowOf(open);
    if (openRow) keepLeft(seen.ofRow(openRow), { chat: openRow.id });
    else if (open === null && !pageAt(window.location.hash) && !viewAt(window.location.hash) && draft?.id !== from) keepLeft(from, { chat: null });
    const projectOf = (id: string | null) => projectsHere(to)?.some((each) => each.id === id);
    const row = rowOf(leftIn(to)?.chat ?? null) as (SessionRow & { worker?: unknown; noteChat?: boolean }) | undefined;
    const chat = row && !row.archived && !row.worker && !row.noteChat && seen.ofRow(row) === to && (!row.project || projectOf(row.project)) && !elsewhere.has(row.id) ? row.id : null;
    switched.current = to;
    // Home's draft, ⌘K's and ⌘N's are the space's own project, with a chat brought back too.
    setHomeDraft({ project: spaceProject(to) });
    if (!chat) keepLeft(to, { chat: null });
    setSpaceHere(to);
    window.location.hash = underSettings(chat ? `#thread/${encodeURIComponent(chat)}` : "", to);
  }, []);
  useEffect(() => switchesSpace(setSpace), [setSpace]);
  // Search, Add project and Open folder show a project: in its space, back in the sidebar if it was out; one just
  // added or moved here from a door lands in the space showing.
  useEffect(
    () =>
      void setShowProject((id) => {
        const project = projects?.find((each) => each.id === id);
        if (project?.out_of_sidebar) void keepInSidebar(project, true);
        if (!project) return;
        const at = activeSpace();
        // One still being added is put there by its add, once Rust has it.
        if (landing.get()?.id === id) void (project.pending || keepDraft().then((kept) => kept && putProject(project, at)));
        else setSpaceHere(seen.ofProject(project));
      }),
    [projects, seen],
  );
  const home = active === null && !pageAt(hash) && !viewAt(hash);
  // Home's draft, and ⌘K's, is one of the space's projects: another space's (a chat opened there, a project moved or
  // hidden) gives way to the one last picked here; a switch has put its own. Never before the projects come.
  const drawn = useRef<string | null>(null);
  const ids = inSpace?.map((each) => each.id).join();
  useEffect(() => {
    if (switched.current === space) return void ((switched.current = null), (drawn.current = space));
    if (!inSpace) return;
    const [moved, project] = [drawn.current !== space, homeProject()];
    drawn.current = space;
    if (project === null ? moved : !inSpace.some((each) => each.id === project)) setHomeDraft({ project: spaceProject(space) });
  }, [space, ids]);
  const openSession = useCallback((id: string) => { window.location.hash = `#thread/${encodeURIComponent(id)}`; }, []);
  return (
    <div
      className="fixed inset-0"
      // A session row under the pointer or focus: its rows are fetched before the click [D477].
      onPointerOver={(event) => peekRow(event.target, REST_MS)}
      onPointerDown={(event) => peekRow(event.target)}
      onFocus={(event) => peekRow(event.target)}
    >
      <SidebarProvider open={open} onOpenChange={setOpen} width={width} onWidthChange={setWidth} className="frame-ground" {...worn}>
        {/* The titlebar row of a split, whose tabs aren't on it: first, as the last of what's drawn has a drag's say. */}
        {splitOf(seen.splits, active) && <div className="app-drag titlebar-clear fixed inset-x-0 top-0 h-tab-bar" />}
        <Sidebar
          projects={projects ?? []}
          active={active}
          space={space}
          onSpace={setSpace}
          offline={offline}
          onOpen={openSession}
        />
        <div data-full={viewAt(hash) !== null || undefined} className="content-card flex min-w-0 flex-1 flex-col overflow-x-clip">{children}</div>
        <Bars hash={hash} active={active} offline={offline} space={space} kept={kept} settled={Boolean(listed && projects)} seen={seen} name={here?.name ?? ""} />
        <FakeCaption />
        {/* In the sidebar's reach: the tour shows it. */}
        <TourHost home={home} />
      </SidebarProvider>
      <RemoveProjectHost />
      <FeedbackBar />
      {/* A device's ✕ asks here, from its tab or a PiP, whichever tab shows. */}
      <FolderDrop />
    </div>
  );
}

function Sidebar(props: Omit<ComponentProps<typeof AppSidebar>, "rows" | "onNewSession">) {
  const rows = use(RowsHere);
  const indexing = useIndexing();
  return (
    <AppSidebar
      {...props}
      // A rebuild's rows as they're folded, till the first whole list.
      rows={rows ?? indexing}
      // Archived, its project's draft, or Chats'; deleted, its project no longer known, the draft last open [D184].
      onNewSession={() => {
        const gone = rows?.find((row) => row.id === props.active);
        if (gone) newSession(gone.project);
        else newChat();
      }}
    />
  );
}

/** The rows as they show, for a space switch to check the chat it brings back. */
let shownRows: SessionRow[] | undefined;

/** The bars over every page, and the window's space as it follows the open chat. */
function Bars({ hash, active, offline, space, kept, settled, seen, name }: { hash: string; active: string | null; offline: boolean; space: string; kept: string | null; settled: boolean; seen: ReturnType<typeof useSpaces>; name: string }) {
  const rows = use(RowsHere);
  // Settled once Rust's spaces are in, so a window opened on one isn't moved off it before.
  useEffect(() => void (settled && space !== kept && setSpaceHere(space)), [settled, space, kept]);
  // Opening a chat in another space goes to it, and its space keeps it; Home between, the same chat again goes too. A
  // favorite is every space's: the space stays.
  const followed = useRef<string | null>(null);
  const activeRow = rows?.find((row) => row.id === active);
  const favorite = usePins().some((pin) => pin.kind === "session" && pin.session === active);
  useEffect(() => {
    if (!active) followed.current = null;
    if (!activeRow || followed.current === activeRow.id) return;
    followed.current = activeRow.id;
    if (favorite) return;
    const its = seen.ofRow(activeRow);
    keepLeft(its, { chat: activeRow.id });
    if (its !== space) setSpaceHere(its);
  }, [active, activeRow, space, seen, favorite]);
  // Home, and the draft picked on it, is what this space shows.
  const { project } = useHomeDraft();
  const page = pageAt(hash);
  const settings = viewAt(hash);
  const home = active === null && !page && !settings;
  useEffect(() => void (home && seen.list.some((each) => each.id === space) && (keepLeft(space, { chat: null }), project && keepPick(project, space))), [home, project]);
  const owner = active ?? ownerAt(hash);
  const split = splitOf(seen.splits, active);
  useSeen(split ? undefined : activeRow);
  // One tab bar for every page, kept as the page changes so its tabs change smoothly: the
  // old ones shrink out, the new grow in [D836 D854 D179]. It shows a rename or an archive at once [D30].
  const shown = useShown(rows);
  shownRows = shown;
  const titled = useSameRow(shown?.find((each) => each.id === active));
  const stableTrail = useRef(rows);
  if (!rows || !stableTrail.current || rows.length !== stableTrail.current.length || rows.some((row, at) => row.id !== stableTrail.current![at]!.id)) {
    stableTrail.current = rows;
  }
  const front = useChatInFront();
  useWindowShows(split ? chatsOf(split).join(" ") : (front ?? ""), name, page ? PAGES[page].name : settings ? { space: "Space settings", project: "Project settings", settings: "Settings" }[settings.kind] : active === null ? "New chat" : titled?.title || "Untitled");
  return (
    <>
      {/* A split's each have their own (splits/panes.tsx). */}
      {!split && !settings && <TabBar owner={owner} row={active ? titled : undefined} offline={offline} />}
      {!settings && <WindowTabs owner={owner} row={active ? titled : undefined} />}
      <TitlebarNav hash={hash} rows={stableTrail.current} />
    </>
  );
}

// Home is a new session's draft [D161], a project's or Chats', with its own tabs [D706].
// A removed project's draft goes with it, as the shell keeps the draft one of the space's.
function Home({ children }: { children: ReactNode }) {
  return <TabbedMain owner={HOME}>{children}</TabbedMain>;
}

/** One of the app's own pages, the first tab of its own strip. `shown`: false under settings, where its other tabs aren't drawn. */
function AppPage({ page, shown }: { page: Page; shown?: false }) {
  const owner = pageOwner(page);
  const active = useTabs(owner).active === CHAT;
  const View = PAGE_VIEWS[page];
  return (
    <TabbedMain owner={owner} shown={shown}>
      <View active={active} />
    </TabbedMain>
  );
}

// View › Add project… and File › Open Folder… (⇧⌘O) [D165].
listenToMenu();
// ⌘, opens Settings, ⌘/ its Keyboard shortcuts [D2013, D2022].
listenToSettingsKeys();
// The Review diff's engine loads after start, so it never competes with first load yet the first diff opened draws at once (the old app's warmCode).
setTimeout(() => void import("./review/diff-view").then((view) => view.warmReview()), 2000);

// `pnpm thread` builds the thread demo in place of the app.
const Screen = import.meta.env.VITE_SCREEN === "thread" ? lazy(() => import("./thread/demo").then(({ Demo }) => ({ default: Demo }))) : null;
if (Screen || new URLSearchParams(location.search).has("device")) endLaunchScreen(true);

// The platform the window is drawn for, which the `win:` styles read [new-design].
if (window.brigadier) document.documentElement.dataset.platform = window.brigadier.platform;
// A device's own window (D57) is that device alone: no tabs layer, and never agents' browser calls.
const deviceWindow = new URLSearchParams(location.search).get("device");
// The browser's pages, under the app, and the agents' calls on them.
if (window.brigadier && !deviceWindow) {
  installTabLayer();
  installBrowserAgent();
}
installLinks();

createRoot(document.getElementById("root")!).render(
  <TooltipProvider>
    {Screen ? (
      <Suspense>
        <Screen />
      </Suspense>
    ) : deviceWindow ? (
      <>
        <DeviceWindowPage device={deviceWindow} pip={new URLSearchParams(location.search).has("pip")} />
        <Toaster className="top-2" />
        {/* A capture thumbnail's Open (device/capture.tsx). */}
        <ImageViewerHost />
      </>
    ) : (
      <>
        <DrawBoundary summary="This view couldn’t be shown" className="mx-auto w-full max-w-reading px-6 pt-8">
          <Live>
            <App />
          </Live>
        </DrawBoundary>
        <Splash />
        <GlobalSearch />
        <ExtensionsSheet />
        <AddProjectSheet />
        <Toaster className="top-titlebar pt-2" />
        <ImageViewerHost />
        <PrDialogHost />
        <PeekHost />
      </>
    )}
  </TooltipProvider>,
);
