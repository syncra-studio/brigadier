import { type ReactNode, useEffect, useState } from "react";

import { Badge } from "../components/badge";
import { Button } from "../components/button";
import { cx } from "../components/cx";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from "../components/dialog";
import { Segmented } from "../components/segmented";
import { SettingsCard } from "../components/settings-card";
import { Switch } from "../components/switch";
import { Check, ChevronDown, Plus, ToolsSkills, X } from "../icons";
import type { ModItem, ModsPageData } from "../../../shared/mods";
import { modSizeText } from "../../../shared/mods";
import { SearchField } from "./archived-toolbar";
import { SettingsPage } from "./parts";
import { type Entry, inCategory, type Item, markOf, matches, type Plugins, type Scope, STATUS } from "./plugins";
import { Category, type EntryActions, type Found, Pick, PickGrid, SearchResults } from "./plugins-browse";
import type { AddFirst } from "./plugins-dialogs";
import { ModMark } from "./plugins-integrations";
import { PluginMark } from "./plugins-marks";
import { setCapsView, type Show, type Way } from "./plugins-nav";

/*
 * Extensions, as one list [D138]: what needs the user first, each with its fix where the cause is known; the
 * Extensions not installed yet, as cards that say what they bring; then what the agents have, a service once with its
 * server and skills inside; then the Brigadier extensions installed.
 */

/** One row of the list: a service (its server and the skills that came with it), an MCP server, or a skill or skillset. */
type Row = { id: string; kind: "service" | "server" | "skill"; items: Item[]; name: string; line: ReactNode; entry?: Entry };

export function rowsOf(value: Plugins): Row[] {
  const entries = value.catalog?.entries ?? [];
  const groups = Map.groupBy(value.items, (item) => item.with ?? item.set ?? (item.kind === "server" && item.catalog ? item.catalog : item.key));
  return [...groups].map(([id, items]) => {
    const server = items.find((each) => each.kind === "server");
    const skills = items.filter((each) => each.kind === "skill");
    const entry = entries.find((each) => each.id === (server?.catalog ?? items[0]!.with ?? (items.length === 1 ? items[0]!.catalog : null)));
    const kind = server ? (skills.length || server.catalog ? "service" : "server") : "skill";
    const one = items.length === 1 ? items[0]! : null;
    const name = entry?.name ?? one?.name ?? server?.name ?? id;
    const about = entry?.line || server?.description || one?.description;
    const brings = server && skills.length ? `its server and ${skills.length} ${skills.length === 1 ? "skill" : "skills"}` : !one ? `${skills.length} skills` : null;
    const line = one && !about ? <span className="font-mono">{one.detail}</span> : [about, brings].filter(Boolean).join(" · ");
    return { id, kind, items, name, line, entry };
  });
}

/** What a switch covers, said right beside it. */
function scopeOf(scope: Scope, projects: { id: string; name: string }[]): string {
  if ("all" in scope) return "All projects";
  const names = scope.projects.map((id) => projects.find((project) => project.id === id)?.name ?? id);
  return names.length === 0 ? "No project" : names.length === 1 ? names[0]! : `${names.length} projects`;
}
const ScopeLine = ({ children }: { children: string }) => <span className="w-24 shrink-0 truncate text-end text-xs text-quiet-foreground">{children}</span>;

const titled = (name: string, badge?: ReactNode) =>
  badge ? (
    <span className="flex min-w-0 items-center gap-1.5">
      <span className="truncate">{name}</span>
      {badge}
    </span>
  ) : (
    name
  );

