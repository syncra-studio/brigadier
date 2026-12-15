import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import { readAccounts, useFreshAccounts } from "../accounts/api";
import { openProfile } from "../browser/imports";
import { reloadProfileTabs } from "../browser/profiles";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "../components/context-menu";
import { cx } from "../components/cx";
import { EmptyState } from "../components/empty-state";
import { showToast } from "../components/toast";
import { NavBadge, NavHeader, NavList, NavRow, NavSection } from "../components/nav";
import { MagnifyingGlassSearch, XCircleFilled } from "../icons";
import { useDaemon, view } from "../daemon";
import { openFeedback } from "../feedback/state";
import { errorText, loadProfile, replayIntro } from "../onboarding/api";
import { startTour } from "../onboarding/tour";
import { prPageOf } from "../pull-requests/route";
import { notesPageOf } from "../notes/route";
import { scheduledPageOf } from "../scheduled/route";
import { morningPageOf } from "../overnight/route";
import { matches } from "../shortcuts";
import { PinMenuItem } from "../sidebar/pin-menu";
import { usePinsFromRust } from "../sidebar/pin-store";
import { loadSettings } from "./api";
import { setClearingBrowsingData, setImportingBrowserData, setVaultModal, type VaultModal } from "./browser-parts";
import { SETTINGS_GROUPS, SETTINGS_PAGES, type SettingsPageId, type SettingsSearchResult, searchSettings, settingsPage } from "./pages";
import { openExtensionsSheet } from "./plugins-nav";
import { preloadRouting } from "./routing";

/*
 * Settings, in a window of its own as Arc's and Safari's (owner, 2026-12-12; main's settings-window.ts): its nav at
 * the left (a search over every row, then the pages in their groups), the page at the right. Its route is
 * `#settings/<page>`, `#settings/providers/<agent>` for an agent's page. The main window never shows it: what opens it
 * there asks main for that window, and what it does to the app goes back to the main window.
 */

const PREFIX = "#settings/";
export const settingsPageOf = (hash: string): string | null => (hash.startsWith(PREFIX) ? hash.slice(PREFIX.length) : hash === "#settings" ? "general" : null);

/** This page is the Settings window's. */
export const inSettingsWindow = new URLSearchParams(location.search).has("settings");
// A device's own window has no Extensions sheet: it asks the main window for it.
const sheetHere = !inSettingsWindow && !new URLSearchParams(location.search).has("device");

// The app's place: the last chat or New chat, neither Pull Requests nor Notes [D296].
const inApp = (hash: string) => prPageOf(hash) === null && notesPageOf(hash) === null && scheduledPageOf(hash) === null && morningPageOf(hash) === null;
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
 * Settings at `route`, with `view` over it: here in its own window, else that window, opened or brought forward.
 * Extensions (`plugins`) is the main window's sheet, brought forward from any other window, or with `forward`.
 */
export function openSettingsRoute(route: string, row?: string, view?: string, forward = false): void {
  if (MODS[route]) route = `plugins/${encodeURIComponent(MODS[route])}`;
  if (route.split("/")[0] === "plugins") return sheetHere && !forward ? openExtensionsSheet(route, view) : toApp("extensions", route, view ?? "");
  if (!inSettingsWindow) return window.brigadier?.openSettings({ route, row, view });
  if (view) over[route.split("/")[0]!]?.(view);
  window.location.hash = `${PREFIX}${route}`;
  if (row) reveal(row);
}

/** Opens a page (or a detail sub-page), and brings the row labelled `row` into view once it shows. */
export function openSettings(page: SettingsPageId = "general", row?: string, detail?: string): void {
  openSettingsRoute(detail ? `${page}/${encodeURIComponent(detail)}` : page, row);
}

/** From the Settings window, something the app does: the main window comes forward and does it (listenToSettingsKeys). */
export const toApp = (command: "go" | "tour" | "replay-intro" | "feedback" | "open-profile" | "reload-profile" | "extensions", ...args: string[]) => window.brigadier?.toMain(command, args);

/** The app's place under the Pull Requests and Notes sheet: the chat or New chat it was opened over; New chat once that chat is gone. */
export function appPlace(): string {
  const id = app.startsWith("#thread/") ? decodeURIComponent(app.slice("#thread/".length)) : null;
  return id === null || view.rows?.some((row) => row.id === id) ? app : "";
}

/**
 * ⌘, opens Settings and ⌘/ its Keyboard shortcuts [D2013, D2022], here too, as the menu's key may not reach it. The
 * main window's `#settings` links open the window instead, and it does what the window asks of the app. Call once.
 */
