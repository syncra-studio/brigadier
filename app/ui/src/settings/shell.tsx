import { type ComponentType, useEffect, useRef, useState } from "react";

import { cx } from "../components/cx";
import { EmptyState } from "../components/empty-state";
import { NavHeader, NavList, NavRow, NavSection } from "../components/nav";
import { ArrowLeft, type IconProps, MagnifyingGlassSearch, XCircleFilled } from "../icons";
import { view } from "../daemon";
import { prPageOf } from "../pull-requests/route";
import { notesPageOf } from "../notes/route";
import { matches } from "../shortcuts";
import { SETTINGS_GROUPS, SETTINGS_PAGES, type SettingsPageId, type SettingsSearchResult, searchSettings, settingsPage } from "./pages";

/*
 * Settings, the old app's [D2004, D2022]: while it's open the sidebar shows its nav (a search over every row, then
 * the pages in their groups) and the main area the page. Its route is `#settings/<page>`, `#settings/providers/<agent>` for
 * an agent's page; Esc goes back.
 */

const PREFIX = "#settings/";
export const settingsPageOf = (hash: string): string | null => (hash.startsWith(PREFIX) ? hash.slice(PREFIX.length) : hash === "#settings" ? "general" : null);

// Where Esc goes back to: the last screen that wasn't Settings; Back to app's, the last that was a chat or New
// chat, neither Settings nor Pull Requests [D296].
const inApp = (hash: string) => !hash.startsWith("#settings") && prPageOf(hash) === null && notesPageOf(hash) === null;
let back = window.location.hash.startsWith("#settings") ? "" : window.location.hash;
let app = inApp(window.location.hash) ? window.location.hash : "";
window.addEventListener("hashchange", () => {
  const hash = window.location.hash;
  if (!hash.startsWith("#settings")) back = hash;
  if (inApp(hash)) app = hash;
});

/** Opens a page (or a detail sub-page), and brings the row labelled `row` into view once it shows. */
export function openSettings(page: SettingsPageId = "general", row?: string, detail?: string): void {
  if (page === "computerUse") window.location.hash = `${PREFIX}plugins/${encodeURIComponent("mod:computer-use")}`;
  else if (page === "simulators") window.location.hash = `${PREFIX}plugins/${encodeURIComponent("mod:simulators")}`;
  else if (page === "connections") window.location.hash = `${PREFIX}plugins/${encodeURIComponent("mod:connections")}`;
  else window.location.hash = detail ? `${PREFIX}${page}/${encodeURIComponent(detail)}` : `${PREFIX}${page}`;
  if (row) reveal(row);
}

export function closeSettings(): void {
  window.location.hash = back;
}

/**
 * "Back to app", the last row of Settings' and Pull Requests' sidebars, where the app sidebar's foot sits [D296]:
 * back to the chat or New chat it was opened from; New chat once that chat is gone.
 */
export function BackToApp() {
  const goBack = () => {
    const id = app.startsWith("#thread/") ? decodeURIComponent(app.slice("#thread/".length)) : null;
    window.location.hash = id === null || view.rows?.some((row) => row.id === id) ? app : "";
  };
  return (
    <div className="shrink-0 ps-2 pe-2.5 pt-1 pb-2">
      <NavRow onClick={goBack}>
        <ArrowLeft className="text-quiet-foreground" />
        <span className="truncate">Back to app</span>
      </NavRow>
    </div>
  );
}

/** ⌘, opens Settings (from the keys, or the app menu's Settings…) and ⌘/ its Keyboard shortcuts [D2013, D2022]. Call once. */
export function listenToSettingsKeys(): void {
  addEventListener("keydown", (event) => {
    const page = event.defaultPrevented ? null : matches(event, "settings") ? "general" : matches(event, "shortcuts") ? "shortcuts" : null;
    if (!page) return;
    event.preventDefault();
    // ⌘, leaves Settings when it's open, as the old app's toggleSettings did.
    if (page === "general" && settingsPageOf(window.location.hash) !== null) closeSettings();
    else openSettings(page);
  });
  window.brigadier?.onMenu((command) => command === "settings" && openSettings("general"));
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

function SettingsBadge({ icon: Icon, tone, className }: { icon: ComponentType<IconProps>; tone: string; className?: string }) {
  return (
    <span aria-hidden className={cx("flex size-5 shrink-0 items-center justify-center rounded-sm text-chat-title", tone, className)}>
      <Icon className="size-3.5" />
    </span>
  );
}

const openResult = ({ page, row }: SettingsSearchResult) => openSettings(page.id, row?.label, row?.detail);

/** The sidebar while Settings is open: its title, the search, then the pages; typing lists the rows found. */
export function SettingsNav({ current }: { current: string }) {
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
                      <SettingsBadge icon={result.page.icon} tone={result.page.tone} className="mt-0.5" />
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
                    <li key={page.id}>
                      <NavRow aria-current={page.id === settingsPage(current).id ? "page" : undefined} onClick={() => openSettings(page.id)}>
                        <SettingsBadge icon={page.icon} tone={page.tone} />
                        <span className="truncate">{page.label}</span>
                      </NavRow>
                    </li>
                ))}
              </NavList>
            </NavSection>
          ))
        )}
      </div>
      <BackToApp />
    </>
  );
}

// Something open over or in the page that Esc belongs to first.
const ESC_OWNERS = '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]';

/** The main area while Settings is open: the page. Esc goes back to what was shown. */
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
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (event.target instanceof Element && event.target.closest(ESC_OWNERS)) return;
      if (document.querySelector(ESC_OWNERS)) return;
      closeSettings();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
  // The page beside the nav, on the main area's colour.
  return (
    <main className="flex min-h-0 flex-1 overflow-x-clip">
      <Page key={page} detail={detail} />
    </main>
  );
}