function ItemsRow({ row, projects, onOpen, onSwitch }: { row: Row; projects: { id: string; name: string }[]; onOpen: (key: string) => void; onSwitch: (keys: string[], on: boolean) => void }) {
  const [open, setOpen] = useState(false);
  const many = row.items.length > 1;
  const first = row.items[0]!;
  const on = row.items.some((each) => each.on);
  const keys = [...new Set(row.items.map((each) => (each.kind === "skill" && (each.with ?? each.set) ? `skillset:${each.with ?? each.set}` : each.key)))];
  const opens = row.entry ? () => onOpen(`catalog:${row.entry!.id}`) : many ? () => setOpen(!open) : () => onOpen(first.key);
  return (
    <div data-slot="plugin-row" data-key={row.id} data-off={!on || undefined}>
      <Pick
        dim={!on}
        mark={<PluginMark item={{ kind: row.kind === "skill" ? "skill" : "server", name: row.name, detail: row.items.find((each) => each.kind === "server")?.detail ?? "", logo: row.entry?.id ?? first.catalog, icon: first.icon }} />}
        name={row.name}
        line={row.line}
        onOpen={opens}
        end={
          <span className="flex items-center gap-2">
            {many && (
              <Button variant="ghost" size="icon-xs" aria-label={`${open ? "Hide" : "Show"} what ${row.name} brings`} aria-expanded={open} onClick={() => setOpen(!open)}>
                <ChevronDown aria-hidden className={cx(open && "rotate-180")} />
              </Button>
            )}
            <ScopeLine>{scopeOf(first.scope, projects)}</ScopeLine>
            <Switch aria-label={`${row.name}, ${scopeOf(first.scope, projects)}`} checked={on} onCheckedChange={(next) => onSwitch(keys, next)} />
          </span>
        }
      />
      {open && (
        <div className="ms-14 mb-2 flex flex-col gap-1 border-t border-divider pt-2">
          {row.items.map((each) => (
            <button key={each.key} type="button" onClick={() => onOpen(each.key)} className="flex cursor-pointer flex-col gap-0.5 rounded-control py-1.5 text-start focus-visible:focus-ring">
              <span className="text-label font-medium">
                {each.name} <span className="font-normal text-quiet-foreground">· {each.kind === "server" ? "MCP server" : "Skill"}</span>
              </span>
              <span className="text-xs text-quiet-foreground">{row.entry?.skills?.find((skill) => skill.skill === each.name)?.line ?? (each.description || each.detail)}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function ModRow({ mod, projects, onOpen, onSwitch }: { mod: ModItem; projects: { id: string; name: string }[]; onOpen: () => void; onSwitch: (on: boolean) => void }) {
  const scope = mod.global ? "All projects" : scopeOf(mod.scope, projects);
  const downloading = mod.status === "downloading" && (
    <Badge variant="secondary" className="-my-px">
      Downloading {mod.size ? Math.floor(((mod.done ?? 0) / mod.size) * 100) : 0}%
    </Badge>
  );
  return (
    <Pick
      dim={!mod.on}
      mark={<ModMark mod={mod} />}
      name={titled(mod.name, downloading)}
      line={[mod.line, modSizeText(mod.disk_bytes)].filter(Boolean).join(" · ")}
      onOpen={onOpen}
      end={
        <span className="flex items-center gap-2">
          <ScopeLine>{scope}</ScopeLine>
          <Switch aria-label={`${mod.name}, ${scope}`} checked={mod.on} onCheckedChange={onSwitch} />
        </span>
      }
    />
  );
}

/** An extension not installed yet: what it brings, and Install. */
function InstallCard({ mod, onOpen, onInstall }: { mod: ModItem; onOpen: () => void; onInstall: () => void }) {
  const size = modSizeText(mod.size);
  return (
    <SettingsCard split={false} className="gap-3 p-4">
      <button type="button" onClick={onOpen} className="flex cursor-pointer items-center gap-3 text-start focus-visible:focus-ring">
        <ModMark mod={mod} />
        <span className="text-sm font-medium">{mod.name}</span>
      </button>
      <p className="flex-1 text-label text-quiet-foreground">{mod.about || mod.line}</p>
      <span className="flex items-center gap-3">
        <Button size="sm" onClick={onInstall}>
          Install
        </Button>
        {size && <span className="text-xs text-faint-foreground">{size}</span>}
      </span>
    </SettingsCard>
  );
}

export type ListActions = {
  onOpen: (key: string) => void;
  onSwitch: (keys: string[], on: boolean) => void;
  onSignIn: (key: string) => void;
  onOpenMod: (id: string) => void;
  onSwitchMod: (id: string, on: boolean) => void;
  onInstallMod: (mod: ModItem) => void;
  onAdd: () => void;
};

/** The page's list under the sidebar's kind and the page's search; the sidebar's counts follow it. */
export function CapsList({ value, mods, show, query, actions }: { value: Plugins; mods: ModsPageData | null; show: Show; query: string; actions: ListActions }) {
  const projects = value.projects;
  const problem = (item: Item) => item.on && (item.status === "needs_sign_in" || item.status === "cant_reach");
  const rows = rowsOf(value);
  const installed = mods?.installed ?? [];
  const offered = (mods?.catalog ?? []).filter((each) => !each.installed);
  const counts = { service: 0, skill: 0, server: 0, extension: installed.length, all: rows.length + installed.length };
  for (const row of rows) counts[row.kind]++;
  useEffect(() => setCapsView({ counts }), [JSON.stringify(counts)]);

  const named = (item: Item) => value.catalog?.entries.find((each) => each.id === item.catalog)?.name ?? item.name;
  const kindOk = (kind: Show) => show === "all" || show === kind || (show === "mcp" && (kind === "server" || kind === "service"));
  const hit = (...texts: (string | null | undefined)[]) => matches(query, ...texts.filter((each): each is string => Boolean(each)));
  const needItems = value.items.filter((item) => problem(item) && kindOk(rows.find((row) => row.items.includes(item))!.kind) && hit(named(item), item.description));
  const needMods = installed.filter((mod) => mod.status === "failed" && kindOk("extension") && hit(mod.name, mod.line));
  // What needs the user shows only in Needs you; the rest of its row (a service's skills) stays listed.
  const listed = rowsOf({ ...value, items: value.items.filter((item) => !problem(item)) }).filter((row) => kindOk(row.kind) && hit(row.name, typeof row.line === "string" ? row.line : "", ...row.items.map((each) => each.name)));
  const ours = installed.filter((mod) => mod.status !== "failed" && kindOk("extension") && hit(mod.name, mod.line, mod.about));
  const toInstall = offered.filter((mod) => kindOk("extension") && hit(mod.name, mod.line, mod.about));
  const nothing = rows.length === 0 && installed.length === 0;

  return (
    <>
      {(needItems.length > 0 || needMods.length > 0) && (
        <Category title="Needs you">
          <div className="flex flex-col gap-2">
            {needItems.map((item) => {
              const signIn = item.status === "needs_sign_in";
              return (
                <Pick
                  key={item.key}
                  mark={<PluginMark item={{ ...item, logo: item.catalog, icon: item.icon }} />}
                  name={titled(named(item), <Badge variant={STATUS[item.status!].variant} className="-my-px">{STATUS[item.status!].label}</Badge>)}
                  line={signIn ? "Brigadier holds no sign-in for it, or its sign-in was refused." : "It didn't answer the last time an agent connected to it."}
                  onOpen={() => actions.onOpen(item.key)}
                  end={
                    signIn ? (
                      <Button size="sm" onClick={() => actions.onSignIn(item.key)}>
                        Sign in
                      </Button>
                    ) : (
                      <Button variant="soft" size="sm" onClick={() => actions.onOpen(item.key)}>
                        See details
                      </Button>
                    )
                  }
                />
              );
            })}
            {needMods.map((mod) => (
              <Pick
                key={mod.id}
                mark={<ModMark mod={mod} />}
                name={titled(mod.name, <Badge variant="destructive" className="-my-px">Failed</Badge>)}
                line={mod.error || "Its install stopped before it finished."}
                onOpen={() => actions.onOpenMod(mod.id)}
                end={
                  <Button size="sm" onClick={() => actions.onInstallMod(mod)}>
                    Retry
                  </Button>
                }
              />
            ))}
          </div>
        </Category>
      )}
      {toInstall.length > 0 && (
        <Category title="Install Brigadier extensions">
          <div className="grid grid-cols-1 gap-4 @reading:grid-cols-2">
            {toInstall.map((mod) => (
              <InstallCard key={mod.id} mod={mod} onOpen={() => actions.onOpenMod(mod.id)} onInstall={() => actions.onInstallMod(mod)} />
            ))}
          </div>
        </Category>
      )}
      {listed.length > 0 ? (
        <Category title="Your agents have">
          <PickGrid>
            {listed.map((row) => (
              <ItemsRow key={row.id} row={row} projects={projects} onOpen={actions.onOpen} onSwitch={actions.onSwitch} />
            ))}
          </PickGrid>
        </Category>
      ) : (
        nothing &&
        show !== "extension" && (
          <SettingsCard split={false} className="items-center gap-2 px-6 py-12 text-center">
            <span className="flex size-11 items-center justify-center rounded-nav bg-fill-subtle">
              <ToolsSkills aria-hidden className="size-5 text-quiet-foreground" />
            </span>
            <span className="pt-2 text-sm font-medium">Nothing added yet</span>
            <span className="text-label text-quiet-foreground">Add a service, a skill or an MCP server once, and every agent can use it.</span>
            <span className="pt-3">
              <Button size="sm" onClick={actions.onAdd}>
                <Plus aria-hidden />
                Add
              </Button>
            </span>
          </SettingsCard>
        )
      )}
      {ours.length > 0 && (
        <Category title="Brigadier extensions">
          <PickGrid>
            {ours.map((mod) => (
              <ModRow key={mod.id} mod={mod} projects={mods?.projects ?? projects} onOpen={() => actions.onOpenMod(mod.id)} onSwitch={(on) => actions.onSwitchMod(mod.id, on)} />
            ))}
          </PickGrid>
        </Category>
      )}
      {query.trim() && needItems.length + needMods.length + toInstall.length + listed.length + ours.length === 0 && (
        <p className="py-6 text-center text-label text-quiet-foreground">Nothing you have matches “{query.trim()}”. Add searches the catalog.</p>
      )}
    </>
  );
}

/**
 * Add: one dialog, or the sheet's Browse page (`page`). The catalog by category, or a search over it, the MCP Registry and skills.sh; below it, a skill
 * from a folder or an MCP server of your own.
 */
export function AddCatalog({
  page = false,
  value,
  mods,
  browse,
  onEntry,
  onOpen,
  onAdd,
  onOpenMod,
  onInstallMod,
  onWay,
  onClose,
}: {
  page?: boolean;
  value: Plugins;
  mods: ModsPageData | null;
  browse: (kind: "server" | "skill", query: string) => Promise<Found[]>;
  onEntry: EntryActions;
  onOpen: (key: string) => void;
  onAdd: (first: AddFirst, added: () => void) => void;
  onOpenMod: (id: string) => void;
  onInstallMod: (mod: ModItem) => void;
  onWay: (way: Exclude<Way, "catalog" | "extension">) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const categories = value.catalog?.categories ?? [];
  const [category, setCategory] = useState(categories[0] ?? "");
  const entries = (value.catalog?.entries ?? []).filter((each) => inCategory(each, category));
  const line = "Every agent gets what you add, in all your projects or only some.";
  const body = (
    <>
      <SearchField label="Search services and skills" value={query} onChange={setQuery} />
      {query.trim() ? (
        <div className="flex min-h-72 flex-col">
          <SearchResults value={value} mods={mods} asked={query.trim()} browse={browse} onEntry={onEntry} onOpen={onOpen} onAdd={onAdd} onOpenMod={onOpenMod} onInstallMod={onInstallMod} />
        </div>
      ) : (
        <>
          {categories.length > 0 && <Segmented label="Category" value={category} options={categories.map((each) => ({ value: each, label: each }))} onChange={setCategory} />}
          <div className="-mx-2 flex min-h-72 flex-col gap-1">
            {entries.map((each) => (
              <Pick
                key={each.id}
                mark={<PluginMark item={markOf(each)} />}
                name={each.name}
                line={`${each.maker} · ${each.line}`}
                onOpen={() => onEntry.onOpen(each)}
                end={
                  each.installed ? (
                    <span className="flex items-center gap-1 px-2 text-xs text-quiet-foreground">
                      <Check aria-hidden className="size-icon-sm" />
                      Added
                    </span>
                  ) : (
                    <Button variant="ghost" size="icon-md" aria-label={`Add ${each.name}`} onClick={() => onEntry.onInstall(each)}>
                      <Plus aria-hidden />
                    </Button>
                  )
                }
              />
            ))}
          </div>
        </>
      )}
      <div className="flex items-center gap-4 border-t border-divider pt-4 text-label text-quiet-foreground">
        <span className="flex-1">Not in the catalog?</span>
        <Button variant="link-blue" size="inline" onClick={() => onWay("folder")}>
          Skill from a folder
        </Button>
        <Button variant="link-blue" size="inline" onClick={() => onWay("server")}>
          Paste an MCP server
        </Button>
      </div>
    </>
  );
  if (page)
    return (
      <SettingsPage title="Browse" description={line}>
        <div className="flex flex-col gap-5">{body}</div>
      </SettingsPage>
    );
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent data-dialog="add-catalog" showCloseButton={false} frame="project-dialog max-w-install-dialog gap-5 overflow-y-auto p-6">
        <div className="flex flex-col gap-3">
          <div className="flex items-center gap-3">
            <DialogTitle className="min-w-0 flex-1">Add a capability</DialogTitle>
            <DialogClose render={<Button variant="ghost" size="icon-sm" className="text-muted-foreground" aria-label="Close" />}>
              <X />
            </DialogClose>
          </div>
          <DialogDescription>{line}</DialogDescription>
        </div>
        {body}
      </DialogContent>
    </Dialog>
  );
}
