import { createContext, lazy, type ReactNode, Suspense, use, useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { cx } from "../components/cx";
import { EmptyState } from "../components/empty-state";
import { useSessionDevices } from "../device/views";
import { FileViewer } from "../files/viewer";
import { FilesView } from "../files/views";
import { useHomeProject, useStart } from "../home/start";
import { Actions } from "../landing/actions";
import { HostOf } from "../landing/host";
import { BoardSession } from "../mockup/board";
import { BackgroundHistory } from "../panel/background-history";
import { useFileRead } from "../panel/git";
import { PaneHere, useSteadyRow } from "../daemon";
import { BrowserPins, OpenTiles, useBrowserNewTab } from "../browser/new-tab";
import { BrowserTab } from "../browser/tab";
import { aim, blockRect, making } from "../splits/layout";
import { chatOf } from "../../../shared/splits";
import { TeamTab } from "../workers/live";
import { AttachmentTab } from "./attachment-tab";
import { DevicesTab, ProjectWatch } from "./project-tabs";
import { SummarySlot } from "./summary-card";

const LazyReviewView = lazy(() => import("../review/view").then((m) => ({ default: m.ReviewView })));
const LazyMockupsTab = lazy(() => import("../mockup/side-by-side").then((m) => ({ default: m.MockupsTab })));
const LazyNoteTab = lazy(() => import("./note-tab").then((m) => ({ default: m.NoteTab })));
const LazyRunTab = lazy(() => import("../scheduled/run").then((m) => ({ default: m.RunTab })));
const LazyTerminalTab = lazy(() => import("../terminal/terminal").then((m) => ({ default: m.TerminalTab })));
import { CHAT, HOME, openFile, pageOf, replaceTab, revealOf, type Tab, TAB_KINDS, useFrontOwner, useInStrip, useTabs } from "./tab-store";

// Where an older build kept each project's account.
for (const key of Object.keys(localStorage)) if (key.startsWith("pullRequests.account.")) localStorage.removeItem(key);

/**
 * The New tab, under the browser's toolbar, whose address field has the keyboard and suggests the recent sites: one calm
 * centred column with the pinned sites' shortcuts, then the tiles for what else opens here [D361, D388].
 */
function NewTab({ owner, tab, active }: { owner: string; tab: Tab; active: boolean }) {
  const openUrl = (url: string) => replaceTab(owner, tab.id, "browser", url);
  const { data, pinSite, unpinSite } = useBrowserNewTab(owner, tab, active);
  return (
    <div data-slot="new-tab-page" className="@container w-full min-w-0 overflow-y-auto px-5 text-label text-foreground">
      <div className="mx-auto flex w-full max-w-reading flex-col gap-8 pt-12 pb-10 @new-tab:pt-20">
        <BrowserPins data={data} onOpen={openUrl} onPin={pinSite} onUnpin={unpinSite} />
        <OpenTiles owner={owner} tab={tab} />
      </div>
    </div>
  );
}

/** A checkout file, read by Rust [D1002]. */
function FileTab({ owner, tab, active }: { owner: string; tab: Tab; active: boolean }) {
  const path = tab.target ?? "";
  return <FileViewer owner={owner} chat={owner} mention={path} path={path} {...useFileRead(owner, path, active)} line={tab.line ?? null} reveal={revealOf(tab.id)} active={active} />;
}

/** The checkout's files: the one whose tab is in front lights up; a click opens one in the preview tab, a double click keeps it. */
function FilesTab({ owner, tab, active }: { owner: string; tab: Tab; active: boolean }) {
  const its = useTabs(owner);
  const front = its.tabs.find((tab) => tab.id === its.active && tab.kind === "file")?.target ?? null;
  if (!useInProject(owner)) return <EmptyState variant="centered" icon={TAB_KINDS.files.icon} title={TAB_KINDS.files.name} detail="This chat has no project" className="m-auto" />;
  const open = (path: string, keep: boolean) => {
    openFile(owner, path, { preview: !keep });
    if (keep) return;
    // The preview comes over the tree at once, so a double click's second press lands on it.
    const second = (event: MouseEvent) => {
      if (event.detail !== 2) return;
      event.preventDefault();
      openFile(owner, path, { preview: false });
    };
    addEventListener("mousedown", second, { capture: true, once: true });
  };
  return <FilesView owner={owner} tab={tab.id} active={active} shown={front} onOpen={open} />;
}

/** What a tab of a project's says on Home with none picked. */
const PICK: { [kind in Tab["kind"]]?: string } = { actions: "Pick a project to read its repository", files: "Pick a project to see its files", device: "Pick a project to open its simulators" };

/** Whether `owner` is in a project: Home's picked one, or the session's (kept while not known yet); a page never. */
export function useInProject(owner: string): boolean {
  const home = useHomeProject();
  const row = useSteadyRow(owner);
  const start = useStart(owner);
  return pageOf(owner) ? false : owner === HOME ? Boolean(home) : (row ?? start)?.project !== null;
}

/** Where each tab was left scrolled, by its scrollers' places in it, and which link had last opened it at a line. */
type Places = { reveal: number; at: Map<string, { top: number; left: number }> };
const places = new Map<string, Places>();
/** The tabs scrolled as plain pages. The others keep their own place: a web page's, a terminal's, a chat's. */
const PLAIN = new Set<Tab["kind"]>(["file", "review", "attachment", "note", "background", "actions", "files"]);
/** What it shows may still be read: it's put back in its place for this long, unless the user acts in it first. */
const PLACE_MS = 3000;

/** Drawn anew, as its session comes back or it's joined with its chat, the tab around this is scrolled where it was left. */
function KeepsPlace({ id, active }: { id: string; active: boolean }) {
  const mark = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const root = mark.current!.parentElement!;
    const was = places.get(id);
    const kept: Places = was?.reveal === revealOf(id) ? was : { reveal: revealOf(id), at: new Map() };
    places.set(id, kept);
    const wanted = new Map(kept.at);
    const pathOf = (element: Element) => {
      const steps: number[] = [];
      for (let each = element; each !== root; each = each.parentElement!) steps.unshift([...each.parentElement!.children].indexOf(each));
      return steps.join(" ");
    };
    const scrolled = ({ target }: Event) => {
      if (!(target instanceof Element)) return;
      const path = pathOf(target);
      if (wanted.has(path)) return;
      kept.reveal = revealOf(id);
      kept.at.set(path, { top: target.scrollTop, left: target.scrollLeft });
    };
    const until = performance.now() + PLACE_MS;
    let frame = 0;
    const back = () => {
      for (const [path, { top, left }] of wanted) {
        const element = path.split(" ").reduce<Element | undefined>((at, step) => at?.children[Number(step)], root);
        if (!element) continue;
        element.scrollTo({ top, left, behavior: "instant" });
        if (Math.abs(element.scrollTop - top) < 1) wanted.delete(path);
      }
      if (wanted.size && performance.now() < until) frame = requestAnimationFrame(back);
    };
    back();
    const stop = () => wanted.clear();
    const acts = ["wheel", "pointerdown", "keydown"];
    root.addEventListener("scroll", scrolled, true);
    for (const each of acts) root.addEventListener(each, stop, true);
    return () => {
      cancelAnimationFrame(frame);
      root.removeEventListener("scroll", scrolled, true);
      for (const each of acts) root.removeEventListener(each, stop, true);
    };
  }, [id, active]);
  return <span ref={mark} hidden />;
}

