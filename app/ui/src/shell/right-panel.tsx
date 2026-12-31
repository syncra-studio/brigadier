import { useEffect, useLayoutEffect, useState, useSyncExternalStore } from "react";

import type { ModItem, ModsPageData } from "../../../shared/mods";
import { cx } from "../components/cx";
import { px, ResizeHandle } from "../components/resize-handle";
import { TooltipIconButton } from "../components/icon-button";
import { useSidebar } from "../components/sidebar";
import { useDaemonStatus, useSteadyRow } from "../daemon";
import { DevicesPanel } from "../device/places";
import { keepUp, useViews, viewsOf } from "../device/views";
import { FilesView, useFilesAhead } from "../files/views";
import { useStart } from "../home/start";
import { run } from "../onboarding/api";
import { useGitWatch } from "../panel/git";
import { type PanelView, panelNow, setPanelDevice, setPanelOpen, setPanelSide, setPanelWidth, usePanelFromRust, usePanelMemory } from "../panel/memory";
import { useArchivedGitNotice } from "../panel/notice";
import { useProjects } from "../projects/projects";
import { X } from "../icons";
import { keysOf, matches } from "../shortcuts";
import { HOME, openFile, own, useTabs, useTabsProject } from "./tab-store";

/*
 * The side (direction A): what you glance at, beside the main card as its own rounded card, the same gap and radius,
 * on every tab of the session. The New tab's tiles (browser/new-tab.tsx) open the files, or give it to the device alone
 * till the device is off; its × closes it. Each chat has its own, open or not (owner, 2026-12-07). Its start edge drags to resize it; dragged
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
  return Boolean(project && mod?.installed && mod.on);
}

/** The views `owner` can show, in order: the device where Simulators is installed and the chat is in a
 *  project, the files in a project, Home's its own folder. */
function useSideViews(owner: string): PanelView[] {
  const home = useTabsProject();
  const projects = useProjects();
  const row = useSteadyRow(owner);
  const starting = useStart(owner);
  const project = owner === HOME ? (projects?.some((each) => !each.pending && each.id === home) ? home : null) : (row ?? starting)?.project;
  const device = useSimulators(project);
  return [...(device ? (["device"] as const) : []), ...(project ? (["files"] as const) : [])];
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

/** What `owner`'s side shows, the device alone or the files, if anything, and what it can show. */
export function useSide(owner: string) {
  const views = useSideViews(owner);
  const memory = usePanelMemory(owner);
  const over = useSyncExternalStore(hear, () => narrow);
  const asked = useSyncExternalStore(hear, () => floating.has(own(owner)));
  const open = memory.open && (!over || asked);
  const device = open && memory.device && views.includes("device");
  const files = open && !device && memory.files && views.includes("files");
  return { views, device, files, shown: device || files, narrow: over, width: memory.width };
}

/** The user opens the device's side: the view in front there is theirs. */
function keepFront(owner: string) {
  const front = viewsOf(owner).active;
  if (front) keepUp(front);
}

/** Shows or hides a view, given what shows now. The device takes the side and gives it back to the files if they were on. */
export function toggleSide(owner: string, view: PanelView, shown: { device: boolean; files: boolean }) {
  if (view === "device") {
    if (!shown.device) keepFront(owner);
    setPanelDevice(owner, !shown.device);
    setFloating(owner, !shown.device || panelNow(owner).files);
    return;
  }
  setPanelSide(owner, shown.files ? { files: false, open: false } : { files: true, device: false, open: true });
  setFloating(owner, !shown.files);
}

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
  const { daemon } = useDaemonStatus();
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
  const { device, files, shown: view, views, narrow: over } = useSide(owner);
  useFilesAhead(owner, !views.includes("files") || files);
  const memory = usePanelMemory(owner);
  const expanded = useDevicesExpanded(owner);
  const devices = useViews().views;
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
        // Back as it was left; nothing it can show of that, the files.
        const back = panelNow(owner).device && views.includes("device");
        if (!view && back) keepFront(owner);
        if (view || back) setPanelOpen(owner, !view);
        else if (views.includes("files")) setPanelSide(owner, { open: true, files: true });
      } else if (matches(event, "show-files") && views.includes("files")) {
        event.preventDefault();
        toggleSide(owner, "files", { device, files });
      } else if (event.key === "Escape" && over && view && !document.activeElement?.closest('[role="menu"], [role="dialog"], [role="alertdialog"], [role="listbox"]')) {
        setFloating(owner, false);
      }
    };
    addEventListener("keydown", onKeyDown);
    return () => removeEventListener("keydown", onKeyDown);
  }, [owner, view, device, files, views, over]);

  // What it showed stays through its closing slide, then goes; the device's stays, paused, so its tabs keep their
  // titles and its views their last frame (D97).
  const now = device ? "device" : files ? "files" : null;
  const [last, setLast] = useState(now);
  if (now && now !== last) setLast(now);
  const shown = now ?? last;
  // Floating is glass over the main card, shown or gone at once; it stays so till the window widens. Otherwise the side
  // slides beside the main card, as the sidebar's fold makes or takes its room.
  const [floated, setFloated] = useState(false);
  if (over && view && !floated) setFloated(true);
  if (!over && floated) setFloated(false);
  const float = over && floated;
  // On the space's tint, as the thread beside it.
  const card = float ? "glass" : "space-tint";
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
        className={cx("sidebar-motion flex h-full overflow-clip rounded-content-card", !float && !expanded && "side-gap-clip", expanded ? "w-full" : view ? "right-panel-width" : "w-0")}>
        {/* Held at the start, so it slides in from the window's edge and back out with the main card's edge, as the sidebar does. */}
        <div className={cx(expanded ? "w-full" : "right-panel-width", "relative flex h-full min-h-0 shrink-0 flex-col", !float && !expanded && "ps-2.5")}>
          {shown === "device" && (
            <div className={cx("flex min-h-0 flex-1 flex-col overflow-clip rounded-content-card", card)}>
              <DevicesPanel active={device} owner={owner} />
            </div>
          )}
          {shown === "files" && (
            <div className={cx("flex min-h-0 flex-1 flex-col overflow-clip rounded-content-card", card)}>
              <Files key={owner} owner={owner} />
            </div>
          )}
          {/* A device in it has its own Close, in its picker. */}
          {(shown === "files" || (shown === "device" && !devices.tabs.length)) && (
            <span className="absolute end-2.5 top-2.5">
              <TooltipIconButton look="bar" tooltip="Close side" shortcut={keysOf("right-panel")[0]} onClick={() => (setPanelOpen(owner, false), setFloating(owner, false))}>
                <X />
              </TooltipIconButton>
            </span>
          )}
        </div>
      </div>
      {view && !expanded && !float && (
        <ResizeHandle label="Resize the side" resizing={resizing} setResizing={setResizing} onWidth={setPanelWidth} onClose={() => setPanelOpen(owner, false)} />
      )}
    </aside>
  );
}