export function listenToSettingsKeys(): void {
  addEventListener("keydown", (event) => {
    const page = event.defaultPrevented ? null : matches(event, "settings") ? "general" : matches(event, "shortcuts") ? "shortcuts" : null;
    if (!page) return;
    event.preventDefault();
    openSettings(page);
  });
  if (inSettingsWindow) return void window.brigadier?.onSettingsOpen(({ route, row, view }) => openSettingsRoute(route, row, view));
  document.addEventListener("click", (event) => {
    const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a[href]") : null;
    const route = link && !event.defaultPrevented && event.button === 0 ? settingsPageOf(link.getAttribute("href") ?? "") : null;
    if (route === null) return;
    event.preventDefault();
    openSettingsRoute(route);
  });
  window.brigadier?.onMenu((command, args) => {
    if (command === "go" && args?.[0] !== undefined) window.location.hash = args[0];
    else if (command === "tour") startTour();
    else if (command === "replay-intro") replayIntro().catch((cause) => showToast(errorText(cause), { tone: "error" }));
    else if (command === "feedback") void openFeedback(args?.[0]);
    else if (command === "open-profile" && args?.length === 2) openProfile(args[0]!, args[1]!);
    else if (command === "reload-profile" && args?.[0] !== undefined) reloadProfileTabs(args[0]);
    else if (command === "extensions" && args?.[0] !== undefined) openExtensionsSheet(args[0], args[1] || undefined);
  });
}

// A row by its label (a kit SettingsRow's label, or a section's `data-setting`), found once its page has drawn it.
const FIND_FRAMES = 60;
let revealing = 0;
function reveal(label: string): void {
  const asked = ++revealing;
  let frames = 0;
  const find = () => {
    if (asked !== revealing) return;
    const target =
      document.querySelector<HTMLElement>(`[data-setting="${CSS.escape(label)}"]`) ??
      [...document.querySelectorAll<HTMLElement>('[data-slot="settings-row"]')].find((row) => row.querySelector(".text-label")?.textContent?.trim() === label);
    if (target) target.scrollIntoView({ block: "center" });
    else if (++frames < FIND_FRAMES) requestAnimationFrame(find);
  };
  requestAnimationFrame(find);
}

const openResult = ({ page, row }: SettingsSearchResult) => openSettings(page.id, row?.label, row?.detail);

/** The sidebar while Settings is open: its title, the search, then the pages; typing lists the rows found. */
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
      {/* Its title on the app sidebar's name line, and its rows on the sessions' insets, so a swap moves nothing [D48 D227]. */}
      <NavHeader title="Settings" />
      <div className="ps-2 pe-2.5 pb-2">
        <label data-slot="settings-search" className="flex h-nav-search min-w-0 items-center gap-2 rounded-capsule border border-fill-active bg-fill px-3 has-focus-visible:focus-ring">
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
      <div className="scroll-edge-fade edge-fade-settings-nav scroll-gutter flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto ps-2 pt-1 pb-2">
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
          : raw === "browserImport"
            ? "import"
            : page.split("/").slice(1).map(decodeURIComponent).join("/") || undefined;
  return (
    <main className="flex min-h-0 flex-1 overflow-x-clip">
      <Page key={page} detail={detail} />
    </main>
  );
}

const onHash = (listener: () => void) => {
  window.addEventListener("hashchange", listener);
  return () => window.removeEventListener("hashchange", listener);
};

/**
 * The Settings window's page: the lights' row, then its nav at the left and the page at the right, as the owner's
 * drawing (mockup C). It loads what its pages read, as
 * the main window does at start.
 */
export function SettingsWindow() {
  const page = settingsPageOf(useSyncExternalStore(onHash, () => window.location.hash)) ?? "general";
  const { daemon, usage } = useDaemon();
  useEffect(() => {
    if (!daemon) return;
    void readAccounts();
    loadSettings();
    loadProfile();
    preloadRouting();
  }, [daemon]);
  useFreshAccounts(usage);
  return (
    <div data-slot="settings-window" className="settings-glass fixed inset-0 flex bg-background">
      <nav aria-label="Settings" className="frame-ground flex w-54 shrink-0 flex-col border-e border-divider">
        <div className="app-drag h-tab-bar shrink-0" />
        <SettingsNav current={page} />
      </nav>
      <div className="flex min-w-0 flex-1 flex-col">
        <SettingsView page={page} />
      </div>
    </div>
  );
}
