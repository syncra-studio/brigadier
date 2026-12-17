import { type ComponentProps, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";

import { cx } from "../components/cx";
import { useSidebar } from "../components/sidebar";
import { Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip";
import { Archive, ArrowLeft, Desktop, Settings } from "../icons";
import { Grid, Stack } from "../icons/tab";
import { store } from "../onboarding/api";
import { LibrarySettings, setLibrarySettings } from "../settings/shell";
import { keysOf, matches } from "../shortcuts";
import { closesPlace } from "./in-place";
import { ArchivePane } from "./library-archive";
import { MacPane } from "./library-mac";
import { ProjectsPane } from "./library-projects";
import { SpacesPane } from "./library-spaces";
import { spring, SPRINGS } from "./motion";
import type { Space } from "./space";
import { UpdateChecks } from "./updates";
import type { SessionRow } from "./words";

/*
 * The Library, the app's control room: takes the window's edge with no row above it. Its rail, the traffic lights inside its
 * top, holds This Mac (usage, keep awake, updates), every space side by side, every project, and the Archive; at its foot,
 * apart, Settings, its whole page in place, then a left arrow back to the sidebar. Beside a hairline sits the bare pane on
 * the window's ground, ~336px for This Mac and Archive and wide for the rest.
 */

type Pane = "mac" | "spaces" | "projects" | "archive" | "settings";
const VALID_PANES: readonly Pane[] = ["mac", "spaces", "projects", "archive", "settings"];
const KEY = "library";

function readPane(): Pane {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "{}") as { pane?: unknown };
    return VALID_PANES.includes(saved.pane as Pane) ? (saved.pane as Pane) : "mac";
  } catch {
    return "mac";
  }
}

const shown = store<{ pane: Pane }>({ pane: readPane() });

/** Which Library part is showing in this window, kept in localStorage. */
export function useLibrary() {
  return shown.use();
}

/** Turns the Library to `pane`, whether it's open or not. */
export function showPane(pane: Pane) {
  localStorage.setItem(KEY, JSON.stringify({ pane }));
  shown.set({ pane });
}

/** The sidebar's Library icon and ⇧⌘L: the Library slides in over the sidebar, the sidebar shown. */
export function openLibrary({ open, setOpen, setLibrary }: ReturnType<typeof useSidebar>) {
  if (!open) setOpen(true);
  setLibrary(true);
}

/** Kept for swipe.ts; the edge-to-edge Library always shows its pane. */
export const untuckLibrary = () => {};

/** A foot button, the strip's size, with its tip; pressed, it gives a little (sidebar-foot-button). */
export function FootButton({ tip, shortcut, side = "top", className, ...props }: ComponentProps<"button"> & { tip: string; shortcut?: string; side?: "top" | "right" }) {
  return (
    <Tooltip>
      <TooltipTrigger render={<button type="button" aria-label={tip} className={cx("sidebar-foot-button", className)} {...props} />} />
      <TooltipContent side={side}>
        {tip}
        {shortcut && <span className="ms-2 text-faint-foreground">{shortcut}</span>}
      </TooltipContent>
    </Tooltip>
  );
}

const MAC = !window.brigadier || window.brigadier.platform === "darwin";
/** Its rail, which ⌘K lists too. */
export const PARTS: { pane: Pane; label: string; icon: ReactNode }[] = [
  { pane: "mac", label: MAC ? "This Mac" : "This PC", icon: <Desktop /> },
  { pane: "spaces", label: "Spaces", icon: <Grid /> },
  { pane: "projects", label: "Projects", icon: <Stack /> },
  { pane: "archive", label: "Archive", icon: <Archive /> },
];
const SETTINGS: (typeof PARTS)[number] = { pane: "settings", label: "Settings", icon: <Settings /> };

function Tile({ part, on }: { part: (typeof PARTS)[number]; on: boolean }) {
  return (
    <button type="button" aria-current={on ? "page" : undefined} className="app-no-drag library-tile" onClick={() => showPane(part.pane)}>
      {part.icon}
      {part.label}
    </button>
  );
}

/**
 * The Library's panes, mounted as it comes in (a swipe's too) and kept, hidden, while it's open, so a tile shows its pane
 * whole, read and scrolled where it was: the one showing at once, the rest once the Library has landed. All go once it
 * has slid shut.
 */
