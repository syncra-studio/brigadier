import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";

import { cx } from "../components/cx";
import { TooltipIconButton, type TooltipIconButtonProps } from "../components/icon-button";
import { ResizeHandle } from "../components/resize-handle";
import { TitlebarTips, Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip";
import { DevicesPanel } from "../device/places";
import { setExpanded, useViews } from "../device/views";
import { Expand, Folder, Phone, Sidebar } from "../icons";
import { useDaemon } from "../daemon";
import { FilesView, useFilesAhead } from "../files/views";
import { useStart } from "../home/start";
import { useGitWatch } from "../panel/git";
import { type PanelView, setPanelOpen, setPanelView, setPanelWidth, usePanelFromRust, usePanelMemory } from "../panel/memory";
import { useArchivedGitNotice } from "../panel/notice";
import { useProjects } from "../projects/projects";
import { keysOf, matches } from "../shortcuts";
import { HOME, openFile, own, useTabs, useTabsProject } from "./tab-store";

/*
 * The right panel [D410, D1014], Claude's side panel (mockup A): a column at the window's end, its full height as the
 * left sidebar's, holding Files [D1284] or the session's Devices (D1287), one at a time, picked by the tabs in its own
 * head beside the tab bar. It slides open and closed as the sidebar does, pushing the chat and the tab bar aside. Its
 * edge drags to resize it; dragged below half its least width, it closes. ⌥⌘B shows or hides it, ⇧⌘E Files [D1284].
 * Each chat has its own, open or not (owner, 2026-12-07): another chat shows its own at once, with no slide.
 */

/** Sessions and project chats have it; a chat in no project doesn't, before or after its first message [D1014, D1039, D421]. */
export function useHasPanel(owner: string): boolean {
  const home = useTabsProject();
  const projects = useProjects();
  const row = useDaemon().rows?.find((each) => each.id === owner);
  const starting = useStart(owner);
  if (owner === HOME) return Boolean(projects?.some((each) => !each.pending && each.id === home));
  // Hidden only once it's known to be in no project; an owner not listed yet keeps it, as the toolbar does.
  return (row ?? starting)?.project !== null;
}

/** The Devices panel expanded over the whole area right of the sidebar, the chat hidden (D51). */
export function useDevicesExpanded(owner: string): boolean {
  const memory = usePanelMemory(owner);
  const has = useHasPanel(owner);
  const { views } = useViews();
  return has && memory.open && memory.view === "device" && views.expanded;
}

/** How the tab bar meets the panel: none, open beside it (the bar ends at its edge), or expanded over the whole area. */
export function usePanelShown(owner: string): { shown: "open" | "expanded" | undefined; width: number | null } {
  const memory = usePanelMemory(owner);
  const has = useHasPanel(owner);
  const expanded = useDevicesExpanded(owner);
  return { shown: !has || !memory.open ? undefined : expanded ? "expanded" : "open", width: memory.width };
}

/** The toggle: the left sidebar's icon, mirrored [D40], at the row's end; the open panel's own in its head. */
export function PanelToggleButton({ open, ...props }: { open: boolean } & Omit<TooltipIconButtonProps, "tooltip">) {
  return (
    <TooltipIconButton look="bar" tooltip={open ? "Hide side panel" : "Show side panel"} shortcut={keysOf("right-panel")[0]} pressed={open} aria-controls="right-panel-content" {...props}>
      <Sidebar className="-scale-x-100" />
    </TooltipIconButton>
  );
}

/** ⇧⌘E on the view shown hides the panel; else the panel shows that one. */
const toggle = (owner: string, memory: { open: boolean; view: PanelView }, view: PanelView) =>
  memory.open && memory.view === view ? setPanelOpen(owner, false) : setPanelView(owner, view);

/** The toolbar's rightmost button while the panel is shut [D1014]: open, the panel's head holds it. */
export function RightPanelToggle({ owner, className }: { owner: string; className?: string | false }) {
  const memory = usePanelMemory(owner);
  const has = useHasPanel(owner);
  if (!has || memory.open) return null;
  return (
    <span className={cx("app-no-drag flex", className)}>
      <PanelToggleButton open={false} onClick={() => setPanelOpen(owner, true)} />
    </span>
  );
}

const TABS: { view: PanelView; name: string; icon: typeof Folder }[] = [
  { view: "files", name: "Files", icon: Folder },
  { view: "device", name: "Devices", icon: Phone },
];

/** The panel's head, beside the tab bar: its tabs, Expand (Devices only, D51) and the toggle where the shut panel's was. */
function PanelHead({ owner, view, expanded, switched }: { owner: string; view: PanelView; expanded: boolean; switched: boolean }) {
  const list = useRef<HTMLDivElement>(null);
  const iconsOnly = useIconsOnly(list);
  return (
    <header data-expanded={expanded || undefined} className="right-panel-head app-drag flex h-tab-bar shrink-0 items-center gap-1 ps-2">
      <TitlebarTips>
        {/* Past icons alone (min-w-9, the icon and its padding) the list clips, so an icon showing is its own tab's. */}
        <div ref={list} role="tablist" aria-label="Side panel tabs" className="app-no-drag flex min-w-0 items-center gap-0.5 overflow-clip">
          {TABS.map((tab) => (
            <Tooltip key={tab.view} disabled={!iconsOnly}>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    role="tab"
                    aria-label={tab.name}
                    aria-selected={view === tab.view}
                    onClick={() => setPanelView(owner, tab.view)}
                    className={cx(
                      "flex h-8 min-w-9 cursor-pointer items-center gap-1.5 rounded-session-tab px-2.5 text-sm focus-visible:focus-ring",
                      !switched && "transition-colors",
                      view === tab.view ? "bg-fill text-foreground" : "text-muted-foreground hover:bg-fill-subtle hover:text-foreground",
                    )}
                  >
                    <tab.icon className="size-icon-md shrink-0" />
                    <span className={iconsOnly ? "sr-only" : "truncate"}>{tab.name}</span>
                  </button>
                }
              />
              <TooltipContent side="bottom">{tab.name}</TooltipContent>
            </Tooltip>
          ))}
        </div>
      </TitlebarTips>
      <span className="flex-1" />
      <span className="app-no-drag flex gap-1">
        <TitlebarTips>
          {view === "device" && (
            <TooltipIconButton look="bar" tooltip={expanded ? "Collapse" : "Expand"} pressed={expanded} onClick={() => setExpanded(!expanded)}>
              <Expand />
            </TooltipIconButton>
          )}
          <PanelToggleButton open onClick={() => setPanelOpen(owner, false)} />
        </TitlebarTips>
      </span>
    </header>
  );
}


