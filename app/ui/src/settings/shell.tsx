import { useEffect, useRef, useState } from "react";

import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "../components/context-menu";
import { Sheet } from "../components/dialog";
import { EmptyState } from "../components/empty-state";
import { NavBadge, NavList, NavRow, NavSection } from "../components/nav";
import { MagnifyingGlassSearch, XCircleFilled } from "../icons";
import { view } from "../daemon";
import { openFeedback } from "../feedback/state";
import { store } from "../onboarding/api";
import { prPageOf } from "../pull-requests/route";
import { notesPageOf } from "../notes/route";
import { scheduledPageOf } from "../scheduled/route";
import { matches } from "../shortcuts";
import { PinMenuItem } from "../sidebar/pin-menu";
import { usePinsFromRust } from "../sidebar/pin-store";
import { setClearingBrowsingData, setImportingBrowserData, setVaultModal, type VaultModal } from "./browser-parts";
import { SETTINGS_GROUPS, SETTINGS_PAGES, type SettingsPageId, type SettingsSearchResult, searchSettings, settingsPage } from "./pages";
import { openExtensionsSheet, sheet } from "./plugins-nav";
import { Visits } from "./visits";

/*
 * Settings, a large glass sheet over whatever is open, as Extensions (owner, 2026-12-15): its nav at the left (a search
 * over every row, then the pages in their groups), the page at the right. A link to a page is `#settings/<page>`,
 * `#settings/providers/<agent>` for an agent's; the app's own place under it never changes.
 * The Library shows the same nav and page in its own pane, at its own page, which a link from elsewhere never turns.
 */

const PREFIX = "#settings/";
export const settingsPageOf = (hash: string): string | null => (hash.startsWith(PREFIX) ? hash.slice(PREFIX.length) : hash === "#settings" ? "general" : null);

/** Settings: open, and the route after `#settings/` it shows. */
const dialog = store<{ open: boolean; route: string }>({ open: false, route: "general" });
export const settingsOpen = (): boolean => dialog.get().open;
/** Out of the way of something the app itself is to show (a chat, the tour, the feedback bar). */
export const closeSettings = (): void => dialog.set({ ...dialog.get(), open: false });

/** The page the Library's Settings is on, apart from the sheet's, kept across launches. */
const LIBRARY_KEY = "library.settings";
const libraryRoute = store(localStorage.getItem(LIBRARY_KEY) ?? "general");
export const setLibrarySettings = (route: string): void => {
  localStorage.setItem(LIBRARY_KEY, route);
  libraryRoute.set(route);
};
// While something in the Library's Settings is being clicked or entered, its menus too, a page opened is the Library's.
let inLibrary = false;
const actInLibrary = () => {
  inLibrary = true;
  setTimeout(() => (inLibrary = false));
};

// A device's own window has neither this sheet nor Extensions': it asks the main window for them.
const deviceWindow = new URLSearchParams(location.search).has("device");

// The app's place: the last chat or New chat, neither Pull Requests nor Notes [D296].
const inApp = (hash: string) => prPageOf(hash) === null && notesPageOf(hash) === null && scheduledPageOf(hash) === null && settingsPageOf(hash) === null;
let app = inApp(window.location.hash) ? window.location.hash : "";
window.addEventListener("hashchange", () => {
  if (inApp(window.location.hash)) app = window.location.hash;
});

// What opens over a page when asked: Browser's or the Vault's dialog.
const over: Record<string, (view: string) => void> = {
  browser: (view) => (view === "clear" ? setClearingBrowsingData : setImportingBrowserData)(true),
  vault: (view) => setVaultModal(view as VaultModal),
};

// Extensions' old Settings pages, now the sheet's.
const MODS: Record<string, string> = { computerUse: "mod:computer-use", simulators: "mod:simulators", connections: "mod:connections" };

/**
 * Settings at `route`, with `view` over it, or Extensions' sheet for `plugins`, one in the other's place: here, or in the
 * front main window from a device's window, or with `forward`.
 */
export function openSettingsRoute(route: string, row?: string, view?: string, forward = false): void {
  if (MODS[route]) route = `plugins/${encodeURIComponent(MODS[route])}`;
  // Import is a dialog over Browser, never a place Back returns to.
  if (route === "browser/import" || route === "browserImport") [route, view] = ["browser", "import"];
  if (deviceWindow || forward) return toApp("settings", route, row ?? "", view ?? "");
  if (route.split("/")[0] === "plugins") {
    closeSettings();
    return openExtensionsSheet(route, view);
  }
  if (sheet.get().open) sheet.set({ ...sheet.get(), open: false });
  if (view) over[route.split("/")[0]!]?.(view);
  if (inLibrary) setLibrarySettings(route);
  else dialog.set({ open: true, route });
  if (row) reveal(row);
}