function KeptPanes<P extends string>({ panes, pane, children }: { panes: readonly P[]; pane: P; children: (each: P) => ReactNode }) {
  const { library, libraryShown } = useSidebar();
  const [held, setHeld] = useState(false);
  const [all, setAll] = useState(false);
  useEffect(() => {
    const landed = spring(SPRINGS.library).duration + 50;
    if (libraryShown) setHeld(true);
    const timer = setTimeout(() => (libraryShown ? setAll(true) : (setHeld(false), setAll(false))), landed);
    return () => clearTimeout(timer);
  }, [libraryShown]);
  // The pane showing takes the keys, so Esc reaches the Library. Projects' search keeps the focus it takes.
  const shown = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = shown.current;
    if (library && el && !el.contains(document.activeElement)) el.focus({ preventScroll: true });
  }, [library, pane]);
  // Another tile's pane comes in whole, at its width, with a quick fade; only the card's edge moves.
  const paneWas = useRef(pane);
  useLayoutEffect(() => {
    if (paneWas.current !== pane) shown.current?.animate({ opacity: [0, 1] }, spring(SPRINGS.quick));
    paneWas.current = pane;
  }, [pane]);
  if (!libraryShown && !held) return null;
  return panes.filter((each) => each === pane || all).map((each) => (
    <div key={each} ref={each === pane ? shown : undefined} tabIndex={-1} hidden={each !== pane} className="flex min-h-0 flex-1 flex-col outline-none">
      {children(each)}
    </div>
  ));
}

export function Library({ spaces, walled, space, active, offline, onOpen, onRename, onSpace }: {
  /** Every project with its chats, in the sidebar or not. */
  spaces: Space[];
  /** The user's spaces, each with its own projects and chats. */
  walled: Space[];
  /** The space showing. */
  space: string;
  active: string | null;
  offline: boolean;
  onOpen: (id: string) => void;
  onRename: (row: SessionRow) => void;
  onSpace: (id: string) => void;
}) {
  const sidebar = useSidebar();
  const { library, setLibrary } = sidebar;
  const { pane } = useLibrary();
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!matches(event, "library")) return;
      event.preventDefault();
      // Hidden with the sidebar, it comes back.
      if (library && sidebar.open) setLibrary(false);
      else openLibrary(sidebar);
    };
    addEventListener("keydown", onKeyDown);
    return () => removeEventListener("keydown", onKeyDown);
  }, [library, setLibrary, sidebar]);
  const close = () => setLibrary(false);
  // Going to a chat or a page, its own place even when no hash changes, leaves Settings behind, as its sheet does.
  const settled = library && pane === "settings";
  useEffect(() => {
    if (!settled) return;
    const leave = () => setLibrary(false);
    addEventListener("hashchange", leave);
    const unclose = closesPlace(leave);
    return () => (removeEventListener("hashchange", leave), unclose());
  }, [settled, setLibrary]);
  const openSettings = (route: string) => (setLibrarySettings(route), showPane("settings"));
  return (
    <div
      className="flex h-full pe-2.5"
      onKeyDown={(event) => event.key === "Escape" && !event.defaultPrevented && event.currentTarget.contains(event.target as Node) && close()}
    >
      <UpdateChecks />
      <nav aria-label="Library" className="app-drag library-rail flex shrink-0 flex-col items-center gap-3.5">
        {PARTS.map((each) => (
          <Tile key={each.pane} part={each} on={each.pane === pane} />
        ))}
        <span className="flex-1" />
        <Tile part={SETTINGS} on={pane === "settings"} />
        <div className="app-no-drag flex h-12.5 shrink-0 items-center">
          <FootButton tip="Back to the sidebar" shortcut={keysOf("library")[0]} onClick={close}>
            <ArrowLeft />
          </FootButton>
        </div>
      </nav>
      <section aria-label={[...PARTS, SETTINGS].find((each) => each.pane === pane)!.label} className="app-drag library-pane flex min-w-0 shrink-0 flex-col overflow-hidden">
        <KeptPanes panes={VALID_PANES} pane={pane}>
          {(each) =>
            each === "mac" ? (
              <MacPane onSettings={openSettings} />
            ) : each === "spaces" ? (
              <SpacesPane spaces={walled} current={space} active={active} offline={offline} onOpen={onOpen} onRename={onRename} onSpace={onSpace} onClose={close} />
            ) : each === "projects" ? (
              <ProjectsPane shown={each === pane} spaces={spaces} active={active} offline={offline} onOpen={onOpen} onRename={onRename} onSpace={onSpace} onClose={close} />
            ) : each === "archive" ? (
              <ArchivePane onClose={close} />
            ) : (
              // Only while it shows: hidden, it would hold its dialogs beside the sheet's.
              each === pane && <LibrarySettings />
            )
          }
        </KeptPanes>
      </section>
    </div>
  );
}
