import { type ComponentType, type ReactNode, useLayoutEffect, useState } from "react";

import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "../components/context-menu";
import { NavBadge, NavList, NavRow, NavSection } from "../components/nav";
import { Globe, type IconProps, Mcp, ToolsSkills } from "../icons";
import type { ModItem, ModsPageData } from "../../../shared/mods";
import { store } from "../onboarding/api";
import { PinMenuItem } from "../sidebar/pin-menu";
import { SearchField } from "./archived-toolbar";
import { ExtensionsPage, matches, PLUGINS_ROWS, type Plugins, usePlugins } from "./plugins";
import { rowsOf } from "./plugins-list";
import { modStyle, openExtensions, pluginsAt, pluginsFrom, pluginsRoute } from "./plugins-nav";
import { LIST_SCROLLER, SettingsFrame, settingsPageOf } from "./shell";

/*
 * Extensions, a page in the main area as Settings is: its list, in the app's sidebar, has a search and the rows, Built
 * in, Yours and Add more, each ending in a quiet word or a warning dot; the page shows what's picked, its breadcrumb
 * the way back where it goes one level deeper.
 */

/** `id`: what its page's address says (pluginsAt). */
type Row = { id: string; name: string; icon: ComponentType<IconProps>; tone: string; word?: string | number; warn?: boolean };
type Shown = { value: Plugins | null; mods: ModsPageData | null };

/** What the page shows, its own edits in: the list's counts and dots follow them at once. */
const shown = store<Shown>({ value: null, mods: null });

const wordOf = (mod: ModItem) => (mod.status === "downloading" ? "Getting" : !mod.installed ? "Get" : mod.on ? "On" : "Off");

function sectionsOf({ value, mods }: Shown): { title: string; rows: Row[] }[] {
  // Installed or not.
  const installed = mods?.installed ?? [];
  const every = [...installed, ...(mods?.catalog ?? []).filter((each) => !installed.some((mine) => mine.id === each.id))];
  const rows = value ? rowsOf(value) : [];
  const needs = (kinds: string[]) => rows.some((row) => kinds.includes(row.kind) && row.items.some((item) => item.on && (item.status === "needs_sign_in" || item.status === "cant_reach")));
  const count = (kinds: string[]) => (value ? rows.filter((row) => kinds.includes(row.kind)).length : undefined);
  return [
    { title: "Built in", rows: every.map((mod) => ({ id: `mod:${mod.id}`, name: mod.name, ...modStyle(mod.id), word: wordOf(mod), warn: mod.status === "failed" })) },
    {
      title: "Yours",
      rows: [
        { id: "skills", name: PLUGINS_ROWS.skill.label, icon: ToolsSkills, tone: "bg-group-orange", word: count(["skill"]), warn: needs(["skill"]) },
        { id: "servers", name: PLUGINS_ROWS.server.label, icon: Mcp, tone: "bg-group-purple", word: count(["server", "service"]), warn: needs(["server", "service"]) },
      ],
    },
    { title: "Add more", rows: [{ id: "browse", name: "Browse", icon: Globe, tone: "bg-group-teal" }] },
  ];
}

/** The row `route` is under: an extension's page is its own row, any other item's page sits under the list it was opened from, else its own. */
function rowOf(route: string): string {
  const at = pluginsAt(route)!;
  if (at.startsWith("mod:")) return at;
  return pluginsFrom(route) ?? (at === "browse" || at.startsWith("catalog:") ? "browse" : at.startsWith("skill") ? "skills" : "servers");
}

/** Extensions' list at `route`: the search, then the rows in their groups. */
export function ExtensionsNav({ route }: { route: string }) {
  const [query, setQuery] = useState("");
  const sections = sectionsOf(shown.use())
    .map(({ title, rows }) => ({ title, rows: rows.filter((row) => matches(query, row.name)) }))
    .filter(({ rows }) => rows.length > 0);
  const picked = rowOf(route);
  return (
    <>
      <div className="flex shrink-0">
        <SearchField label="Search extensions" value={query} onChange={setQuery} />
      </div>
      <div className={LIST_SCROLLER}>
        {sections.map(({ title, rows }) => (
          <NavSection key={title} title={title}>
            <NavList>
              {rows.map((row) => (
                <ContextMenu key={row.id}>
                  <ContextMenuTrigger render={<li />}>
                    <NavRow aria-current={row.id === picked ? "page" : undefined} onClick={() => openExtensions(row.id)}>
                      <NavBadge icon={row.icon} tone={row.tone} />
                      <span className="min-w-0 flex-1 truncate">{row.name}</span>
                      {row.warn ? <span aria-label="Needs you" className="me-1 size-1.5 shrink-0 rounded-full bg-warning" /> : <span className="shrink-0 text-xs text-faint-foreground">{row.word}</span>}
                    </NavRow>
                  </ContextMenuTrigger>
                  {/* Only an extension's page is pinned. */}
                  {row.id.startsWith("mod:") && (
                    <ContextMenuContent>
                      <PinMenuItem place={{ kind: "settings", route: pluginsRoute(row.id), label: row.name }} />
                    </ContextMenuContent>
                  )}
                </ContextMenu>
              ))}
            </NavList>
          </NavSection>
        ))}
        {sections.length === 0 && <p className="px-2 text-xs text-faint-foreground">Nothing matches “{query.trim()}”</p>}
      </div>
    </>
  );
}

/** Extensions at `route`, filling the main area. */
export function AppExtensions({ route, list }: { route: string; list?: ReactNode }) {
  const at = pluginsAt(route)!;
  const picked = rowOf(route);
  const plugins = usePlugins();
  const [edited, setEdited] = useState<Plugins | null>(null);
  const value = edited ?? plugins.value;
  const { mods } = plugins;
  useLayoutEffect(() => shown.set({ value, mods }), [value, mods]);

  const row = sectionsOf({ value, mods }).flatMap((each) => each.rows).find((each) => each.id === picked);
  const item = value?.items.find((each) => each.key === at);
  const entry = value?.catalog?.entries.find((each) => `catalog:${each.id}` === at || each.id === item?.catalog);
  const inside = entry?.name ?? item?.name;
  const open = (to: string | null) => {
    // An install or a removal that ends once the user has gone elsewhere takes them nowhere.
    if (settingsPageOf(location.hash) !== route) return;
    if (to === null) openExtensions(picked === at ? undefined : picked);
    else openExtensions(to, to.includes(":") && !to.startsWith("mod:") ? picked : undefined);
  };
  return (
    <SettingsFrame title="Extensions" steps={row ? (inside ? [{ name: row.name, onOpen: () => open(null) }, { name: inside }] : [{ name: row.name }]) : []} list={list}>
      <ExtensionsPage {...plugins} show={picked === "skills" ? "skill" : "mcp"} browsing={at === "browse"} title={row?.name} detail={at} onDetail={open} onShown={setEdited} />
    </SettingsFrame>
  );
}
