import { useEffect, useLayoutEffect, useState, useSyncExternalStore } from "react";

import type { ModItem, ModsPageData } from "../../../shared/mods";
import { cx } from "../components/cx";
import { px, ResizeHandle } from "../components/resize-handle";
import { useSidebar } from "../components/sidebar";
import { useDaemon } from "../daemon";
import { DevicesPanel } from "../device/places";
import { useViews } from "../device/views";
import { FilesView, useFilesAhead } from "../files/views";
import { useStart } from "../home/start";
import { run } from "../onboarding/api";
import { useGitWatch } from "../panel/git";
import { CARDS, type PanelView, panelNow, type SideCard, setPanelDevice, setPanelOpen, setPanelSide, setPanelWidth, usePanelFromRust, usePanelMemory } from "../panel/memory";
import { useArchivedGitNotice } from "../panel/notice";
import { useProjects } from "../projects/projects";
import { matches } from "../shortcuts";
import { PlanCard, Summary } from "./summary-card";
import { HOME, openFile, own, useTabs, useTabsProject } from "./tab-store";

/*
 * The side (direction A): what you glance at, beside the main card as its own rounded cards, the same gap and radius,
 * on every tab of the session. The tab bar's capsule (toolbar.tsx) toggles its cards, the summary, plan and files, shown
 * together in that order, or gives it to the device alone till the device is off. Each chat has its own, open or not
 * (owner, 2026-12-07). Its start edge drags to resize it; dragged
 * below half its least width, it closes. Too narrow a window floats it over the main card as glass, only once asked.
 * ⌥⌘B shows or hides it, ⇧⌘E the files [D1284].
 */

let simulators: ModItem | undefined;
const heard = new Set<() => void>();
const hear = (listener: () => void) => (heard.add(listener), () => void heard.delete(listener));
const tell = () => heard.forEach((listener) => listener());
function readMods() {
  void run(["mods"]).then((page) => {
    simulators = (page as ModsPageData).installed.find((mod) => mod.id === "simulators");
    tell();
  }, () => {});
}

/** Whether Simulators is installed and on for `project`. */
function useSimulators(project: string | null | undefined): boolean {
  const mod = useSyncExternalStore(hear, () => simulators);
  return Boolean(project && mod?.installed && mod.on && ("all" in mod.scope || mod.scope.projects.includes(project)));
}

/** The views `owner` can show, in the capsule's order: the device where Simulators is installed and the chat is in a
 *  project, the summary once there's a session (none for New chat before its first message, nor an archived one), the
 *  plan where it has one, the files in a project, Home's its own folder. */
export function useSideViews(owner: string): PanelView[] {
  const home = useTabsProject();
  const projects = useProjects();
  const row = useDaemon().rows?.find((each) => each.id === owner);
  const starting = useStart(owner);
  const project = owner === HOME ? (projects?.some((each) => !each.pending && each.id === home) ? home : null) : (row ?? starting)?.project;
  const device = useSimulators(project);
  const session = owner !== HOME && !row?.archived;
  const plan = session && Boolean(row?.plan?.length);
  return [...(device ? (["device"] as const) : []), ...(session ? (["summary"] as const) : []), ...(plan ? (["plan"] as const) : []), ...(project ? (["files"] as const) : [])];
}

/** The window too narrow for the side beside the main card: it floats over it, shown only once asked in that layout. */
let narrow = false;
const floating = new Set<string>();
function setFloating(owner: string, on: boolean) {
  const key = own(owner);
  if (on === floating.has(key)) return;
  if (on) floating.add(key);
  else floating.delete(key);
  tell();
}

/** What `owner`'s side shows: the device alone, or the cards it can show of those on. */
type Shown = { device: boolean; cards: SideCard[] };

/** What `owner`'s side shows, if anything, and what it can show. */
export function useSide(owner: string) {
  const views = useSideViews(owner);
  const memory = usePanelMemory(owner);
  const over = useSyncExternalStore(hear, () => narrow);
  const asked = useSyncExternalStore(hear, () => floating.has(own(owner)));
  const open = memory.open && (!over || asked);
  const device = open && memory.device && views.includes("device");
  const cards = open && !device ? CARDS.filter((card) => memory.cards.includes(card) && views.includes(card)) : [];
  return { views, device, cards, shown: device || cards.length > 0, narrow: over, width: memory.width };
}