/** What tab `tab` of `owner` shows, under the strip or in its own part of a split (splits/panes.tsx). */
export function TabContent({ owner, tab, active }: { owner: string; tab: Tab; active: boolean }) {
  // Home's tabs read the picked project's repository until the first message makes its session [D279].
  const home = useHomeProject();
  const host = owner === HOME ? (home?.id ?? null) : null;
  return (
    <HostOf.Provider key={host} value={host}>
      <Suspense fallback={null}>
      {(owner === HOME || pageOf(owner)) && !host && PICK[tab.kind] ? (
        <EmptyState variant="centered" icon={TAB_KINDS[tab.kind].icon} title={TAB_KINDS[tab.kind].name} detail={PICK[tab.kind]} className="m-auto" />
      ) : tab.kind === "file" ? (
        <FileTab key={tab.target} owner={owner} tab={tab} active={active} />
      ) : tab.kind === "terminal" ? (
        <LazyTerminalTab owner={owner} tab={tab.id} active={active} />
      ) : tab.kind === "review" ? (
        <LazyReviewView owner={owner} target={tab.target} tab={tab.id} kept={tab.scope} active={active} />
      ) : tab.kind === "attachment" ? (
        <AttachmentTab key={tab.target?.split("/")[0]} owner={owner} id={tab.target?.split("/")[0] ?? ""} label={tab.target?.split("/")[1] ?? ""} active={active} />
      ) : tab.kind === "background" ? (
        <BackgroundHistory owner={owner} />
      ) : tab.kind === "actions" ? (
        <Actions owner={owner} />
      ) : tab.kind === "files" ? (
        <FilesTab owner={owner} tab={tab} active={active} />
      ) : tab.kind === "device" ? (
        <DevicesTab owner={owner} active={active} />
      ) : tab.kind === "note" ? (
        <LazyNoteTab key={tab.target} owner={owner} note={tab.target ?? ""} active={active} />
      ) : tab.kind === "run" ? (
        <LazyRunTab owner={owner} tab={tab} active={active} />
      ) : tab.kind === "browser" ? (
        <BrowserTab owner={owner} tab={tab} active={active} />
      ) : tab.kind === "workers" || tab.kind === "subagents" ? (
        <TeamTab owner={owner} kind={tab.kind} target={tab.target} />
      ) : tab.kind === "mockups" || tab.kind === "mockup" ? (
        <LazyMockupsTab session={owner} feature={tab.target !== undefined && tab.target !== "" ? Number(tab.target) : undefined} active={active} />
      ) : (
        // The New tab is the browser: Enter or a site turns it into the page, drawn anew [D508].
        <BrowserTab key="new" owner={owner} tab={tab} active={active} onNavigate={(url) => replaceTab(owner, tab.id, "browser", url)}>
          <NewTab owner={owner} tab={tab} active={active} />
        </BrowserTab>
      )}
      </Suspense>
      {PLAIN.has(tab.kind) && <KeepsPlace id={tab.id} active={active} />}
    </HostOf.Provider>
  );
}

