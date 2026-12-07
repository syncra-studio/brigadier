import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { cx } from "../components/cx";
import { TooltipIconButton, type TooltipIconButtonProps } from "../components/icon-button";
import { ResizeHandle } from "../components/resize-handle";
import { DevicesPanel } from "../device/places";
import { useViews } from "../device/views";
import { Phone, Sidebar } from "../icons";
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
 * The right panel [D410, D1014], as the old app's (WorkspacePane): a column at the window's end holding Files [D1284]
 * or the session's Device (D1287), one at a time, sliding open and closed as the sidebar does and pushing the chat
 * aside. Its edge drags to resize it; dragged below half its least width, it closes. ⌥⌘B and ⇧⌘E show or hide Files [D1284].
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

/** The toggle as drawn: 32 round at the row's end, pressed while open [D40]. */
export function PanelToggleButton({ open, ...props }: { open: boolean } & Omit<TooltipIconButtonProps, "tooltip">) {
  return (
    <TooltipIconButton look="round" tooltip="Files" shortcut={keysOf("show-files")[0]} pressed={open} aria-controls="right-panel-content" {...props}>
      {/* The sidebar's icon, mirrored [D40]. */}
      <Sidebar className="-scale-x-100" />
    </TooltipIconButton>
  );
}

/** A click on the view shown hides the panel; on the other, the panel shows that one. */
const toggle = (owner: string, memory: { open: boolean; view: PanelView }, view: PanelView) =>
  memory.open && memory.view === view ? setPanelOpen(owner, false) : setPanelView(owner, view);

/** The toolbar's rightmost buttons [D1014]: Device, then Files, each pressed while the panel shows it. */
export function RightPanelToggle({ owner, className }: { owner: string; className?: string | false }) {
  const memory = usePanelMemory(owner);
  const has = useHasPanel(owner);
  if (!has) return null;
  return (
    <span className={cx("app-no-drag flex gap-1", className)}>
      <TooltipIconButton look="round" tooltip="Devices" pressed={memory.open && memory.view === "device"} aria-controls="right-panel-content" onClick={() => toggle(owner, memory, "device")}>
        <Phone />
      </TooltipIconButton>
      <PanelToggleButton open={memory.open && memory.view === "files"} onClick={() => toggle(owner, memory, "files")} />
    </span>
  );
}

/** Both Files shortcuts show or hide Files [D1284]. */
function panelKey(event: KeyboardEvent): boolean {
  return !event.repeat && (matches(event, "right-panel") || matches(event, "show-files"));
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
  const last = useRef(key);
  const switched = last.current !== key;
  if (switched && shown !== open) setShown(open);
  const motion = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    // Its new width taken now, while its slide is off, so turning it back on slides nothing.
    if (switched) motion.current?.getBoundingClientRect();
    last.current = key;
  });
  if (open && !shown) setShown(true);
  useEffect(() => {
    if (!open && shown && matchMedia("(prefers-reduced-motion: reduce)").matches) setShown(false);
  }, [open, shown]);

  useEffect(() => {
    if (!has) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!panelKey(event) || event.defaultPrevented) return;
      event.preventDefault();
      toggle(owner, memory, "files");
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
      className={cx("right-panel-width-source start-hairline relative flex h-full min-h-0", expanded ? "flex-1" : "shrink-0", !switched && "before:transition-opacity before:duration-300 before:ease-sidebar motion-reduce:before:transition-none", !open && "before:opacity-0")}
    >
      <div
        ref={motion}
        inert={!open}
        data-resizing={resizing || switched || undefined}
        onTransitionEnd={(event) => event.target === event.currentTarget && !open && setShown(false)}
        className={cx("sidebar-motion h-full overflow-clip", expanded ? "w-full" : open ? "right-panel-width" : "w-0")}
      >
        <div className={cx(expanded ? "w-full" : "right-panel-width", "flex h-full min-h-0 flex-col")}>
          <div id="right-panel-content" className="flex min-h-0 flex-1 flex-col">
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