/** A capsule click. The device takes the side and gives it back. A card switches on or off; the last off closes the
 *  side, and one pressed under the device switches on with the rest. The summary's on or off is also the default for
 *  chats never toggled, kept across restarts [D134]. */
export function toggleSide(owner: string, view: PanelView, shown: Shown) {
  const { cards } = panelNow(owner);
  if (view === "device") {
    setPanelDevice(owner, !shown.device);
    setFloating(owner, !shown.device || shown.cards.length > 0 || cards.length > 0);
    return;
  }
  const off = !shown.device && shown.cards.includes(view);
  if (view === "summary") localStorage.setItem("summary-pinned", String(!off));
  const rest = shown.cards.filter((card) => card !== view);
  if (off) setPanelSide(owner, { cards: cards.filter((card) => card !== view), open: rest.length > 0 });
  else setPanelSide(owner, { cards: [...cards, view], device: false, open: true });
  setFloating(owner, !off || rest.length > 0);
}

/** ⌘K's and the app menu's Toggle summary [D133]: for the session in front, on any of its tabs. */
export function toggleSummary() {
  const { hash } = window.location;
  if (!hash.startsWith("#thread/")) return;
  const owner = decodeURIComponent(hash.slice("#thread/".length));
  const now = panelNow(owner);
  const open = now.open && (!narrow || floating.has(own(owner)));
  toggleSide(owner, "summary", { device: open && now.device, cards: open && !now.device ? now.cards : [] });
}
window.brigadier?.onMenu((command) => command === "toggle-summary" && toggleSummary());

/** Files lights up the file whose tab is in front; a click opens it in the preview tab, a double click keeps it. */
function Files({ owner }: { owner: string }) {
  const { tabs, active } = useTabs(owner);
  const front = tabs.find((tab) => tab.id === active && tab.kind === "file")?.target ?? null;
  return <FilesView owner={owner} shown={front} onOpen={(path, keep) => openFile(owner, path, { preview: !keep })} />;
}

/** The device expanded over the whole area right of the sidebar, the main card hidden (D51). */
export function useDevicesExpanded(owner: string): boolean {
  const { device } = useSide(owner);
  const { views } = useViews();
  return device && views.expanded;
}