/**
 * Whether the tabs' whole names don't fit, Windows' caption buttons beside them or the panel narrow: then each shows its
 * icon alone, its name its tip, never a cut name. The list's room is its width and the spacer's after it, whichever way
 * the tabs show, so the answer never flips by itself.
 */
function useIconsOnly(list: RefObject<HTMLDivElement | null>): boolean {
  const [only, setOnly] = useState(false);
  useLayoutEffect(() => {
    const el = list.current!;
    const spacer = el.nextElementSibling as HTMLElement;
    const fit = () => {
      const tabs = [...el.children] as HTMLElement[];
      // A name's scrollWidth is its whole width, cut (truncate) or hidden (sr-only).
      const need = tabs.reduce((sum, tab) => {
        const style = getComputedStyle(tab);
        const width = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight) + parseFloat(style.columnGap);
        return sum + width + tab.firstElementChild!.getBoundingClientRect().width + tab.lastElementChild!.scrollWidth;
      }, parseFloat(getComputedStyle(el).columnGap) * (tabs.length - 1));
      setOnly(el.offsetWidth + spacer.offsetWidth < Math.ceil(need));
    };
    const observer = new ResizeObserver(fit);
    // The head's room changes with the panel's width and the caption's inset, the buttons' with Expand.
    observer.observe(el.parentElement!);
    observer.observe(spacer.nextElementSibling!);
    return () => observer.disconnect();
  }, [list]);
  return only;
}

