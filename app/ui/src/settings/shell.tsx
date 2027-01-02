import { type ComponentProps, type ReactNode, useRef, useState } from "react";

import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "../components/context-menu";
import { EmptyState } from "../components/empty-state";
import { NavBadge, NavList, NavRow, NavSection } from "../components/nav";
import { useProfiles } from "../browser/profiles";
import { ArrowLeft, MagnifyingGlassSearch, XCircleFilled } from "../icons";
import { foundIn, SEARCH_WORDS } from "../../../shared/settings-search";
import { openFeedback } from "../feedback/state";
import { useAgents } from "../onboarding/api";
import { Crumbs } from "../settings-panel/parts";
import { stepBack } from "../settings-panel/store";
import { closeSheets } from "../shell/close-sheets";
import { matches } from "../shortcuts";
import { PinMenuItem } from "../sidebar/pin-menu";
import { PAGE_LOOKS, pageIcon } from "../sidebar/pins-look";
import { usePinsFromRust } from "../sidebar/pin-store";
import { setClearingBrowsingData, setImportingBrowserData, setVaultModal, type VaultModal } from "./browser-parts";
import { SETTINGS_GROUPS, SETTINGS_PAGES, type SettingsPageId, type SettingsSearchResult, searchSettings, settingsPage } from "./pages";
import { usePlugins } from "./plugins";
import { openExtensions, pluginsAt, pluginsRoute, type Show, toBrowse } from "./plugins-nav";
import { PluginsPage } from "./plugins-page";

/*
 * Settings, a page in the main area as a space's settings are (settings-panel/store.ts has its address and the way out):
 * its breadcrumb on top, the page under it, and its nav (a search over every row, then the pages in their groups) in the
 * app's sidebar. A page's address is `#settings/<page>`, `#settings/providers/<agent>` for an agent's. Plugins is one
 * the same way, at `#settings/plugins` (plugins-nav.tsx), with no list: the sidebar keeps the chats.
 */

const PREFIX = "#settings/";
export const settingsPageOf = (hash: string): string | null => (hash.startsWith(PREFIX) ? hash.slice(PREFIX.length) : hash === "#settings" ? "general" : null);

// A device's own window has none of these pages: it asks the main window for them.
const deviceWindow = new URLSearchParams(location.search).has("device");

// What opens over a page when asked: Browser's or the Vault's dialog.
const over: Record<string, (view: string) => void> = {
  browser: (view) => (view === "clear" ? setClearingBrowsingData : setImportingBrowserData)(true),
  vault: (view) => setVaultModal(view as VaultModal),
};

// Plugins' old Settings pages, now rows of its own.
const MODS: Record<string, string> = { computerUse: "mod:computer-use", simulators: "mod:simulators", connections: "mod:connections" };
/** The address `route` is at now. */
export const settingsAt = (route: string): string => PREFIX + (MODS[route] ? pluginsRoute({ detail: MODS[route] }) : route);

/**
 * Settings at `route`, or Plugins for `plugins`, with `view` over it: here, or in the front main window from a device's
 * window, or with `forward`.
 */
export function openSettingsRoute(route: string, row?: string, view?: string, forward = false): void {
  // Import is a dialog over Browser, never a place Back returns to.
  if (route === "browser/import" || route === "browserImport") [route, view] = ["browser", "import"];
  if (deviceWindow || forward) return toApp("settings", route, row ?? "", view ?? "");
  closeSheets();
  if (view) over[route.split("/")[0]!]?.(view);
  toBrowse.set(view === "browse");
  window.location.hash = settingsAt(route);
  if (row) reveal(row);
}

/** Opens a page (or a detail sub-page), and brings the row labelled `row` into view once it shows. */
export function openSettings(page: SettingsPageId = "general", row?: string, detail?: string): void {
  openSettingsRoute(detail ? `${page}/${encodeURIComponent(detail)}` : page, row);
}

/** From a device's window, something the app does: the main window comes forward and does it (listenToSettingsKeys). */
export const toApp = (command: "settings" | "feedback", ...args: string[]) => window.brigadier?.toMain(command, args);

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

