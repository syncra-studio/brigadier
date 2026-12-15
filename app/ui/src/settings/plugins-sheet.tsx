import { type ComponentType, useEffect, useState } from "react";

import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "../components/context-menu";
import { cx } from "../components/cx";
import { Sheet } from "../components/dialog";
import { NavList, NavRow, NavSection } from "../components/nav";
import { ChevronRight, Globe, type IconProps, Mcp, ToolsSkills } from "../icons";
import type { ModItem } from "../../../shared/mods";
import { PinMenuItem } from "../sidebar/pin-menu";
import { SearchField } from "./archived-toolbar";
import { ExtensionsPage, matches, PLUGINS_ROWS, type Plugins, usePlugins } from "./plugins";
import { rowsOf } from "./plugins-list";
import { modStyle, setCapsView, sheet, useCapsView } from "./plugins-nav";
import { Visits } from "./visits";

/*
 * Extensions in the main window: a large glass sheet over whatever is open (owner, 12 Dec). At its left a search and
 * the rows, Built in, Yours and Add more, each ending in a quiet word or a warning dot; at its right the picked page,
 * the same as Settings', with a crumb back where it goes one level deeper.
 */

type Row = { id: string; name: string; icon: ComponentType<IconProps>; tone: string; word?: string | number; warn?: boolean; pick: () => void };

const wordOf = (mod: ModItem) => (mod.status === "downloading" ? "Getting" : !mod.installed ? "Get" : mod.on ? "On" : "Off");

export function ExtensionsSheet() {
  const { open, detail } = sheet.use();
  // Going elsewhere (the commander, a notice) leaves the sheet behind, as project settings does.
  useEffect(() => {
    const leave = () => sheet.set({ open: false, detail: null });
    addEventListener("hashchange", leave);
    return () => removeEventListener("hashchange", leave);
  }, []);
  return (
    <Sheet open={open} onClose={() => sheet.set({ open: false, detail })} title="Extensions">
      <div className="flex min-h-0 flex-1">
        <ExtensionsInside detail={detail} onDetail={(to) => sheet.set({ open: true, detail: to })} arrows />
      </div>
    </Sheet>
  );
}

/** The sheet's inside, and the Library's Extensions pane: its list card and page card, mounted only while it shows, what
 *  it reads asked for then. */