/** Files lights up the file whose tab is in front; a click opens it in the preview tab, a double click keeps it. */
function Files({ owner }: { owner: string }) {
  const { tabs, active } = useTabs(owner);
  const front = tabs.find((tab) => tab.id === active && tab.kind === "file")?.target ?? null;
  return <FilesView owner={owner} shown={front} onOpen={(path, keep) => openFile(owner, path, { preview: !keep })} />;
}

/** Where the right panel mounts, below the tab bar and beside the chat [D361, D410]. */
export function RightPanelSlot({ owner }: { owner: string }) {
  useArchivedGitNotice(owner);
  const has = useHasPanel(owner);
  const memory = usePanelMemory(owner);
  const open = has && memory.open;
  usePanelFromRust();
  useGitWatch(has ? owner : null);
  useFilesAhead(owner, !has || open);
  const expanded = useDevicesExpanded(owner);
  const [resizing, setResizing] = useState(false);
  // Its contents stay through the closing slide, then go, so a closed panel reads nothing. Devices stays, paused, so
  // its tabs keep their titles and its views their last frame when it opens again (D97).
  const [shown, setShown] = useState(open);
  // Another chat, or Rust's first word since launch: its own panel at once, no slide, nothing of the last one's kept.
  const key = memory.known ? own(owner) : "";
  const [settled, setSettled] = useState(key);
  const switched = settled !== key;
  if (switched && shown !== open) setShown(open);
  // Its slide comes back once a frame has drawn it in place.
  useEffect(() => {
    if (!switched) return;
    let frame = requestAnimationFrame(() => (frame = requestAnimationFrame(() => setSettled(key))));
    return () => cancelAnimationFrame(frame);
  }, [switched, key]);
  if (open && !shown) setShown(true);
  useEffect(() => {
    if (!open && shown && matchMedia("(prefers-reduced-motion: reduce)").matches) setShown(false);
  }, [open, shown]);

  useEffect(() => {
    if (!has) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.repeat || event.defaultPrevented) return;
      const files = matches(event, "show-files");
      if (!files && !matches(event, "right-panel")) return;
      event.preventDefault();
      if (files) toggle(owner, memory, "files");
      else setPanelOpen(owner, !memory.open);
    };
    addEventListener("keydown", onKeyDown);
    return () => removeEventListener("keydown", onKeyDown);
  }, [has, memory, owner]);

  if (!has) return null;
  const name = memory.view === "device" ? "Devices" : "Files";
  return (
    <aside
      aria-label={name}
      data-slot="right-panel"
      data-state={open ? "expanded" : "collapsed"}
      data-width={memory.width ?? undefined}
      className={cx("right-panel-width-source start-hairline relative -mt-tab-bar flex min-h-0", expanded ? "flex-1" : "shrink-0", !switched && "before:transition-opacity before:duration-300 before:ease-sidebar motion-reduce:before:transition-none", !open && "before:opacity-0")}
    >
      <div
        inert={!open}
        data-resizing={resizing || switched || undefined}
        onTransitionEnd={(event) => event.target === event.currentTarget && !open && setShown(false)}
        className={cx("sidebar-motion h-full overflow-clip", expanded ? "w-full" : open ? "right-panel-width" : "w-0")}
      >
        <div className={cx(expanded ? "w-full" : "right-panel-width", "flex h-full min-h-0 flex-col")}>
          <PanelHead owner={owner} view={memory.view} expanded={expanded} switched={switched} />
          <div id="right-panel-content" className={cx("flex min-h-0 flex-1 flex-col overflow-clip border-t border-divider", expanded ? "rounded-t-content-card" : "rounded-se-content-card")}>
            {memory.view === "device" ? <DevicesPanel active={open} owner={owner} /> : shown && <Files key={owner} owner={owner} />}
          </div>
        </div>
      </div>
      {open && !expanded && (
        <ResizeHandle label={`Resize ${name}`} resizing={resizing} setResizing={setResizing} onWidth={setPanelWidth} onClose={() => setPanelOpen(owner, false)} />
      )}
    </aside>
  );
}