/** Opens a page (or a detail sub-page), and brings the row labelled `row` into view once it shows. */
export function openSettings(page: SettingsPageId = "general", row?: string, detail?: string): void {
  openSettingsRoute(detail ? `${page}/${encodeURIComponent(detail)}` : page, row);
}

/** From a device's window, something the app does: the main window comes forward and does it (listenToSettingsKeys). */
export const toApp = (command: "settings" | "feedback", ...args: string[]) => window.brigadier?.toMain(command, args);

/** The app's place under the Pull Requests and Notes sheet: the chat or New chat it was opened over; New chat once that chat is gone. */
export function appPlace(): string {
  const id = app.startsWith("#thread/") ? decodeURIComponent(app.slice("#thread/".length)) : null;
  return id === null || view.rows?.some((row) => row.id === id) ? app : "";
}

/**
 * ⌘, opens Settings and ⌘/ its Keyboard shortcuts [D2013, D2022], here too, as the menu's key may not reach it, and a
 * `#settings` link its page. The main window does what the menu and other windows ask of the app. Call once.
 */
export function listenToSettingsKeys(): void {
  addEventListener("keydown", (event) => {
    const page = event.defaultPrevented ? null : matches(event, "settings") ? "general" : matches(event, "shortcuts") ? "shortcuts" : null;
    if (!page) return;
    event.preventDefault();
    openSettings(page);
  });
  document.addEventListener("click", (event) => {
    const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a[href]") : null;
    const route = link && !event.defaultPrevented && event.button === 0 ? settingsPageOf(link.getAttribute("href") ?? "") : null;
    if (route === null) return;
    event.preventDefault();
    openSettingsRoute(route);
  });
  window.brigadier?.onMenu((command, args) => {
    if (command === "settings" && args?.[0] !== undefined) openSettingsRoute(args[0], args[1] || undefined, args[2] || undefined);
    else if (command === "feedback") void openFeedback(args?.[0]);
  });
}

// A row by its label (a kit SettingsRow's label, or a section's `data-setting`), found once its page has drawn it.
const FIND_FRAMES = 60;
let revealing = 0;
function reveal(label: string): void {
  const asked = ++revealing;
  const library = inLibrary;
  const here = (row: Element) => (row.closest("[data-library-settings]") !== null) === library;
  let frames = 0;
  const find = () => {
    if (asked !== revealing) return;
    const target =
      [...document.querySelectorAll<HTMLElement>(`[data-setting="${CSS.escape(label)}"]`)].find(here) ??
      [...document.querySelectorAll<HTMLElement>('[data-slot="settings-row"]')].find((row) => here(row) && row.querySelector(".text-label")?.textContent?.trim() === label);
    if (target) target.scrollIntoView({ block: "center" });
    else if (++frames < FIND_FRAMES) requestAnimationFrame(find);
  };
  requestAnimationFrame(find);
}

const openResult = ({ page, row }: SettingsSearchResult) => openSettings(page.id, row?.label, row?.detail);