/** Where the side mounts, beside the main card [D361, D410]. */
export function Side({ owner, project }: { owner: string; project: boolean }) {
  useArchivedGitNotice(owner);
  usePanelFromRust();
  useGitWatch(project ? owner : null);
  const { daemon } = useDaemon();
  // Simulators' install, read on connect, on focus and as Settings changes an extension.
  useEffect(() => {
    if (!daemon) return;
    readMods();
    addEventListener("focus", readMods);
    addEventListener("brigadier:voice-changed", readMods);
    return () => {
      removeEventListener("focus", readMods);
      removeEventListener("brigadier:voice-changed", readMods);
    };
  }, [daemon]);
  const { device, cards, shown: view, views, narrow: over } = useSide(owner);
  useFilesAhead(owner, !views.includes("files") || cards.includes("files"));
  const memory = usePanelMemory(owner);
  const expanded = useDevicesExpanded(owner);
  const [resizing, setResizing] = useState(false);
  const { open: sidebar } = useSidebar();

  // Narrow once the main card couldn't keep its least room beside the side's least width, read from where the sidebar
  // is going, not where its slide is, so the side moves with it from its first frame.
  useLayoutEffect(() => {
    const panel = document.querySelector<HTMLElement>('[data-sidebar="sidebar"]');
    const check = () => {
      const room = innerWidth - (sidebar && panel ? panel.offsetWidth : px("--spacing") * 2.5) - px("--spacing") * 2.5;
      const next = room < px("--spacing-sidebar-min") + px("--spacing-sidebar-thread-min") + px("--spacing") * 2.5;
      if (next === narrow) return;
      narrow = next;
      floating.clear();
      tell();
    };
    check();
    const observer = new ResizeObserver(check);
    observer.observe(document.documentElement);
    if (panel) observer.observe(panel);
    return () => observer.disconnect();
  }, [sidebar]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.repeat || event.defaultPrevented) return;
      if (matches(event, "right-panel")) {
        event.preventDefault();
        setFloating(owner, !view);
        // Back as it was left; nothing it can show of that, the summary.
        const now = panelNow(owner);
        const some = (now.device && views.includes("device")) || now.cards.some((card) => views.includes(card));
        if (view || some) setPanelOpen(owner, !view);
        else setPanelSide(owner, { open: true, cards: [...now.cards, "summary"] });
      } else if (matches(event, "show-files") && views.includes("files")) {
        event.preventDefault();
        toggleSide(owner, "files", { device, cards });
      } else if (event.key === "Escape" && over && view && !document.activeElement?.closest('[role="menu"], [role="dialog"], [role="alertdialog"], [role="listbox"]')) {
        setFloating(owner, false);
      }
    };
    addEventListener("keydown", onKeyDown);
    return () => removeEventListener("keydown", onKeyDown);
  }, [owner, view, device, cards, views, over]);

  // What it showed stays through its closing slide, then goes; the device's stays, paused, so its tabs keep their
  // titles and its views their last frame (D97).
  const now = device ? "device" : cards.join(" ") || null;
  const [last, setLast] = useState(now);
  if (now && now !== last) setLast(now);
  const shown = now ?? last;
  const showing = shown && shown !== "device" ? shown.split(" ") : [];
  const files = showing.includes("files");
  // Floating is glass over the main card, shown or gone at once; it stays so till the window widens. Otherwise the side
  // slides beside the main card, as the sidebar's fold makes or takes its room.
  const [floated, setFloated] = useState(false);
  if (over && view && !floated) setFloated(true);
  if (!over && floated) setFloated(false);
  const float = over && floated;
  // On the space's tint, as the thread beside it.
  const card = float ? "glass" : "bg-background space-tint";
  return (
    <aside
      id="right-panel-content"
      aria-label="Side"
      aria-hidden={!view || undefined}
      data-slot="side"
      data-width={memory.width ?? undefined}
      className={cx("right-panel-width-source flex min-h-0", float ? "absolute inset-y-2 end-2 z-30" : "relative", expanded ? "flex-1" : "shrink-0", float && !view && "hidden")}
    >
      <div
        inert={!view}
        data-resizing={resizing || float || undefined}
        onTransitionEnd={(event) => event.target === event.currentTarget && !view && last !== "device" && setLast(null)}
        className={cx("sidebar-motion flex h-full justify-end overflow-clip rounded-content-card", !float && !expanded && "side-gap-clip", expanded ? "w-full" : view ? "right-panel-width" : "w-0")}>
        {/* Held at the end, so it slides in from the window's edge and back out, its corners round all the way. */}
        <div className={cx(expanded ? "w-full" : "right-panel-width", "flex h-full min-h-0 shrink-0 flex-col gap-2.5", !float && !expanded && "ps-2.5")}>
          {shown === "device" && (
            <div className={cx("flex min-h-0 flex-1 flex-col overflow-clip rounded-content-card", card)}>
              <DevicesPanel active={device} owner={owner} />
            </div>
          )}
          {/* Stacked in order, the summary taking the room unless the files do; the plan at most half of it beside others. */}
          {views.includes("summary") && <Summary owner={owner} card={card} visible={showing.includes("summary")} className={files ? "max-h-1/2" : "flex-1"} />}
          {showing.includes("plan") && <PlanCard owner={owner} card={card} className={showing.length > 1 ? "max-h-1/2" : undefined} />}
          {files && (
            <div className={cx("flex min-h-0 flex-1 flex-col overflow-clip rounded-content-card", card)}>
              <Files key={owner} owner={owner} />
            </div>
          )}
        </div>
      </div>
      {view && !expanded && !float && (
        <ResizeHandle label="Resize the side" resizing={resizing} setResizing={setResizing} onWidth={setPanelWidth} onClose={() => setPanelOpen(owner, false)} />
      )}
    </aside>
  );
}
