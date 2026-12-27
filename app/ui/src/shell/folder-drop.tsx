import { useEffect, useSyncExternalStore } from "react";

import { FolderPlus } from "../icons";
import { openFolders } from "../projects/adding";

/**
 * Where a drop isn't a project's: the composer, the thread and a device's view, whose drops are their own [D2004, D2018],
 * and a web page, with the browser around it.
 */
const BY_PAGE = "[data-pane=browser][data-page]";
const OWN_DROP = `[data-slot=composer], [data-drop=attach], [data-drop=device], #brigadier-tab-layer, ${BY_PAGE}`;

const carriesFiles = (event: DragEvent) => event.dataTransfer?.types.includes("Files") === true;
const elsewhere = (event: DragEvent) => !(event.target instanceof Element && event.target.closest(OWN_DROP));

/*
 * What a drag of files is over now, null once it's off the window or done. Read in the capture phase, so a drop zone's
 * stopPropagation can't hide it, and cleared on every way a drag ends, some of which Chromium never reports as a leave:
 * each drop veil follows it and none is left stuck.
 */
let under: Element | null = null;
const watchers = new Set<() => void>();
const put = (next: Element | null) => {
  if (next === under) return;
  under = next;
  watchers.forEach((watcher) => watcher());
};
const watch = (watcher: () => void) => {
  watchers.add(watcher);
  return () => void watchers.delete(watcher);
};
const done = () => put(null);
// A drop zone by its own element, which stays while its overlay replaces what was under the drag.
window.addEventListener("dragover", (event) => put(carriesFiles(event) && event.target instanceof Element ? (event.target.closest(OWN_DROP) ?? event.target) : null), true);
window.addEventListener("dragleave", (event) => event.relatedTarget === null && done(), true);
for (const end of ["drop", "dragend", "blur", "mousemove", "mousedown", "keydown"]) window.addEventListener(end, done, true);

/** Whether files are dragged over `zone` now (a selector, or the element its ref holds). */
export function useFilesOver(zone: string | { current: Element | null }): boolean {
  return useSyncExternalStore(watch, () => under !== null && (typeof zone === "string" ? under.closest(zone) !== null : zone.current?.contains(under) === true));
}

/**
 * Folders dropped anywhere on the window but the composer become projects, through the path ⇧⌘O takes: a repository is
 * added, a known project opens, and any other folder opens Add project [D165, D2018, D2022]. While something is dragged
 * over the window, the old app's veil says so.
 */
export function FolderDrop() {
  const over = useSyncExternalStore(watch, () => under !== null && under.closest(OWN_DROP) === null);
  useEffect(() => {
    const hover = (event: DragEvent) => {
      // A file that just misses its page does nothing.
      if (carriesFiles(event) && !event.defaultPrevented && event.target instanceof Element && event.target.closest(BY_PAGE)) {
        event.preventDefault();
        event.dataTransfer!.dropEffect = "none";
      }
      if (!carriesFiles(event) || !elsewhere(event)) return;
      event.preventDefault();
      event.dataTransfer!.dropEffect = "copy";
    };
    const drop = (event: DragEvent) => {
      if (!carriesFiles(event) || !elsewhere(event)) return;
      event.preventDefault();
      const paths = [...event.dataTransfer!.files].map((file) => window.brigadier?.pathForFile(file) ?? "").filter(Boolean);
      if (paths.length > 0) void openFolders(paths);
    };
    window.addEventListener("dragover", hover);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragover", hover);
      window.removeEventListener("drop", drop);
    };
  }, []);

  if (!over) return null;
  return (
    <div aria-hidden className="pointer-events-none fixed inset-0 z-popup flex items-center justify-center bg-drop-veil p-6 backdrop-blur-sm">
      <div className="flex size-full flex-col items-center justify-center gap-3 rounded-surface border-2 border-dashed border-drop-edge text-center">
        <FolderPlus className="size-10 text-muted-foreground" />
        <p className="text-lg font-medium">Drop folders to add them as projects</p>
        <p className="text-sm text-muted-foreground">A repository is added right away. A folder that's already a project opens.</p>
      </div>
    </div>
  );
}