/** Settings' nav: its title, Back and Forward, the search, then the pages; typing lists the rows found. */
export function SettingsNav({ current }: { current: string }) {
  usePinsFromRust();
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const field = useRef<HTMLInputElement>(null);
  const results = query.trim() ? searchSettings(query) : null;
  const search = (value: string) => {
    setQuery(value);
    setActive(0);
  };
  return (
    <>
      <div className="flex shrink-0 items-center justify-between ps-2">
        <h2 className="text-nav-title font-semibold">Settings</h2>
        <Visits here={current} go={(route) => openSettingsRoute(route)} />
      </div>
      <div className="flex shrink-0">
        <label data-slot="settings-search" className="flex h-nav-search min-w-0 flex-1 items-center gap-2 rounded-capsule border border-fill-active bg-fill px-3 has-focus-visible:focus-ring">
          <MagnifyingGlassSearch aria-hidden className="size-icon-md shrink-0 text-quiet-foreground" />
          <input
            ref={field}
            aria-label="Search settings"
            placeholder="Search"
            value={query}
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            className="min-w-0 flex-1 cursor-text bg-transparent text-sm outline-none placeholder:text-faint-foreground"
            onChange={(event) => search(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape" && query) {
                event.stopPropagation();
                search("");
                return;
              }
              if (!results?.length) return;
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault();
                const step = event.key === "ArrowDown" ? 1 : -1;
                setActive((index) => (index + step + results.length) % results.length);
              }
              const chosen = results[active];
              if (event.key === "Enter" && chosen) openResult(chosen);
            }}
          />
          {query && (
            <button
              type="button"
              aria-label="Clear search"
              className="flex shrink-0 cursor-pointer items-center rounded-capsule text-faint-foreground hover:text-foreground focus-visible:focus-ring"
              onClick={() => {
                search("");
                requestAnimationFrame(() => field.current?.focus());
              }}
            >
              <XCircleFilled className="size-icon-sm" />
            </button>
          )}
        </label>
      </div>
      {/* The scrollbar keeps its room, as the sessions' list's. */}
      <div className="scroll-edge-fade edge-fade-settings-nav scroll-gutter flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto pt-1 pb-2">
        {results ? (
          results.length === 0 ? (
            <EmptyState title="No settings match." />
          ) : (
            <NavList>
              {results.map((result, index) => (
                  <li key={`${result.page.id}:${result.row?.label ?? ""}`}>
                    <NavRow data-active={index === active || undefined} className="items-start py-2.5" onMouseEnter={() => setActive(index)} onClick={() => openResult(result)}>
                      <NavBadge icon={result.page.icon} tone={result.page.tone} className="mt-0.5" />
                      <span className="flex min-w-0 flex-col">
                        <span className="truncate">{result.row?.label ?? result.page.label}</span>
                        {result.row && (
                          <span className="truncate text-xs text-faint-foreground">
                            {result.page.label}
                            {result.row.section ? ` › ${result.row.section}` : ""}
                          </span>
                        )}
                      </span>
                    </NavRow>
                  </li>
              ))}
            </NavList>
          )
        ) : (
          SETTINGS_GROUPS.map((group) => (
            <NavSection key={group} title={group === "top" ? undefined : group}>
              <NavList>
                {SETTINGS_PAGES.filter((page) => page.group === group).map((page) => (
                    <ContextMenu key={page.id}>
                      <ContextMenuTrigger render={<li />}>
                        <NavRow aria-current={page.id === settingsPage(current).id ? "page" : undefined} onClick={() => openSettings(page.id)}>
                          <NavBadge icon={page.icon} tone={page.tone} />
                          <span className="truncate">{page.label}</span>
                        </NavRow>
                      </ContextMenuTrigger>
                      <ContextMenuContent>
                        {/* Usage is an app page's pin already. */}
                        <PinMenuItem place={page.id === "usage" ? { kind: "page", page: "usage" } : { kind: "settings", route: page.id, label: page.label }} />
                      </ContextMenuContent>
                    </ContextMenu>
                ))}
              </NavList>
            </NavSection>
          ))
        )}
      </div>
    </>
  );
}

/** The page beside the nav. */
export function SettingsView({ page }: { page: string }) {
  const Page = settingsPage(page).component;
  const raw = page.split("/")[0];
  const detail =
    raw === "computerUse"
      ? "mod:computer-use"
      : raw === "simulators"
        ? "mod:simulators"
        : raw === "connections"
          ? "mod:connections"
          : page.split("/").slice(1).map(decodeURIComponent).join("/") || undefined;
  return (
    <main className="page-card flex-1">
      <Page key={page} detail={detail} />
    </main>
  );
}

/** Settings' sheet, mounted once beside the app. */
export function SettingsSheet() {
  const { open, route } = dialog.use();
  // Going elsewhere (the commander, a notice) leaves the sheet behind, as Extensions' does.
  useEffect(() => {
    addEventListener("hashchange", closeSettings);
    return () => removeEventListener("hashchange", closeSettings);
  }, []);
  return (
    <Sheet open={open} onClose={closeSettings} title="Settings">
      <div className="flex min-h-0 flex-1">
        <nav aria-label="Settings" className="page-card w-62 shrink-0 gap-2 px-2 pt-2 pb-3">
          <SettingsNav current={route} />
        </nav>
        <SettingsView page={route} />
      </div>
    </Sheet>
  );
}

/** Settings in the Library's pane: the same nav and page, in place. */
export function LibrarySettings() {
  const route = libraryRoute.use();
  const sheet = dialog.use();
  // One page is drawn once: Browser's and the Vault's dialogs would open twice.
  const under = sheet.open && settingsPage(sheet.route).id === settingsPage(route).id;
  return (
    <div
      data-library-settings
      className="app-no-drag library-sheet @container flex min-h-0 flex-1 gap-3 ps-3 py-2.5"
      onClickCapture={actInLibrary}
      onKeyDownCapture={(event) => event.key === "Enter" && actInLibrary()}
    >
      <nav aria-label="Settings" className="page-card shrink-0 gap-2 px-2 pt-2 pb-3">
        <SettingsNav current={route} />
      </nav>
      {under ? <main className="page-card flex-1" /> : <SettingsView page={route} />}
    </div>
  );
}
