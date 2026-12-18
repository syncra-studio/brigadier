import { newWindow, useElsewhere, useWindowShows } from "./windows/windows";
import { PrDialogHost } from "./panel/create-pr";
import { type ComponentProps, createContext, lazy, type ReactNode, Suspense, use, useCallback, useEffect, useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";

import { readAccounts, useFreshAccounts } from "./accounts/api";
import { SidebarProvider } from "./components/sidebar";
import { DrawBoundary } from "./components/thread/error-state";
import { showToast, Toaster, toastManager } from "./components/toast";
import { TooltipProvider } from "./components/tooltip";
import { peekThread, useDaemonSpaces, useDaemonStatus, useDaemonUsage, useHasRows, useIndexing, useThread, view } from "./daemon";
import { HomeDraft } from "./home/home";
import { homeProject, newChat, newSession, setHomeDraft, spaceProject, splitNewChat, useHomeDraft, useStartingRows } from "./home/start";
import { prPageOf, reviewChats } from "./pull-requests/route";
import { newNote, notesPageOf } from "./notes/route";
import { openScheduled, scheduledPageOf, waitingOf } from "./scheduled/route";
import { ScheduleWaiting } from "./scheduled/bar";
import { useScheduled, useScheduledFromRust } from "./scheduled/store";
import { matches } from "./shortcuts";
import { Sheet } from "./components/dialog";
import { intro, loadProfile, useProfile } from "./onboarding/api";
import { TourHost } from "./onboarding/tour";
import { endLaunchScreen, Splash } from "./splash";
import { closeSearch, GlobalSearch } from "./palette/palette";
import { closeSheets } from "./palette/places";
import { ExtensionsSheet } from "./settings/plugins-sheet";
import { AddProjectSheet } from "./projects/sheet";
import { landing, listenToMenu } from "./projects/adding";
import { setShowProject } from "./projects/store";
import { FeedbackBar } from "./feedback/bar";
import { FolderDrop } from "./shell/folder-drop";
import { keepInSidebar, useAllProjects, useLeaving, useProjects } from "./projects/projects";
import { RemoveProjectHost } from "./projects/remove";
import { ProjectSettingsHost } from "./projects/settings";
import { ImageViewerHost } from "./components/image-viewer";
import { RowsHere, SessionThread, useRowHere } from "./session/thread";
import { TabBar } from "./shell/tab-bar";
import { HOME } from "./shell/tab-store";
import { TabbedMain } from "./shell/tab-views";
import { blocked, FakeCaption, TitlebarNav } from "./shell/titlebar";
import { loadSettings } from "./settings/api";
import { useNotices } from "./settings/notices";
import { preloadRouting } from "./settings/routing";
import { appPlace, listenToSettingsKeys, openSettingsRoute, settingsPageOf, SettingsSheet } from "./settings/shell";
import { useShown } from "./sidebar/actions";
import { useSeen } from "./sidebar/seen";
import { AppSidebar, useStored } from "./sidebar/sidebar";
import { spaceGround, spaceScheme, systemLight } from "./sidebar/space-mark";
import { keepLeft, leftIn, setSpaceHere, spaceHere, switchesSpace, useSpaceHere } from "./sidebar/here";
import { leavePlace } from "./sidebar/in-place";
import type { SessionRow } from "./sidebar/words";
import { draftSpace, editedSpace, keepDraft, putProject, useSpaces } from "./sidebar/spaces";
import { Library, useLibrary } from "./sidebar/library";
import { installBrowserAgent } from "./browser/agent";
import { installTabLayer } from "./browser/layer";
import { DeviceWindowPage, useDeviceWindows } from "./device/places";
import { installLinks } from "./browser/links";
import "./theme.css";

const Onboarding = lazy(() => import("./onboarding/onboarding").then((m) => ({ default: m.Onboarding })));
const PrCards = lazy(() => import("./pull-requests/list").then((m) => ({ default: m.PrCards })));
const PrPage = lazy(() => import("./pull-requests/page").then((m) => ({ default: m.PrPage })));
const ReviewDraft = lazy(() => import("./pull-requests/page").then((m) => ({ default: m.ReviewDraft })));
const NotesPage = lazy(() => import("./notes/page").then((m) => ({ default: m.NotesPage })));
const ScheduledPage = lazy(() => import("./scheduled/page").then((m) => ({ default: m.ScheduledPage })));
const Demo = lazy(() => import("./session/Demo").then((m) => ({ default: m.Demo })));

// A hash change is in-page, so Electron's will-navigate guard lets it through.
const onHash = (listener: () => void) => {
  window.addEventListener("hashchange", listener);
  return () => window.removeEventListener("hashchange", listener);
};
const useHash = (): string => useSyncExternalStore(onHash, () => window.location.hash);
// The system going light or dark, for a space whose mode is auto.
const onScheme = (listener: () => void) => {
  const query = matchMedia("(prefers-color-scheme: light)");
  query.addEventListener("change", listener);
  return () => query.removeEventListener("change", listener);
};

// The screen that was open comes back when the app reopens. Accounts was a page [D2004, D2054], and a night's morning.
if (!window.location.hash && !newWindow) window.location.hash = localStorage.getItem("route") ?? "";
if (/^#(accounts$|morning)/.test(window.location.hash)) window.location.hash = "";
// A link to a Settings page opens its sheet over New chat; the hash is dropped without a hashchange, which would close it.
const linked = settingsPageOf(window.location.hash);
if (linked !== null) {
  history.replaceState(null, "", location.pathname + location.search);
  openSettingsRoute(linked);
}
// A project's settings were a page; they're a dialog now.
if (window.location.hash.startsWith("#project/")) window.location.hash = "";
window.addEventListener("hashchange", () => localStorage.setItem("route", window.location.hash));

// Pull Requests, Notes and Scheduled are a sheet over the app's place, which stays drawn under it (owner, 12 Dec).
const isSheet = (hash: string) => prPageOf(hash) !== null || notesPageOf(hash) !== null || scheduledPageOf(hash) !== null;
/** The chat open at `hash`, or under its sheet. */
const openOf = (hash: string): string | null => {
  const under = isSheet(hash) ? appPlace() : hash;
  return under.startsWith("#thread/") ? decodeURIComponent(under.slice("#thread/".length)) : null;
};

/** The open chat, read again as the list moves: one under a sheet may go, and New chat takes its place. */
const OpenHere = createContext<string | null>(null);

/** What follows every list update, apart from App: a tick redraws only what reads RowsHere, never the app around it. */
function Live({ children }: { children: ReactNode }) {
  const open = openOf(useHash());
  const rows = useStartingRows(open);
  useDeviceWindows();
  // The schedules, for their page and the sidebar's Clock on the chats their runs started.
  useScheduledFromRust();
  useFreshAccounts(useDaemonUsage());
  // Notices and the Dock badge for the app's lifetime [D200, D2012].
  useNotices(open);
  return (
    <OpenHere value={open}>
      <RowsHere value={rows}>{children}</RowsHere>
    </OpenHere>
  );
}

/** A PR's review chat. Before the rows are read it's taken as live, so a send in that moment can't start a second one. */
function useReviewChat(pr: string | null): string | undefined {
  const chats = reviewChats.use();
  const chat = pr ? chats[pr] : undefined;
  const row = useRowHere(chat);
  const read = useHasRows();
  return (row ? !row.archived : !read) ? chat : undefined;
}

// The list [D243], and the PR picked with its review chat floating over it [D237], on the sheet.
function Pulls({ pr }: { pr: string }) {
  const chat = useReviewChat(pr);
  return (
    <PrCards current={pr}>
      {pr && (
        <Suspense fallback={<main className="page-card flex-1" />}>
          <PrPage key={pr} target={pr} chat={chat}>
            {chat ? <SessionThread id={chat} docked /> : <ReviewDraft review={pr} />}
          </PrPage>
        </Suspense>
      )}
    </PrCards>
  );
}

// One thread is open at a time: a review chat's, on the sheet, leaves the chat under it undrawn.
const ThreadUnder = ({ id, pr }: { id: string; pr: string | null }) => (useReviewChat(pr) ? null : <SessionThread id={id} />);

function App() {
  const { daemon, refused } = useDaemonStatus();
  const hasRows = useHasRows();
  const hash = useHash();
  const onSheet = isSheet(hash);
  const open = use(OpenHere);
  // Its last page, held while it fades out.
  const sheetHash = useRef(hash);
  if (onSheet) sheetHash.current = hash;
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      // Over any page or sheet, Settings' too, which closes; not under a dialog or a menu.
      if (matches(event, "new-note") && !blocked("[data-sheet]")) return (event.preventDefault(), closeSheets(), newNote());
      if (!matches(event, "scheduled")) return;
      event.preventDefault();
      if (scheduledPageOf(window.location.hash) === null) openScheduled();
      else window.location.hash = appPlace();
    };
    addEventListener("keydown", onKeyDown);
    return () => removeEventListener("keydown", onKeyDown);
  }, []);
  // ⌘N and File › New Chat: Home's composer from anywhere, in the space showing [D184].
  useEffect(() => window.brigadier?.onMenu((command) => {
    if (command === "new-session") { closeSearch(); requestAnimationFrame(newChat); }
  }), []);
  useEffect(() => window.brigadier?.onDaemonWarning(daemon?.pid, (warning) => {
    if (warning) showToast("Another daemon is still serving this folder; stop it to load a rebuilt daemon.", { stays: true, id: "daemon-warning" });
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
  // Loaded at start, so a limit line opens with its last words, not after a reload [D460].
  useEffect(() => {
    if (daemon) {
      void readAccounts();
      loadSettings();
      // Routing's first paint [D321].
      preloadRouting();
    }
  }, [daemon]);
  // A window held clear for the intro (main's intro.ts) shows at once when this version has already been seen.
  const playsIntro = profile.value && profile.value.intro_version < profile.value.intro_current && hash !== "#states";
  const knownNot = playsIntro === false || hash === "#states" || Boolean(refused || profile.error);
  useEffect(() => {
    if (knownNot) void intro.release()?.catch((error: unknown) => console.error(error));
  }, [knownNot]);
  // The launch screen stays until the first screen has loaded under it: the profile, the sidebar's rows and the open
  // chat, so the app appears once, an update's handover too [D283, D11]. Why it can't is one quiet line under it [D12].
  const thread = useThread();
  const loaded = hash === "#states" || (profile.value !== undefined && (!profile.value.onboarded || Boolean(playsIntro) || (hasRows && (open === null || (thread?.id === open && thread.status !== "loading")))));
  useEffect(() => {
    if (loaded) endLaunchScreen(Boolean(playsIntro));
  }, [loaded, playsIntro]);
  // A page that died comes back where it was (thread/left.ts, Rust's tabs and drafts); the work never stopped. Asked
  // once the launch screen goes, so the line isn't over before it shows; main keeps it until then.
  useEffect(() => {
    if (loaded) void window.brigadier?.recovered?.().then((yes) => yes && showToast("The window stopped unexpectedly and reloaded. Your chats kept running."));
  }, [loaded]);
  if (hash === "#states") return <Suspense fallback={null}><Demo /></Suspense>;
  if (!profile.value) return null;
  if (!profile.value.onboarded || playsIntro) return <Suspense fallback={null}><Onboarding profile={profile.value} /></Suspense>;
  const prs = prPageOf(sheetHash.current);
  const notes = notesPageOf(sheetHash.current);
  const scheduled = scheduledPageOf(sheetHash.current);
  const sheet = (
    <Sheet open={onSheet} onClose={() => (window.location.hash = appPlace())} title={prs !== null ? "Pull requests" : scheduled !== null ? "Scheduled" : "Notes"} page>
      <div className="@container flex min-h-0 flex-1">
        <Suspense fallback={null}>
          {prs !== null ? (
            <Pulls pr={prs} />
          ) : notes !== null ? (
            <NotesPage open={notes || null} active={onSheet} />
          ) : (
            scheduled !== null && <ScheduledPage picked={scheduled} />
          )}
        </Suspense>
      </div>
    </Sheet>
  );
  if (open !== null) {
    return (
      <Shell hash={hash} active={open} sheet={sheet}>
        <ThreadUnder id={open} pr={onSheet ? prs : null} />
      </Shell>
    );
  }
  const waiting = waitingOf(onSheet ? appPlace() : hash);
  if (waiting !== null) {
    return (
      <Shell hash={hash} active={null} sheet={sheet}>
        <TabbedMain owner={HOME} archived={false}>
          <ScheduleWaiting id={waiting} />
        </TabbedMain>
      </Shell>
    );
  }
  return (
    <Shell hash={hash} active={null} sheet={sheet}>
      <Home>
        <HomeDraft />
      </Home>
    </Shell>
  );
}

// The sidebar, or hidden the Library, beside every screen after onboarding [D173, D174]; shown and its width kept across
// launches. The shell [D69]: no frame, the Library or sidebar flush at the window's start and the main area from its edge to the window's
// end, the titlebar row across both.
function Shell({ hash, active, sheet, children }: { hash: string; active: string | null; sheet: ReactNode; children: ReactNode }) {
  const offline = useDaemonStatus().daemon === null;
  // With this window's unanswered changes on top, so a pin shows at once [D30, D808].
  const projects = useProjects();
  const [open, setOpen] = useStored("sidebar.open", true);
  const [width, setWidth] = useStored<number | null>("sidebar.width", null);
  // This window's space (sidebar/here.ts), whose colour the window takes; a project's id kept from before spaces is its
  // space, and one gone, or the old Inbox, is the first.
  const kept = useSpaceHere();
  const { spaces: listed } = useDaemonSpaces();
  const seen = useSpaces();
  const draft = draftSpace.use();
  const old = projects?.find((project) => project.id === kept);
  const space = kept !== null && draft?.id === kept ? kept : seen.list.some((each) => each.id === kept) ? kept! : old ? seen.ofProject(old) : seen.list[0]!.id;
  const here = draft?.id === space ? draft : seen.list.find((each) => each.id === space);
  // Space settings show the look they'd keep.
  const edited = editedSpace.use();
  const worn = edited && edited.id === here?.id ? edited : here;
  const light = useSyncExternalStore(onScheme, systemLight);
  const leaving = useLeaving();
  const elsewhere = useElsewhere();
  const switched = useRef<string | null>(null);
  const latest = useRef({ space, seen, projects, leaving, elsewhere, draft });
  latest.current = { space, seen, projects, leaving, elsewhere, draft };
  // A switch the user asks for keeps what this space shows and brings back what the other showed: its chat, while it's
  // still there, its own and in no other window; else its Home, on its project's draft. A chat is kept under its own
  // space, never this one, as the hash follows a switch a moment later.
  const setSpace = useCallback((to: string) => {
    const { space: from, seen, projects, leaving, elsewhere, draft } = latest.current;
    if (to === from) return setSpaceHere(to);
    const rowOf = (id: string | null) => (id === null ? undefined : shownRows?.find((row) => row.id === id));
    const open = openOf(window.location.hash);
    const openRow = rowOf(open);
    if (openRow) keepLeft(seen.ofRow(openRow), { chat: openRow.id });
    else if (open === null && draft?.id !== from) keepLeft(from, { chat: null, project: homeProject() });
    const projectOf = (id: string | null) => projects?.find((each) => each.id === id && !each.out_of_sidebar && !leaving.has(each.id) && seen.ofProject(each) === to)?.id ?? null;
    const memo = leftIn(to);
    const row = rowOf(memo?.chat ?? null) as (SessionRow & { worker?: unknown; noteChat?: boolean }) | undefined;
    const chat = row && !row.archived && !row.worker && !row.noteChat && seen.ofRow(row) === to && (!row.project || projectOf(row.project)) && !elsewhere.has(row.id) ? row.id : null;
    const home = projectOf(memo?.project ?? null);
    switched.current = to;
    leavePlace();
    if (!chat) (setHomeDraft({ project: home, review: undefined }), keepLeft(to, { chat: null, project: home }));
    setSpaceHere(to);
    window.location.hash = chat ? `#thread/${encodeURIComponent(chat)}` : "";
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
        const at = spaceHere();
        if (landing.get()?.id === id && at) void keepDraft().then((kept) => kept && putProject(project, at));
        else setSpaceHere(seen.ofProject(project));
      }),
    [projects, seen],
  );
  const home = active === null;
  // Home is the space's: switching spaces on Home shows the draft New chat would there; a switch has put its own there.
  useEffect(() => {
    if (switched.current === space) switched.current = null;
    else if (home) setHomeDraft({ project: spaceProject() });
  }, [space]);
  const openSession = useCallback((id: string) => { window.location.hash = `#thread/${encodeURIComponent(id)}`; }, []);
  const { pane } = useLibrary();
  return (
    <div
      className="fixed inset-0"
      // A session row under the pointer or focus: its rows are fetched before the click [D477].
      onPointerOver={(event) => peekRow(event.target, REST_MS)}
      onPointerDown={(event) => peekRow(event.target)}
      onFocus={(event) => peekRow(event.target)}
    >
      <SidebarProvider open={open} onOpenChange={setOpen} width={width} onWidthChange={setWidth} className="frame-ground" {...(worn ? { ...spaceGround(worn), ...spaceScheme(worn, light) } : {})} data-library={pane === "mac" || pane === "archive" || (pane === "projects" && !projects?.length) ? "pane" : pane === "settings" ? "settings" : "page"}>
        <Sidebar
          projects={projects ?? []}
          active={active}
          space={space}
          onSpace={setSpace}
          offline={offline}
          onOpen={openSession}
          rail={({ spaces, walled, onRename }) => <Library spaces={spaces} walled={walled} space={space} active={active} offline={offline} onOpen={openSession} onRename={onRename} onSpace={setSpace} />}
        />
        <div className="content-card flex min-w-0 flex-1 flex-col overflow-x-clip">{children}</div>
        <Bars hash={hash} active={active} offline={offline} space={space} kept={kept} settled={Boolean(listed && projects)} seen={seen} name={here?.name ?? ""} />
        <FakeCaption />
        {/* In the sidebar's reach: the tour opens and closes the Library. */}
        <TourHost home={home} />
      </SidebarProvider>
      {sheet}
      <ProjectSettingsHost />
      <RemoveProjectHost />
      <FeedbackBar />
      {/* A device's ✕ asks here, from the panel or a PiP, whatever the right panel shows. */}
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
  // Opening a chat in another space goes to it, and its space keeps it; Home between, the same chat again goes too.
  const followed = useRef<string | null>(null);
  const activeRow = rows?.find((row) => row.id === active);
  useEffect(() => {
    if (!active) followed.current = null;
    if (!activeRow || followed.current === activeRow.id) return;
    followed.current = activeRow.id;
    const its = seen.ofRow(activeRow);
    keepLeft(its, { chat: activeRow.id });
    if (its !== space) setSpaceHere(its);
  }, [active, activeRow, space, seen]);
  // Home, and the draft picked on it, is what this space shows.
  const { project } = useHomeDraft();
  const home = active === null;
  useEffect(() => void (home && seen.list.some((each) => each.id === space) && keepLeft(space, { chat: null, project })), [home, project]);
  useSeen(activeRow);
  // One tab bar for every page, kept as the page changes so its tabs change smoothly: the
  // old ones shrink out, the new grow in [D836 D854 D179]. It shows a rename or an archive at once [D30].
  const shown = useShown(rows);
  shownRows = shown;
  const titled = shown?.find((each) => each.id === active);
  const wait = waitingOf(hash);
  const waitName = useScheduled().schedules?.find((each) => each.id === wait)?.name;
  useWindowShows(active, name, active === null ? (waitName ?? "New chat") : titled?.title || "Untitled");
  return (
    <>
      <TabBar owner={active ?? HOME} row={active ? titled : undefined} title={waitName} offline={offline} under={isSheet(hash)} />
      <TitlebarNav hash={hash} rows={rows} />
    </>
  );
}

// Home is a new session's draft [D161], a project's or Chats', with its own tabs [D706].
function Home({ children }: { children: ReactNode }) {
  const { project } = useHomeDraft();
  const projects = useAllProjects();
  // A removed project's draft goes with it, once its Remove has gone through.
  const gone = project !== null && projects !== undefined && !projects.some((each) => each.id === project);
  useLayoutEffect(() => setHomeDraft({ review: undefined, ...(gone && { project: null }) }), [gone]);
  return (
    <>
      <TabbedMain owner={HOME} archived={false}>
        {children}
      </TabbedMain>
    </>
  );
}

/** A row the pointer rests on is peeked shortly, so a sweep down the sidebar folds nothing; a press or focus at once. */
const REST_MS = 80;
let resting: ReturnType<typeof setTimeout> | undefined;
const peekRow = (target: EventTarget, wait = 0) => {
  const id = target instanceof Element ? target.closest("[data-row-id]")?.getAttribute("data-row-id") : null;
  clearTimeout(resting);
  if (id) resting = setTimeout(() => peekThread(id), wait);
};

// View › Add project… and File › Open Folder… (⇧⌘O) [D165].
listenToMenu();
// ⌘, opens Settings, ⌘/ its Keyboard shortcuts [D2013, D2022].
listenToSettingsKeys();
// The Review diff's engine loads at idle, so the first diff opened draws at once (the old app's warmCode).
void import("./review/diff-view").then((view) => view.warmReview());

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
        <SettingsSheet />
        <AddProjectSheet />
        <Toaster className="top-titlebar pt-2" />
        <ImageViewerHost />
        <PrDialogHost />
      </>
    )}
  </TooltipProvider>,
);
