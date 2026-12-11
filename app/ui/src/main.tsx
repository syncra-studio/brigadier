import { PrDialogHost } from "./panel/create-pr";
import { lazy, type ReactNode, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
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
import { newChat, newSession, setHomeDraft, splitNewChat, useHomeDraft, useStart, useStartingRows } from "./home/start";
import { prPageOf, reviewChats } from "./pull-requests/route";
import { PrTabs } from "./pull-requests/tabs";
import { NotesNav } from "./notes/nav";
import { notesPageOf, type OpenNote } from "./notes/route";
import { ArrowRotateCw, Chat, Check, Copy, Key } from "./icons";
import { Button } from "./components/button";
import { EmptyState } from "./components/empty-state";
import { intro, loadProfile, useProfile } from "./onboarding/api";
import { TourHost } from "./onboarding/tour";
import { GlobalSearch } from "./palette/palette";
import { AddProjectHost } from "./projects/add-project";
import { listenToMenu } from "./projects/store";
import { FeedbackDialog } from "./feedback/dialog";
import { FolderDrop } from "./shell/folder-drop";
import { useAllProjects, useProjects } from "./projects/projects";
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
import { loadSettings } from "./settings/api";
import { useNotices } from "./settings/notices";
import { preloadRouting } from "./settings/routing";
import { CapabilitiesNav } from "./settings/plugins-nav";
import { listenToSettingsKeys, SettingsNav, SettingsView, settingsPageOf } from "./settings/shell";
import { useShown } from "./sidebar/actions";
import { useSeen } from "./sidebar/seen";
import { AppSidebar, useStored } from "./sidebar/sidebar";
import { tintOf } from "./sidebar/row";
import { ALL } from "./sidebar/space";
import { Strip } from "./sidebar/strip";
import { Thread, type ThreadHandle } from "./thread/thread";
import { installBrowserAgent } from "./browser/agent";
import { installTabLayer } from "./browser/layer";
import { DeviceWindowPage, useDeviceWindows } from "./device/places";
import { CloseDeviceDialog } from "./device/close";
import { installLinks } from "./browser/links";
import "./theme.css";

const Onboarding = lazy(() => import("./onboarding/onboarding").then((m) => ({ default: m.Onboarding })));
const PrInbox = lazy(() => import("./pull-requests/inbox").then((m) => ({ default: m.PrInbox })));
const PrPage = lazy(() => import("./pull-requests/page").then((m) => ({ default: m.PrPage })));
const ReviewDraft = lazy(() => import("./pull-requests/page").then((m) => ({ default: m.ReviewDraft })));
const NotesPage = lazy(() => import("./notes/page").then((m) => ({ default: m.NotesPage })));
const Demo = lazy(() => import("./session/Demo").then((m) => ({ default: m.Demo })));

// A hash change is in-page, so Electron's will-navigate guard lets it through.
const onHash = (listener: () => void) => {
  window.addEventListener("hashchange", listener);
  return () => window.removeEventListener("hashchange", listener);
};
const useHash = (): string => useSyncExternalStore(onHash, () => window.location.hash);

// The screen that was open comes back when the app reopens; Accounts is Settings › Providers now [D2004, D2054].
if (!window.location.hash) window.location.hash = localStorage.getItem("route") ?? "";
if (window.location.hash === "#accounts" || window.location.hash === "#settings/accounts") window.location.hash = "#settings/providers";
// A project's settings were a page; they're a dialog now.
if (window.location.hash.startsWith("#project/")) window.location.hash = "";
// Settings isn't kept: it reopens on what it was opened from, as the old app's lastSelection had it.
window.addEventListener("hashchange", () => window.location.hash.startsWith("#settings") || localStorage.setItem("route", window.location.hash));

function App() {
  const { daemon, refused, projects, rows: saved, usage } = useDaemon();
  const hash = useHash();
  // Where it started: a page entered while it loads is told from one it launched on.
  const [launched] = useState(hash);
  const open = hash.startsWith("#thread/") ? decodeURIComponent(hash.slice("#thread/".length)) : null;
  // Rust's rows, with the sessions Home is still starting [D30].
  const rows = useStartingRows(open);
  const chats = reviewChats.use();
  useDeviceWindows();
  // ⌘N and File › New Chat: the draft last open, from anywhere [D184].
  useEffect(() => window.brigadier?.onMenu((command) => command === "new-session" && newChat()), []);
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
  const settings = settingsPageOf(hash);
  if (settings !== null) {
    return (
      <Shell hash={hash} launched={launched} active={null} rows={rows} settings={settings}>
        <SettingsView page={settings} />
      </Shell>
    );
  }
  const prs = prPageOf(hash);
  if (prs !== null) {
    // The page is a tab bar: the list [D243], then each PR opened, filling the page with its review chat floating over it [D237].
    const chat = prs ? chats[prs] : undefined;
    // Before the rows are read it's taken as live, so a send in that moment can't start a second review chat.
    const live = chat && (rows ? rows.some((row) => row.id === chat && !row.archived) : true) ? chat : undefined;
    return (
      <Shell hash={hash} launched={launched} active={live ?? null} rows={rows} prs={prs}>
        <Suspense fallback={null}>
        {prs ? (
          <PrPage key={prs} target={prs} chat={live}>
            {live ? <SessionThread id={live} rows={rows} offline={daemon === null} docked /> : <ReviewDraft review={prs} />}
          </PrPage>
        ) : (
          <PrInbox />
        )}
        </Suspense>
      </Shell>
    );
  }
  const notes = notesPageOf(hash);
  if (notes !== null) {
    return (
      <Shell hash={hash} launched={launched} active={null} rows={rows} notes={notes || null}>
        <Suspense fallback={null}>
          <NotesPage open={notes || null} />
        </Suspense>
      </Shell>
    );
  }
  if (open !== null) {
    return (
      <Shell hash={hash} launched={launched} active={open} rows={rows}>
        <SessionThread id={open} rows={rows} offline={daemon === null} />
      </Shell>
    );
  }
  return (
    <Shell hash={hash} launched={launched} active={null} rows={rows}>
      <Home>
        <HomeDraft />
      </Home>
    </Shell>
  );
}

// The strip and sidebar beside every screen after onboarding [D173, D174]; shown and its width kept across launches. The
// shell [D69]: no frame, the strip and sidebar flush at the window's start and the main area from its edge to the window's
// end, the titlebar row across both. Settings keeps the sidebar shown with its nav in place of the sessions [D2004].
function Shell({ hash, launched, active, rows, settings, prs, notes, children }: { hash: string; launched: string; active: string | null; rows: Row[] | undefined; settings?: string; prs?: string; notes?: OpenNote | null; children: ReactNode }) {
  const { daemon, indexing } = useDaemon();
  // With this window's unanswered changes on top, so a pin shows at once [D30, D808].
  const projects = useProjects();
  const [open, setOpen] = useStored("sidebar.open", true);
  const [width, setWidth] = useStored<number | null>("sidebar.width", null);
  // The sidebar's space: All, or one project, whose colour the window takes (aE7YA).
  const [stored, setSpace] = useStored<string>("sidebar.space", ALL);
  const here = projects?.find((project) => project.id === stored);
  const space = here ? here.id : ALL;
  // Opening a session in another project goes to its space; All stays All.
  const followed = useRef<string | null>(null);
  const activeRow = rows?.find((row) => row.id === active);
  useEffect(() => {
    if (!activeRow || followed.current === activeRow.id) return;
    followed.current = activeRow.id;
    if (space !== ALL && activeRow.project !== space) setSpace(activeRow.project ?? ALL);
  }, [activeRow, space, setSpace]);
  useSeen(activeRow);
  // One tab bar for every page but Settings, kept as the page changes so its tabs change smoothly: the
  // old ones shrink out, the new grow in [D836 D854 D179]. It shows a rename or an archive at once [D30].
  const titled = useShown(rows)?.find((each) => each.id === active);
  // The Pull Requests page lights its strip button [D194].
  const pulls = hash.startsWith("#pull-requests");
  const home = active === null && settings === undefined && prs === undefined && notes === undefined;
  const rail = (squares?: ReactNode) => (
    <Strip hash={hash} launched={launched} pulls={pulls} settings={settings}>
      {squares}
    </Strip>
  );
  const openSession = useCallback((id: string) => { window.location.hash = `#thread/${encodeURIComponent(id)}`; }, []);
  return (
    <div
      className="fixed inset-0"
      // A session row under the pointer or focus: its rows are fetched before the click [D477].
      onPointerOver={(event) => peekRow(event.target, REST_MS)}
      onPointerDown={(event) => peekRow(event.target)}
      onFocus={(event) => peekRow(event.target)}
    >
      <SidebarProvider open={open} onOpenChange={setOpen} width={width} onWidthChange={setWidth} className="frame-ground" data-tint={here ? tintOf(here) : undefined}>
        {/* One sidebar for every page: Settings' nav crossfades over the sessions in it [D2004 D225]; Pull Requests keeps them. */}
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
          rail={rail}
          // Capabilities is a Settings page with its own sidebar, the sidebar's Capabilities row its way there [D138].
          nav={settings?.startsWith("plugins") ? <CapabilitiesNav /> : settings !== undefined ? <SettingsNav current={settings} /> : notes !== undefined ? <NotesNav open={notes} /> : undefined}
          page={home ? "home" : pulls ? "pulls" : notes !== undefined ? "notes" : settings?.startsWith("plugins") ? "extensions" : null}
        />
        {/* Settings' page is the main area too. */}
        <div className="content-card flex min-w-0 flex-1 flex-col overflow-x-clip">{children}</div>
        {/* The Pull Requests page's is its own: the list and its PRs [D237]. */}
        {settings === undefined && prs === undefined && notes === undefined && <TabBar owner={active ?? HOME} row={active ? titled : undefined} offline={daemon === null} />}
        {prs !== undefined && <PrTabs current={prs} />}
        <TitlebarNav hash={hash} rows={rows} />
        <FakeCaption />
      </SidebarProvider>
      <ProjectSettingsHost />
      <RemoveProjectHost />
      <FeedbackDialog />
      {/* A device's ✕ asks here, from the panel or a PiP, whatever the right panel shows. */}
      <CloseDeviceDialog />
      <FolderDrop />
      <TourHost home={home} />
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

/** Fades the launch screen (index.html) out over the first screen, after its mark holds a moment; at once under the intro, which needs the window clear. */
function endLaunchScreen(now = false): void {
  const splash = document.getElementById("splash");
  if (!splash || (!now && "leaving" in splash.dataset)) return;
  splash.dataset.leaving = "";
  const style = getComputedStyle(splash);
  // A timer, not transitionend: a covered window runs no transitions.
  setTimeout(() => splash.remove(), now ? 0 : (parseFloat(style.transitionDelay) + parseFloat(style.transitionDuration)) * 1000);
}

/** How long the launch screen goes before it says why it's still starting. */
const SLOW_MS = 3000;

/**
 * Under the launch screen's mark, why the app isn't there yet: after 3 s what it still waits on, or at once why it
 * can't start, a refusal or a failed read, with Try again and Copy details [D12].
 */
function SplashLine() {
  const { daemon, refused, stuck } = useDaemon();
  const { error } = useProfile();
  const failed = refused ?? error;
  const [slow, setSlow] = useState(false);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), SLOW_MS - performance.now());
    return () => clearTimeout(timer);
  }, []);
  const splash = document.getElementById("splash");
  // Its mark stands still, whole, while it can’t start.
  useEffect(() => {
    if (splash) splash.toggleAttribute("data-failed", Boolean(failed));
  }, [splash, failed]);
  // A screen that never comes once the daemon answers, as when the app throws, isn't left hidden under it; outside the
  // app's boundary, so a throw doesn't clear it. A daemon still coming back keeps it up [D11].
  const up = Boolean(daemon) && !failed;
  useEffect(() => {
    if (!up) return;
    const timer = setTimeout(endLaunchScreen, 10_000);
    return () => clearTimeout(timer);
  }, [up]);
  if (!splash || !(failed || slow)) return null;
  const waiting = daemon ? "Loading your sessions…" : stuck ? "Daemon not reachable · reconnecting…" : "Connecting to the daemon…";
  return createPortal(
    failed ? (
      <div key="failed" className="splash-line">
        <div className="flex flex-col items-center pt-5 text-center">
          <h1 className="text-xl font-semibold text-foreground">Brigadier couldn’t start</h1>
          <p className="mt-2 max-w-110 text-sm leading-normal text-muted-foreground">{failed}</p>
          <div className="app-no-drag mt-5 flex gap-2">
            <Button onClick={() => location.reload()}>
              <ArrowRotateCw aria-hidden />
              Try again
            </Button>
            <Button
              variant="outline"
              className="border border-border"
              onClick={() => void navigator.clipboard.writeText(failed).then(() => setCopied(true))}
            >
              {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
              {copied ? "Copied" : "Copy details"}
            </Button>
          </div>
        </div>
      </div>
    ) : (
      <div key="slow" className="splash-line">
        <div className="flex flex-col items-center gap-1.5 pt-6">
          <p className="text-base font-semibold text-foreground">Still starting</p>
          <p className="text-label text-muted-foreground">{waiting}</p>
        </div>
      </div>
    ),
    splash,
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
            <div className={`flex min-h-0 min-w-0 flex-1 flex-col ${offline ? "opacity-disabled" : ""}`}>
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
        <SplashLine />
        <AddProjectHost />
        <GlobalSearch />
        <Toaster className="top-titlebar pt-2" />
        <ImageViewerHost />
        <PrDialogHost />
      </>
    )}
  </TooltipProvider>,
);