/**
 * The page under the tab bar: the chat, which stays as it was (scrolled, its draft typed) under the open tabs, each
 * keeping its place too, with only the one in front showing.
 */
/** Claims the session's mounted chat body into a floating host (the Mockups minichat, or the one over a web page) and returns a release callback. */
export const ChatHost = createContext<((surface: HTMLElement) => () => void) | null>(null);

/** `box` goes into `target` as it stands, scrolled and with the keyboard, where both are on the page. */
export function moveInto(target: Element, box: HTMLElement): void {
  const move = (target as Element & { moveBefore?: (node: Node, child: Node | null) => void }).moveBefore;
  if (box.isConnected && move) {
    try {
      return move.call(target, box, null);
    } catch {}
  }
  target.append(box);
}

/** `shown`: a schedule's run's own, inside Scheduled's: whether it's in front, as only then its tabs draw. */
export function TabbedMain({ owner, shown, children }: { owner: string; shown?: boolean; children: ReactNode }) {
  const its = useInStrip(owner);
  const { tabs, active } = shown === false ? { tabs: [], active: "" } : its;
  // A run in front brings its own surface.
  const run = tabs.find((tab) => tab.id === active)?.kind === "run";
  // One of a split's: the split has the devices, for the session last used (splits/panes.tsx).
  const pane = use(PaneHere) !== undefined;
  // Alone, it gives half its room to a session dragged beside it, or one of its tabs.
  const held = aim.use();
  const gives = pane || shown !== undefined ? undefined : held?.spot.side;
  const land = gives && held?.whole ? blockRect(making(held.beside, held, held.spot), chatOf(held.id)) : undefined;
  const project = useInProject(owner);
  const front = useFrontOwner(owner);
  useSessionDevices(shown === undefined && !pane ? front : null);
  // One mounted chat body moved between the Chat tab and the Mockups minichat so draft, scroll and state survive.
  const [holder] = useState(() => Object.assign(document.createElement("div"), { className: "contents" }));
  const homeSlot = useRef<HTMLDivElement | null>(null);
  const floatSlot = useRef<HTMLElement | null>(null);
  const savedFocus = useRef<{ el: HTMLElement; start: number | null; end: number | null; caret: [Node, number, Node, number] | null } | null>(null);
  const lastActive = useRef(active);
  if (lastActive.current !== active) {
    lastActive.current = active;
    // Only this change's focus is given back, not one left tabs ago.
    savedFocus.current = null;
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && holder.contains(focused)) {
      const box = focused instanceof HTMLInputElement || focused instanceof HTMLTextAreaElement ? focused : null;
      // The composer's own caret is the window's selection, which goes back to its start when it's focused again.
      const at = box ? null : getSelection();
      const caret: [Node, number, Node, number] | null = at?.anchorNode && at.focusNode && focused.contains(at.anchorNode) && focused.contains(at.focusNode) ? [at.anchorNode, at.anchorOffset, at.focusNode, at.focusOffset] : null;
      savedFocus.current = { el: focused, start: box?.selectionStart ?? null, end: box?.selectionEnd ?? null, caret };
    }
  }
  const [hosted, setHosted] = useState(false);
  const attach = useCallback(
    (target: HTMLElement | null) => {
      if (!target || holder.parentElement === target) return;
      moveInto(target, holder);
      const restore = savedFocus.current;
      if (restore && holder.contains(restore.el) && !restore.el.closest("[inert]")) {
        savedFocus.current = null;
        restore.el.focus({ preventScroll: true });
        if ((restore.el instanceof HTMLInputElement || restore.el instanceof HTMLTextAreaElement) && restore.start !== null && restore.end !== null) {
          restore.el.setSelectionRange(restore.start, restore.end);
        }
        if (restore.caret) getSelection()?.setBaseAndExtent(...restore.caret);
      }
    },
    [holder],
  );
  const toHome = useCallback(
    (element: HTMLDivElement | null) => {
      homeSlot.current = element;
      if (element && !floatSlot.current) attach(element);
    },
    [attach],
  );
  const activeTabRef = useRef(tabs.find((tab) => tab.id === active));
  activeTabRef.current = tabs.find((tab) => tab.id === active);
  const claim = useCallback(
    (surface: HTMLElement) => {
      floatSlot.current = surface;
      attach(surface);
      setHosted(true);
      return () => {
        if (floatSlot.current !== surface) return;
        floatSlot.current = null;
        // Another minichat tab coming to front will claim directly via moveBefore in this commit; otherwise return to
        // Chat right now before React detaches a closed tab from the DOM (preserving moveBefore and scroll state).
        const nextKind = activeTabRef.current?.kind;
        if (nextKind === "mockups" || nextKind === "mockup") {
          queueMicrotask(() => {
            if (floatSlot.current !== null) return;
            attach(homeSlot.current);
            setHosted(false);
          });
          return;
        }
        attach(homeSlot.current);
        setHosted(false);
      };
    },
    [attach],
  );
  return (
    // One element either way, so a session that joins or leaves a split keeps all it holds.
    <div role={shown === undefined && !pane ? "main" : undefined} data-slot="tabbed-main" data-gives={gives} data-gives-room={land && (gives === "left" || gives === "right" ? land.w : land.h)} data-gives-part={(gives && !held?.whole) || undefined} className="relative flex min-h-0 flex-1">
      <ChatHost.Provider value={claim}>
        <div data-slot={run || shown === false ? undefined : "page-surface"} className={cx("relative flex min-h-0 min-w-0 flex-1", !run && "overflow-clip rounded-content-card bg-background page-surface-clip")}>
          <div inert={active !== CHAT} className={cx("flex min-h-0 min-w-0 flex-1", run ? "undrawn" : "space-tint")}>
            <SummarySlot owner={owner}>
              <div ref={toHome} className="contents" />
            </SummarySlot>
          </div>
          {tabs.map((tab) => (
            <div
              key={tab.id}
              role="tabpanel"
              aria-label={TAB_KINDS[tab.kind].name}
              inert={tab.id !== active}
              className={cx("absolute inset-0 flex flex-col", tab.id !== active ? "undrawn" : !run && "space-tint")}
            >
              <TabContent owner={owner} tab={tab} active={tab.id === active} />
            </div>
          ))}
        </div>
      </ChatHost.Provider>
      {!run && !pane && shown !== false && <ProjectWatch owner={owner} project={project} />}
      {/* Last, so its place above is on the page before it mounts: what it measures then is real, not zero. */}
      {createPortal(<BoardSession.Provider value={hosted ? owner : ""}>{children}</BoardSession.Provider>, holder)}
    </div>
  );
}