/** What scrolls a list, in the sidebar as the sessions do. */
const LIST_SCROLLER = "scroll-edge-fade edge-fade-settings-nav hide-scrollbar flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto pt-1 pb-3.5";

/** Settings' nav: the search, then the pages; typing lists the rows found. */
function SettingsNav({ current }: { current: string }) {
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
      <div className="flex shrink-0">
        <label data-slot="settings-search" className="flex h-nav-search min-w-0 flex-1 items-center gap-2 rounded-capsule border border-fill-active bg-fill px-3 has-focus-visible:focus-ring">
          <MagnifyingGlassSearch aria-hidden className="size-icon-md shrink-0 text-quiet-foreground" />
          <input
            ref={field}
            aria-label={SEARCH_WORDS.label}
            placeholder={SEARCH_WORDS.placeholder}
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
      <div className={LIST_SCROLLER}>
        {results ? (
          results.length === 0 ? (
            <EmptyState title={SEARCH_WORDS.none} />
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
                            {foundIn(result.page.label, result.row)}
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
                        <PinMenuItem place={{ kind: "settings", route: page.id, label: page.label }} />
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

/** Settings' list in the app's sidebar, in place of the sessions, under the way out. */
export function AppNav({ route }: { route: string }) {
  return (
    <nav aria-label="Settings" className="sidebar-column flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-0 flex-1 flex-col gap-2.5">
        <NavRow className="shrink-0" onClick={stepBack}>
          <ArrowLeft aria-hidden className="text-muted-foreground" />
          Back
        </NavRow>
        <SettingsNav current={route} />
      </div>
    </nav>
  );
}

/** A page under its breadcrumb; `list` beside it, or over it in a narrow window, where there's no sidebar to have it. */
export function SettingsFrame({ list, children, ...crumbs }: ComponentProps<typeof Crumbs> & { list?: ReactNode; children: ReactNode }) {
  return (
    <main aria-label={crumbs.title} className="@container flex min-h-0 flex-1 flex-col">
      <div className="settings-top shrink-0 px-4.5">
        <Crumbs {...crumbs} />
      </div>
      <div className="settings-split flex min-h-0 flex-1 flex-col">
        {list && (
          <nav aria-label={crumbs.title} className="flex max-h-2/5 shrink-0 flex-col gap-2 border-divider px-2.5 pb-2.5">
            {list}
          </nav>
        )}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">{children}</div>
      </div>
    </main>
  );
}

/** Settings or Plugins at `route`, filling the main area; `listed`: Settings' list beside it. */
export function AppSettings({ route, listed = false }: { route: string; listed?: boolean }) {
  return pluginsAt(route) === null ? <PageAt route={route} list={listed && <SettingsNav current={route} />} /> : <AppPlugins route={route} />;
}

/** Plugins' filter as its breadcrumb's last step, never the page's own name again. */
const SHOW_STEPS: Record<Show, string> = { all: "All", plugin: "Plugins only", skill: "Skills", server: "Servers" };

function AppPlugins({ route }: { route: string }) {
  const { show } = pluginsAt(route)!;
  return (
    <SettingsFrame title="Plugins" icon={pageIcon("extensions", PAGE_LOOKS.extensions.ink)} onTitle={show === "all" ? undefined : () => openExtensions()} steps={[{ name: SHOW_STEPS[show] }]}>
      <PluginsPage route={route} {...usePlugins()} />
    </SettingsFrame>
  );
}

function PageAt({ route, list }: { route: string; list: ReactNode }) {
  const { id, label, component: Page } = settingsPage(route);
  const detail = route.split("/").slice(1).map(decodeURIComponent).join("/") || undefined;
  const { list: agents } = useAgents();
  const profiles = useProfiles();
  // An agent's or a browser profile's own page, by its name.
  const inside =
    id === "providers" ? agents?.find((each) => each.name === detail)?.label : id === "browser" ? profiles.find((each) => `profile/${each.id}` === detail)?.name : undefined;
  return (
    <SettingsFrame title="Settings" steps={inside ? [{ name: label, onOpen: () => openSettings(id) }, { name: inside }] : [{ name: label }]} list={list}>
      <Page key={route} detail={detail} />
    </SettingsFrame>
  );
}