export function ExtensionsInside({ detail, onDetail, arrows = false }: { detail: string | null; onDetail: (to: string | null) => void; /** The sheet's Back and Forward; the Library has its own way back. */ arrows?: boolean }) {
  const { show, add } = useCapsView();
  const plugins = usePlugins();
  const [query, setQuery] = useState("");
  // What the page shows, its own edits in: the counts, dots and crumb follow them at once.
  const [shown, setShown] = useState<Plugins | null>(null);
  const value = shown ?? plugins.value;
  const { mods } = plugins;

  // The catalog's first-party mods first, installed or not; then the user's own.
  const installed = mods?.installed ?? [];
  const every = [...installed, ...(mods?.catalog ?? []).filter((each) => !installed.some((mine) => mine.id === each.id))];
  const modRow = (mod: ModItem): Row => ({
    id: `mod:${mod.id}`,
    name: mod.name,
    ...modStyle(mod.id),
    word: wordOf(mod),
    warn: mod.status === "failed",
    pick: () => (setCapsView({ add: null }), onDetail(`mod:${mod.id}`)),
  });
  const rows = value ? rowsOf(value) : [];
  const needs = (kinds: string[]) => rows.some((row) => kinds.includes(row.kind) && row.items.some((item) => item.on && (item.status === "needs_sign_in" || item.status === "cant_reach")));
  const count = (kinds: string[]) => (value ? rows.filter((row) => kinds.includes(row.kind)).length : undefined);
  const list = (to: "skill" | "mcp") => () => (setCapsView({ show: to, add: null }), onDetail(null));
  const sections: { title: string; rows: Row[] }[] = [
    { title: "Built in", rows: every.filter((each) => each.tier === "first_party").map(modRow) },
    {
      title: "Yours",
      rows: [
        { id: "skill", name: PLUGINS_ROWS.skill.label, icon: ToolsSkills, tone: "bg-group-orange", word: count(["skill"]), warn: needs(["skill"]), pick: list("skill") },
        { id: "mcp", name: PLUGINS_ROWS.server.label, icon: Mcp, tone: "bg-group-purple", word: count(["server", "service"]), warn: needs(["server", "service"]), pick: list("mcp") },
        ...installed.filter((each) => each.tier !== "first_party").map(modRow),
      ],
    },
    { title: "Add more", rows: [{ id: "browse", name: "Browse", icon: Globe, tone: "bg-group-teal", pick: () => (setCapsView({ add: "catalog" }), onDetail(null)) }] },
  ];
  const all = sections.flatMap((each) => each.rows);
  // A mod's page is its own row; any other page sits under the list or Browse it was opened from.
  const own = all.find((row) => row.id === detail);
  const picked = own ? own.id : add === "catalog" ? "browse" : show === "skill" ? "skill" : "mcp";
  const parent = all.find((row) => row.id === picked)!;
  const entry = value?.catalog?.entries.find((each) => `catalog:${each.id}` === detail);
  const item = value?.items.find((each) => each.key === detail);
  const deeper = detail && !own ? (entry?.name ?? value?.catalog?.entries.find((each) => each.id === item?.catalog)?.name ?? item?.name ?? every.find((each) => `mod:${each.id}` === detail)?.name) : null;

  return (
    <>
      <nav aria-label="Extensions" className="page-card w-62 shrink-0 gap-2 px-2 pt-2 pb-3">
        <div className="flex shrink-0 items-center justify-between ps-2">
          <h2 className="text-nav-title font-semibold">Extensions</h2>
          {arrows && <Visits here={{ detail, show, browse: add === "catalog" }} go={(to) => (setCapsView({ show: to.show, add: to.browse ? "catalog" : null }), onDetail(to.detail))} />}
        </div>
        <div className="flex shrink-0">
          <SearchField label="Search extensions" value={query} onChange={setQuery} />
        </div>
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto">
          {sections.map((section) => {
            const shown = section.rows.filter((row) => matches(query, row.name));
            return (
              shown.length > 0 && (
                <NavSection key={section.title} title={section.title}>
                  <NavList>
                    {shown.map((row) => (
                      <ContextMenu key={row.id}>
                        <ContextMenuTrigger render={<li />}>
                          <NavRow aria-current={row.id === picked ? "page" : undefined} onClick={row.pick}>
                            <span className={cx("flex size-5 shrink-0 items-center justify-center rounded-sm text-chat-title", row.tone)}>
                              <row.icon aria-hidden className="size-3.5" />
                            </span>
                            <span className="min-w-0 flex-1 truncate">{row.name}</span>
                            {row.warn ? <span aria-label="Needs you" className="me-1 size-1.5 shrink-0 rounded-full bg-warning" /> : <span className="shrink-0 text-xs text-faint-foreground">{row.word}</span>}
                          </NavRow>
                        </ContextMenuTrigger>
                        {/* Only a mod's page is a route of its own to pin. */}
                        {row.id.startsWith("mod:") && (
                          <ContextMenuContent>
                            <PinMenuItem place={{ kind: "settings", route: `plugins/${encodeURIComponent(row.id)}`, label: row.name }} />
                          </ContextMenuContent>
                        )}
                      </ContextMenu>
                    ))}
                  </NavList>
                </NavSection>
              )
            );
          })}
          {all.every((row) => !matches(query, row.name)) && <p className="px-2 text-xs text-faint-foreground">Nothing matches “{query.trim()}”</p>}
        </div>
      </nav>
      <main className="page-card flex-1">
        {deeper ? (
          <nav aria-label="Where you are" className="mx-auto flex w-full max-w-settings items-center gap-1 px-5 pt-4 text-xs text-faint-foreground">
            <button type="button" className="cursor-pointer rounded-control hover:text-foreground focus-visible:focus-ring" onClick={() => onDetail(null)}>
              {parent.name}
            </button>
            <ChevronRight aria-hidden className="size-3" />
            <span className="truncate text-muted-foreground">{deeper}</span>
          </nav>
        ) : (
          <div className="h-4 shrink-0" />
        )}
        <div className="flex min-h-0 flex-1">
          <ExtensionsPage {...plugins} title={parent.name} detail={detail} onDetail={onDetail} onShown={setShown} />
        </div>
      </main>
    </>
  );
}
