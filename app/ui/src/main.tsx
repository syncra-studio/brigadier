import { newWindow, useWindowShows } from "./windows/windows";
import { PrDialogHost } from "./panel/create-pr";
import { lazy, type ReactNode, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";

import { readAccounts, useFreshAccounts } from "./accounts/api";
import { SessionOfThread } from "./accounts/limit";
import { SidebarProvider } from "./components/sidebar";
import { WorkingLine } from "./components/thread/work";
import { DrawBoundary } from "./components/thread/error-state";
import { ParentName } from "./components/thread/cards";
import { PARENT } from "../../shared/cards";
import { retryWords } from "../../shared/rows";
import { showToast, Toaster, toastManager } from "./components/toast";
import { TooltipProvider } from "./components/tooltip";
import { openThread, peekThread, type Row, useDaemon, useThread } from "./daemon";
import { HomeDraft, StartingBubble, StartingLine, StartingSetup } from "./home/home";
import { newChat, newSession, setHomeDraft, spaceProject, splitNewChat, useHomeDraft, useStart, useStartingRows } from "./home/start";
import { prInPane, prPageOf, reviewChats } from "./pull-requests/route";
import { notesPageOf } from "./notes/route";
import { openScheduled, scheduledPageOf } from "./scheduled/route";
import { morningPageOf } from "./overnight/route";
import { useScheduledFromRust } from "./scheduled/store";
import { matches } from "./shortcuts";
import { Chat } from "./icons";
import { cx } from "./components/cx";
import { EmptyState } from "./components/empty-state";
import { Sheet } from "./components/dialog";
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
import { keepInSidebar, useAllProjects, useProjects } from "./projects/projects";
import { RemoveProjectHost } from "./projects/remove";
import { ProjectSettingsHost } from "./projects/settings";
import { ArchivedPage } from "./sessions/archived";
import { ArrivingBubbles, useArriving } from "./peers/live";
import { SessionComposer } from "./session/composer";
import { SentBubbles, useSending } from "./session/sent";
import { ImageViewerHost } from "./components/image-viewer";
import { ThreadDrop } from "./session/files";
import { RewindProvider } from "./session/rewind";
import { answeringSource } from "./session/decisions";
import { PendingModelLine, useModelPick } from "./session/model";
import { PendingSideLines, useSidePending } from "./session/side";
import { TabBar } from "./shell/tab-bar";
import { HOME } from "./shell/tab-store";
import { TabbedMain } from "./shell/tab-views";
import { FakeCaption, TitlebarNav } from "./shell/titlebar";
import { loadSettings, useSettings } from "./settings/api";
import { useNotices } from "./settings/notices";
import { preloadRouting } from "./settings/routing";
import { appPlace, listenToSettingsKeys, openSettingsRoute, settingsPageOf, SettingsSheet } from "./settings/shell";
import { useShown } from "./sidebar/actions";
import { useSeen } from "./sidebar/seen";
import { AppSidebar, useStored } from "./sidebar/sidebar";
import { spaceTint } from "./sidebar/space-mark";
import { ALL, setSpaceHere, spaceHere, useSpaceHere } from "./sidebar/here";
import { draftSpace, editedSpace, keepDraft, putProject, useSpaces } from "./sidebar/spaces";
import { Library, useLibrary } from "./sidebar/library";
import { type DrawPulls, PrCards } from "./sidebar/library-pages";
import { Thread, type ThreadHandle } from "./thread/thread";
import { installBrowserAgent } from "./browser/agent";
import { installTabLayer } from "./browser/layer";
import { DeviceWindowPage, useDeviceWindows } from "./device/places";
import { CloseDeviceDialog } from "./device/close";
import { installLinks } from "./browser/links";
import "./theme.css";

const Onboarding = lazy(() => import("./onboarding/onboarding").then((m) => ({ default: m.Onboarding })));
const PrPage = lazy(() => import("./pull-requests/page").then((m) => ({ default: m.PrPage })));
const ReviewDraft = lazy(() => import("./pull-requests/page").then((m) => ({ default: m.ReviewDraft })));
const NotesPage = lazy(() => import("./notes/page").then((m) => ({ default: m.NotesPage })));
const ScheduledPage = lazy(() => import("./scheduled/page").then((m) => ({ default: m.ScheduledPage })));
const MorningPage = lazy(() => import("./overnight/morning-page").then((m) => ({ default: m.MorningPage })));
const Demo = lazy(() => import("./session/Demo").then((m) => ({ default: m.Demo })));

// A hash change is in-page, so Electron's will-navigate guard lets it through.
const onHash = (listener: () => void) => {
  window.addEventListener("hashchange", listener);
  return () => window.removeEventListener("hashchange", listener);
};
const useHash = (): string => useSyncExternalStore(onHash, () => window.location.hash);

// The screen that was open comes back when the app reopens. Accounts was a page [D2004, D2054].
if (!window.location.hash && !newWindow) window.location.hash = localStorage.getItem("route") ?? "";
if (window.location.hash === "#accounts") window.location.hash = "";
// A link to a Settings page opens its sheet over New chat; the hash is dropped without a hashchange, which would close it.
const linked = settingsPageOf(window.location.hash);
if (linked !== null) {
  history.replaceState(null, "", location.pathname + location.search);
  openSettingsRoute(linked);
}
// A project's settings were a page; they're a dialog now.
if (window.location.hash.startsWith("#project/")) window.location.hash = "";
window.addEventListener("hashchange", () => localStorage.setItem("route", window.location.hash));

function App() {
  const { daemon, refused, projects, rows: saved, usage } = useDaemon();
  const hash = useHash();
  // Pull Requests, Notes and Scheduled are a sheet over the app's place, which stays drawn under it (owner, 12 Dec).
  const onSheet = prPageOf(hash) !== null || notesPageOf(hash) !== null || scheduledPageOf(hash) !== null || morningPageOf(hash) !== null;
  const under = onSheet ? appPlace() : hash;
  const open = under.startsWith("#thread/") ? decodeURIComponent(under.slice("#thread/".length)) : null;
  // Its last page, held while it fades out.
  const sheetHash = useRef(hash);
  if (onSheet) sheetHash.current = hash;
  // Rust's rows, with the sessions Home is still starting [D30].
  const rows = useStartingRows(open);
  const chats = reviewChats.use();
  const inPane = prInPane.use();
  useDeviceWindows();
  // The schedules, for their page and the sidebar's Clock on the chats their runs started.
  useScheduledFromRust();
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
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
  const listed = Boolean(daemon && projects && saved);
  useEffect(() => {
    if (listed) void splitNewChat(projects!, saved!);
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
  useFreshAccounts(usage);
  // Notices and the Dock badge for the app's lifetime [D200, D2012].
  useNotices(open);
  // A window held clear for the intro (main's intro.ts) shows at once when this version has already been seen.
  const playsIntro = profile.value && profile.value.intro_version < profile.value.intro_current && hash !== "#states";
  const knownNot = playsIntro === false || hash === "#states" || Boolean(refused || profile.error);
  useEffect(() => {
    if (knownNot) void intro.release()?.catch((error: unknown) => console.error(error));
  }, [knownNot]);
  // The launch screen stays until the first screen has loaded under it: the profile, the sidebar's rows and the open
  // chat, so the app appears once, an update's handover too [D283, D11]. Why it can't is one quiet line under it [D12].
  const thread = useThread();
  const loaded = hash === "#states" || (profile.value !== undefined && (!profile.value.onboarded || Boolean(playsIntro) || (saved !== undefined && (open === null || (thread?.id === open && thread.status !== "loading")))));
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
  const morning = morningPageOf(sheetHash.current);
  // A PR's review chat. Before the rows are read it's taken as live, so a send in that moment can't start a second one.
  const liveOf = (pr: string | null) => {
    const chat = pr ? chats[pr] : undefined;
    return chat && (rows ? rows.some((row) => row.id === chat && !row.archived) : true) ? chat : undefined;
  };
  // The list [D243], and the PR picked with its review chat floating over it [D237], on the sheet and in the Library.
  const pulls: DrawPulls = (pr, shown = true) => {
    const chat = liveOf(pr);
    return (
      <PrCards current={pr}>
        {pr && (
          <Suspense fallback={<main className="page-card flex-1" />}>
            <PrPage key={pr} target={pr} chat={chat}>
              {shown && (chat ? <SessionThread id={chat} rows={rows} offline={daemon === null} docked /> : <ReviewDraft review={pr} />)}
            </PrPage>
          </Suspense>
        )}
      </PrCards>
    );
  };
  const sheet = (
    <Sheet open={onSheet} onClose={() => (window.location.hash = appPlace())} title={prs !== null ? "Pull requests" : scheduled !== null ? "Scheduled" : morning !== null ? "Morning summary" : "Notes"} page>
      <div className="@container flex min-h-0 flex-1">
        <Suspense fallback={null}>
          {prs !== null ? (
            pulls(prs)
          ) : notes !== null ? (
            <NotesPage open={notes || null} />
          ) : morning !== null ? (
            <MorningPage focused={morning} />
          ) : (
            scheduled !== null && <ScheduledPage picked={scheduled} />
          )}
        </Suspense>
      </div>
    </Sheet>
  );
  // One thread is open at a time: a review chat's, on the sheet or in the Library, leaves the chat under it undrawn.
  if (open !== null) {
    return (
      <Shell hash={hash} active={open} rows={rows} sheet={sheet} pulls={pulls}>
        {!liveOf(onSheet ? prs : inPane) && <SessionThread id={open} rows={rows} offline={daemon === null} />}
      </Shell>
    );
  }
  return (
    <Shell hash={hash} active={null} rows={rows} sheet={sheet} pulls={pulls}>
      <Home>
        <HomeDraft />
      </Home>
    </Shell>
  );
}

// The sidebar, or hidden the Library, beside every screen after onboarding [D173, D174]; shown and its width kept across
// launches. The shell [D69]: no frame, the Library or sidebar flush at the window's start and the main area from its edge to the window's
// end, the titlebar row across both.
function Shell({ hash, active, rows, sheet, pulls, children }: { hash: string; active: string | null; rows: Row[] | undefined; sheet: ReactNode; pulls: DrawPulls; children: ReactNode }) {
  const { daemon, indexing } = useDaemon();
  // With this window's unanswered changes on top, so a pin shows at once [D30, D808].
  const projects = useProjects();
  const [open, setOpen] = useStored("sidebar.open", true);
  const [width, setWidth] = useStored<number | null>("sidebar.width", null);
  // This window's space (sidebar/here.ts): the Inbox, or one of the user's, whose colour the window takes; a project's
  // id kept from before spaces is its space, and one gone is the first.
  const kept = useSpaceHere();
  const { spaces: listed } = useDaemon();
  const seen = useSpaces();
  const draft = draftSpace.use();
  const old = projects?.find((project) => project.id === kept);
  const space = kept === ALL ? ALL : draft?.id === kept ? kept : seen.list.some((each) => each.id === kept) ? kept! : old ? seen.ofProject(old) : seen.list[0]!.id;
  const here = space === ALL ? seen.inbox : draft?.id === space ? draft : seen.list.find((each) => each.id === space);
  // Space settings show the look they'd keep.
  const edited = editedSpace.use();
  const worn = edited && edited.id === here?.id ? edited : here;
  // Settled once Rust's spaces are in, so a window opened on one isn't moved off it before.
  useEffect(() => void (listed && projects && space !== kept && setSpaceHere(space)), [listed, projects, space, kept]);
  const setSpace = setSpaceHere;
  // Search, Add project and Open folder show a project: in its space, back in the sidebar if it was out; one just
  // added or moved here from a door lands in the space showing.
  useEffect(
    () =>
      void setShowProject((id) => {
        const project = projects?.find((each) => each.id === id);
        if (project?.out_of_sidebar) void keepInSidebar(project, true);
        if (!project) return;
        const at = spaceHere();
        if (landing.get()?.id === id && at && at !== ALL) void keepDraft().then((kept) => kept && putProject(project, at));
        // From the Inbox, it lands in its own space.
        else if (at !== ALL || landing.get()?.id === id) setSpace(seen.ofProject(project));
      }),
    [projects, seen],
  );
  // Opening a chat in another space goes to it; the Inbox stays.
  const followed = useRef<string | null>(null);
  const activeRow = rows?.find((row) => row.id === active);
  useEffect(() => {
    if (!activeRow || followed.current === activeRow.id) return;
    followed.current = activeRow.id;
    if (space !== ALL && seen.ofRow(activeRow) !== space) setSpace(seen.ofRow(activeRow));
  }, [activeRow, space, seen]);
  useSeen(activeRow);
  // One tab bar for every page, kept as the page changes so its tabs change smoothly: the
  // old ones shrink out, the new grow in [D836 D854 D179]. It shows a rename or an archive at once [D30].
  const titled = useShown(rows)?.find((each) => each.id === active);
  const home = active === null;
  useWindowShows(active, here?.name ?? "", home ? "New chat" : titled?.title || "Untitled");
  // Home is the space's: switching spaces on Home shows the draft New chat would there; the Inbox keeps the one open.
  useEffect(() => void (home && space !== ALL && setHomeDraft({ project: spaceProject() })), [space]);
  const openSession = useCallback((id: string) => { window.location.hash = `#thread/${encodeURIComponent(id)}`; }, []);
  const { pane } = useLibrary();
  const inPane = prInPane.use();
  return (
    <div
      className="fixed inset-0"
      // A session row under the pointer or focus: its rows are fetched before the click [D477].
      onPointerOver={(event) => peekRow(event.target, REST_MS)}
      onPointerDown={(event) => peekRow(event.target)}
      onFocus={(event) => peekRow(event.target)}
    >
      <SidebarProvider open={open} onOpenChange={setOpen} width={width} onWidthChange={setWidth} className="frame-ground" data-tint={worn && spaceTint(worn)} data-intensity={worn?.intensity ?? undefined} data-library={pane === "archive" || (pane === "projects" && !projects?.length) ? "pane" : "page"}>
        <AppSidebar
          // A rebuild's rows as they're folded, till the first whole list.
          rows={rows ?? indexing}
          projects={projects ?? []}
          active={active}
          space={space}
          onSpace={setSpace}
          offline={daemon === null}
          onOpen={openSession}
          // Archived, its project's draft, or Chats'; deleted, its project no longer known, the draft last open [D184].
          onNewSession={() => {
            const gone = rows?.find((row) => row.id === active);
            if (gone) newSession(gone.project);
            else newChat();
          }}
          rail={({ spaces, onRename }) => <Library spaces={spaces} space={space} active={active} offline={daemon === null} onOpen={openSession} onRename={onRename} onSpace={setSpace} pulls={pulls} />}
        />
        <div className="content-card flex min-w-0 flex-1 flex-col overflow-x-clip">{children}</div>
        <TabBar owner={active ?? HOME} row={active ? titled : undefined} offline={daemon === null} under={prPageOf(hash) !== null || notesPageOf(hash) !== null || scheduledPageOf(hash) !== null || morningPageOf(hash) !== null || Boolean(inPane)} />
        <TitlebarNav hash={hash} rows={rows} />
        <FakeCaption />
        {/* In the sidebar's reach: the tour opens and closes the Library. */}
        <TourHost home={home} />
      </SidebarProvider>
      {sheet}
      <ProjectSettingsHost />
      <RemoveProjectHost />
      <FeedbackBar />
      {/* A device's ✕ asks here, from the panel or a PiP, whatever the right panel shows. */}
      <CloseDeviceDialog />
      <FolderDrop />
    </div>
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

// One session's thread, straight from Rust's fold [D64, D65]; the view draws it, with no folding here.
// Docked, it's the Pull Requests page's floating review chat: no tabs, its thread hidden while the dock is compact [D237].
function SessionThread({ id, rows, offline, docked }: { id: string; rows: Row[] | undefined; offline: boolean; docked?: boolean }) {
  const row = rows?.find((each) => each.id === id);
  const thread = useRef<ThreadHandle>(null);
  // Before the paint, and the Thread waits for it below: a new one never starts on the last session's rows.
  useLayoutEffect(() => openThread(id), [id]);
  const state = useThread();
  const sending = useSending(id);
  const sides = useSidePending(id);
  const full = useSettings().value?.thread_width === "full";
  const arriving = useArriving(id, answeringSource);
  const picking = useModelPick(id);
  const line =
    row?.state === "stalled" ? <WorkingLine state="stalled">Stalled · no output from the agent for a while</WorkingLine> :
    // The agent's own retry and safety hold, in its words' place (D487).
    row?.state === "retrying" ? <WorkingLine state="live">{retryWords(row.reason)}</WorkingLine> :
    row?.state === "checking" && <WorkingLine state="live">Running extra safety checks · this can take a little longer</WorkingLine>;
  // Started from Home and not made yet: "not found" means "not yet" [D30].
  const starting = useStart(id);
  const missing = state?.status === "missing" && !starting;
  const sessionCtx = useMemo(() => ({ id, offline, reset: row?.reset }), [id, offline, row?.reset]);
  const body = (
        <div className="flex min-h-0 flex-1">
          {missing ? (
            <EmptyState variant="centered" icon={Chat} title="This conversation isn’t available" detail="Brigadier has no conversation by this name. Pick another in the sidebar." className="m-auto" />
          ) : (
            <div className={cx("flex min-h-0 min-w-0 flex-1 flex-col", full && "reading-full", offline && "opacity-disabled")}>
              {/* A load error leaves the thread's place empty: its notice and Retry are on the composer's rail. */}
              {/* Fresh for each session [D490], keyed apart from the composer beside it: React loses one of two siblings sharing a key, and its rows stay on screen. */}
              <DrawBoundary key={`thread:${id}`} summary="This conversation couldn’t be shown" className="mx-auto min-h-0 w-full max-w-reading flex-1 px-6 pt-8">
              <ThreadDrop owner={id}>
                {/* Archived, its page takes the thread's place; new sessions keep their pending message [D487, D458]. */}
                {row?.archived ? (
                  <ArchivedPage row={row} />
                ) : state?.status === "error" ? null : (starting || state?.id === id) && (
                <SessionOfThread value={sessionCtx}>
                  {/* A worker's asks name the session that answers them [D131]. */}
                  <ParentName value={rows?.find((each) => each.id === row?.worker?.parent)?.title || PARENT}>
                  <RewindProvider key={id} id={id} row={row} offline={offline}>
                  <Thread
                    key={id}
                    id={id}
                    ref={thread}
                    source={answeringSource}
                    footer={
                      (line || sending || starting || sides || picking || arriving.length > 0) && (
                        <>
                          <StartingBubble id={id} />
                          <StartingSetup id={id} />
                          <StartingLine id={id} />
                          {line}
                          <SentBubbles id={id} />
                          <ArrivingBubbles list={arriving} />
                          <PendingSideLines source={id} />
                          <PendingModelLine id={id} />
                        </>
                      )
                    }
                  />
                  </RewindProvider>
                  </ParentName>
                </SessionOfThread>
                )}
              </ThreadDrop>
              </DrawBoundary>
              {/* A follow-up waits for the start to land, never sent to a session Rust hasn't made [D30]. */}
              {!row?.archived && <SessionComposer key={id} onSent={(cid) => thread.current?.sent(cid)} id={id} row={row} offline={offline} placeholder={docked ? "Ask about this pull request" : undefined} blocked={starting && starting.outcome !== "delivered" ? "Starting…" : undefined} />}
            </div>
          )}
        </div>
  );
  if (docked) return body;
  return (
    <TabbedMain owner={id} archived={Boolean(row?.archived)}>
      {body}
    </TabbedMain>
  );
}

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
        <DeviceWindowPage device={deviceWindow} />
        <Toaster className="top-2" />
        {/* A capture thumbnail's Open (device/capture.tsx). */}
        <ImageViewerHost />
      </>
    ) : (
      <>
        <DrawBoundary summary="This view couldn’t be shown" className="mx-auto w-full max-w-reading px-6 pt-8">
          <App />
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
