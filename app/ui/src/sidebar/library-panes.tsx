import { useEffect, useMemo, useState } from "react";

import { AT_LIMIT, type AtLimit, SWITCH_ASKS, USAGE_WORDS, activePlan, atLimit, planName, usageEntries, visibleAccounts } from "../../../shared/accounts";
import type { ModItem, ModsPageData } from "../../../shared/mods";
import { NOTE_WORDS, splitHead, UNTITLED_NOTE } from "../../../shared/notes";
import { type Item, PLUGINS_ROWS } from "../../../shared/plugins";
import { readAccounts, refreshProviders, setAtLimit, useAccounts, useNow } from "../accounts/api";
import { agentHref } from "../accounts/providers";
import { resetsWords, tone } from "../accounts/usage";
import { Badge } from "../components/badge";
import { Button } from "../components/button";
import { ConfirmDialog } from "../components/confirm-dialog";
import { cx } from "../components/cx";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../components/menu";
import { Select } from "../components/select";
import { SettingsCard } from "../components/settings-card";
import { SettingsRow } from "../components/settings-row";
import { useSidebar } from "../components/sidebar";
import { Switch } from "../components/switch";
import { showToast } from "../components/toast";
import { Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip";
import { UsageBar } from "../components/usage-bar";
import { useDaemon } from "../daemon";
import { ChevronRight, FolderOpen, Link, MagnifyingGlassSearch, Plugin, Plus } from "../icons";
import { Reload } from "../icons/review";
import { NewNote, useNotes } from "../notes/nav";
import { openNote } from "../notes/route";
import { errorText, readAgents, run, useAgents } from "../onboarding/api";
import { useProjects } from "../projects/projects";
import { newId } from "../session/store";
import { SearchField } from "../settings/archived-toolbar";
import { SettingsPage, SettingsSection } from "../settings/parts";
import { matches as matchesPlugin, type Plugins } from "../settings/plugins";
import { openExtensions, type Way } from "../settings/plugins-nav";
import { openSettings } from "../settings/shell";

const NONE = "";
const NONE_LABEL = "Chats without a project";

/** Notes in the Library: search on top, then two columns of note cards, New note first. Opening a note closes the Library. */
export function NotesPane({ onClose }: { onClose: () => void }) {
  const projects = useProjects()?.filter((each) => !each.pending);
  const [query, setQuery] = useState("");
  const ids = useMemo(() => (projects ? [...projects.map((each) => each.id), NONE] : []), [projects]);
  const { rows, error } = useNotes(ids, query);
  const named = useMemo(() => new Map((projects ?? []).map((each) => [each.id, each.name])), [projects]);
  const make = (project: string) => {
    openNote({ project, note: newId() });
    onClose();
  };
  return (
    <div className="app-no-drag flex min-h-0 flex-1 flex-col gap-3 px-3 pt-2.5 pb-2.5">
      <div className="flex shrink-0">
        <SearchField label={NOTE_WORDS.search} value={query} onChange={setQuery} />
      </div>
      <div className="scroll-edge-fade hide-scrollbar min-h-0 flex-1 overflow-y-auto">
        {error ? (
          <p className="px-2 py-2 text-xs text-destructive">{error}</p>
        ) : (
          <div className="grid grid-cols-2 gap-2.5 pb-2">
            <NewNote
              project="all"
              projects={projects}
              make={make}
              render={<button type="button" className="library-note-card library-note-new flex cursor-pointer items-center justify-center gap-1.5 px-3 text-label font-semibold focus-visible:focus-ring" />}
            >
              <Plus aria-hidden className="size-icon-sm" />
              {NOTE_WORDS.new}
            </NewNote>
            {rows === null ? (
              <p className="col-span-2 px-1 py-2 text-xs text-faint-foreground">Loading notes…</p>
            ) : rows.length === 0 ? (
              <p className="col-span-2 px-1 py-2 text-xs text-faint-foreground">{query.trim() ? NOTE_WORDS.noMatch : NOTE_WORDS.none}</p>
            ) : (
              rows.map((note) => {
                const { emoji } = splitHead(note.head);
                const title = note.title || UNTITLED_NOTE;
                const snippet = (note.match ?? note.preview).trim();
                const owner = note.project ? (named.get(note.project) ?? "") : NONE_LABEL;
                return (
                  <button
                    key={`${note.project}/${note.id}`}
                    type="button"
                    className="library-note-card flex min-w-0 cursor-pointer flex-col gap-1 p-3 text-start focus-visible:focus-ring"
                    onClick={() => {
                      openNote({ project: note.project, note: note.id });
                      onClose();
                    }}
                  >
                    <span className="flex min-w-0 items-center gap-1 text-label font-semibold text-foreground">
                      {emoji && <span aria-hidden className="shrink-0">{emoji}</span>}
                      <span className="truncate">{title}</span>
                    </span>
                    <span className="line-clamp-3 flex-1 text-xs text-muted-foreground">{snippet}</span>
                    {owner && <span className="truncate text-2xs text-faint-foreground">{owner}</span>}
                  </button>
                );
              })
            )}
          </div>
        )}
      </div>
    </div>
  );
}

type InstalledRow = {
  id: string;
  kind: "service" | "server" | "skill";
  name: string;
  note: string;
  on: boolean;
  keys: string[];
  detail: string;
  repo: boolean;
};

function installedRows(value: Plugins): InstalledRow[] {
  const entries = value.catalog?.entries ?? [];
  const groups = Map.groupBy(value.items, (item) => item.with ?? item.set ?? (item.kind === "server" && item.catalog ? item.catalog : item.key));
  return [...groups].map(([id, items]) => {
    const server = items.find((each) => each.kind === "server");
    const skills = items.filter((each) => each.kind === "skill");
    const entry = entries.find((each) => each.id === (server?.catalog ?? items[0]!.with ?? (items.length === 1 ? items[0]!.catalog : null)));
    const kind = server ? (skills.length || server.catalog ? "service" : "server") : "skill";
    const one = items.length === 1 ? items[0]! : null;
    const name = entry?.name ?? one?.name ?? server?.name ?? id;
    const keys = [...new Set(items.map((each) => (each.kind === "skill" && (each.with ?? each.set) ? `skillset:${each.with ?? each.set}` : each.key)))];
    const problem = items.find((each) => each.on && (each.status === "needs_sign_in" || each.status === "cant_reach"));
    const note =
      problem?.status === "needs_sign_in"
        ? "needs sign-in"
        : problem?.status === "cant_reach"
          ? "can't reach"
          : server?.signed_in
            ? "signed in"
            : kind === "skill"
              ? skills.length > 1
                ? `${skills.length} skills`
                : "skill"
              : kind === "server"
                ? "server"
                : "service";
    return {
      id,
      kind,
      name,
      note,
      on: items.some((each) => each.on),
      keys,
      detail: entry ? `catalog:${entry.id}` : items[0]!.key,
      repo: items.some((each) => Boolean(each.repo)),
    };
  });
}

const ADD_WAYS: { value: Way; label: string; icon: typeof Plus }[] = [
  { value: "catalog", label: "Browse the catalog", icon: MagnifyingGlassSearch },
  { value: "folder", label: "Skill from a folder", icon: FolderOpen },
  { value: "server", label: "Paste an MCP server", icon: Link },
  { value: "extension", label: "Extension from a folder or GitHub", icon: Plugin },
];

const GROUP_ORDER: { kind: InstalledRow["kind"]; label: string }[] = [
  { kind: "skill", label: PLUGINS_ROWS.skill.label },
  { kind: "server", label: PLUGINS_ROWS.server.label },
  { kind: "service", label: PLUGINS_ROWS.service.label },
];

/** Extensions in the Library: search with +, installed groups with on/off switches, and Browse the catalog. */
export function ExtensionsPane({ onClose }: { onClose: () => void }) {
  const online = Boolean(useDaemon().daemon);
  const { library } = useSidebar();
  const [query, setQuery] = useState("");
  const [plugins, setPlugins] = useState<Plugins | null>(null);
  const [mods, setMods] = useState<ModsPageData | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!online || !library) return;
    let live = true;
    setError(null);
    void (run(["plugins"]) as Promise<Plugins>).then(
      (page) => live && setPlugins(page),
      (cause) => live && setError(errorText(cause)),
    );
    void (run(["mods"]) as Promise<ModsPageData>).then((page) => live && setMods(page), () => {});
    return () => {
      live = false;
    };
  }, [online, library]);

  const openDetail = (detail: string) => {
    window.location.hash = `#settings/plugins/${encodeURIComponent(detail)}`;
    onClose();
  };
  const openAdd = (way: Way) => {
    openExtensions(way);
    onClose();
  };

  const toggleRow = (row: InstalledRow, next: boolean) => {
    // A project-file server asks before turning on: open its Settings details page so that confirmation runs.
    if (next && row.repo) return openDetail(row.detail);
    const prev = plugins;
    if (plugins) {
      const match = (item: Item) => row.keys.includes(item.key) || (item.kind === "skill" && row.keys.includes(`skillset:${item.with ?? item.set}`));
      setPlugins({ ...plugins, items: plugins.items.map((item) => (match(item) ? { ...item, on: next } : item)) });
    }
    void Promise.all(row.keys.map((key) => run(["plugins", "set", key, JSON.stringify({ on: next })]) as Promise<Plugins>)).then(
      (replies) => {
        const last = replies.at(-1);
        if (last) setPlugins(last);
      },
      (cause) => {
        setPlugins(prev);
        showToast(`Couldn't update ${row.name}: ${errorText(cause)}`, { tone: "error" });
      },
    );
  };

  const toggleMod = (mod: ModItem, next: boolean) => {
    const prev = mods;
    if (mods) setMods({ ...mods, installed: mods.installed.map((each) => (each.id === mod.id ? { ...each, on: next } : each)) });
    void (run(["mods", "set", mod.id, JSON.stringify({ on: next })]) as Promise<ModsPageData>).then(
      (page) => {
        setMods(page);
        window.dispatchEvent(new Event("brigadier:voice-changed"));
      },
      (cause) => {
        setMods(prev);
        showToast(`Couldn't update ${mod.name}: ${errorText(cause)}`, { tone: "error" });
      },
    );
  };

  const allRows = useMemo(() => (plugins ? installedRows(plugins) : []), [plugins]);
  const rows = useMemo(() => allRows.filter((row) => matchesPlugin(query, row.name, row.note)), [allRows, query]);
  const installedMods = useMemo(() => (mods?.installed ?? []).filter((mod) => matchesPlugin(query, mod.name, mod.line)), [mods, query]);
  const totalShown = rows.length + installedMods.length;

  return (
    <div className="app-no-drag flex min-h-0 flex-1 flex-col gap-2 px-3 pt-2.5 pb-2.5">
      <div className="flex shrink-0 items-center gap-1.5">
        <SearchField label="Search extensions" value={query} onChange={setQuery} />
        <DropdownMenu modal={false}>
          <Tooltip>
            <TooltipTrigger
              render={
                <DropdownMenuTrigger
                  render={
                    <button
                      type="button"
                      aria-label="Add extension"
                      className="flex size-control-md shrink-0 cursor-pointer items-center justify-center rounded-control text-muted-foreground hover:bg-fill hover:text-foreground focus-visible:focus-ring svg:size-icon-md"
                    />
                  }
                >
                  <Plus />
                </DropdownMenuTrigger>
              }
            />
            <TooltipContent side="bottom">Add from the catalog, a folder or a link</TooltipContent>
          </Tooltip>
          <DropdownMenuContent align="end" className="min-w-56">
            {ADD_WAYS.map(({ value, label, icon: Icon }) => (
              <DropdownMenuItem key={value} onClick={() => openAdd(value)}>
                <Icon />
                {label}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <div className="scroll-edge-fade hide-scrollbar flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto pt-1">
        {error ? (
          <p className="px-2 py-2 text-xs text-destructive">{error}</p>
        ) : plugins === null ? (
          <p className="px-2 py-2 text-xs text-faint-foreground">{online ? "Loading extensions…" : "Brigadier isn't running"}</p>
        ) : totalShown === 0 ? (
          <p className="px-2 py-2 text-xs text-faint-foreground">{query.trim() ? `Nothing matches “${query.trim()}”` : "Nothing installed yet"}</p>
        ) : (
          <>
            {GROUP_ORDER.map(({ kind, label }) => {
              const list = rows.filter((row) => row.kind === kind);
              if (list.length === 0) return null;
              return (
                <section key={kind} className="flex flex-col gap-0.5">
                  <p className="px-2 pb-1 text-2xs font-semibold text-faint-foreground">
                    {label} · {list.length}
                  </p>
                  <ul className="flex flex-col">
                    {list.map((row) => (
                      <li key={row.id} className="flex h-row items-center gap-2 rounded-control px-2 hover:bg-fill">
                        <button type="button" className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-2 text-start text-label focus-visible:focus-ring" onClick={() => openDetail(row.detail)}>
                          <span className={cx("min-w-0 flex-1 truncate", !row.on && "text-muted-foreground")}>{row.name}</span>
                          <span className="shrink-0 text-2xs text-muted-foreground">{row.note}</span>
                        </button>
                        <Switch aria-label={row.name} checked={row.on} onCheckedChange={(next) => toggleRow(row, next)} />
                      </li>
                    ))}
                  </ul>
                </section>
              );
            })}
            {installedMods.length > 0 && (
              <section className="flex flex-col gap-0.5">
                <p className="px-2 pb-1 text-2xs font-semibold text-faint-foreground">
                  {PLUGINS_ROWS.extension.label} · {installedMods.length}
                </p>
                <ul className="flex flex-col">
                  {installedMods.map((mod) => (
                    <li key={mod.id} className="flex h-row items-center gap-2 rounded-control px-2 hover:bg-fill">
                      <button type="button" className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-2 text-start text-label focus-visible:focus-ring" onClick={() => openDetail(`mod:${mod.id}`)}>
                        <span className={cx("min-w-0 flex-1 truncate", !mod.on && "text-muted-foreground")}>{mod.name}</span>
                        {mod.status === "failed" && <span className="shrink-0 text-2xs text-destructive">failed</span>}
                      </button>
                      <Switch aria-label={mod.name} checked={mod.on} disabled={mod.status === "downloading"} onCheckedChange={(next) => toggleMod(mod, next)} />
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </>
        )}
        <button
          type="button"
          className="mt-1 flex h-row shrink-0 cursor-pointer items-center gap-2 rounded-control px-2 text-start text-label text-muted-foreground hover:bg-fill hover:text-foreground focus-visible:focus-ring"
          onClick={() => openAdd("catalog")}
        >
          <Plus aria-hidden className="size-icon-sm shrink-0" />
          Browse the catalog
        </button>
      </div>
    </div>
  );
}

const AT_LIMIT_OPTIONS = (Object.keys(AT_LIMIT.options) as AtLimit[]).map((value): { value: AtLimit; label: string; hint: string } => ({ value, ...AT_LIMIT.options[value] }));

/**
 * Usage (Settings › Usage) [D41]: what happens at a usage limit, then each agent's account in use, its plan, and every limit with
 * its bar and reset; one at its limit is marked, one signed out asks to sign in.
 */
export function UsagePane() {
  const [refreshing, setRefreshing] = useState(false);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const accounts = useAccounts();
  const agents = useAgents().list;
  const now = useNow();
  const entries = usageEntries(accounts.agents ?? [], agents ?? [], now);
  const mode = atLimit(accounts.switchAgents, accounts.switchAccounts);
  useEffect(() => {
    void readAccounts();
    void readAgents();
  }, []);
  const refresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    await refreshProviders().finally(() => setRefreshing(false));
  };
  const choose = (to: AtLimit) => {
    setError(null);
    return setAtLimit(to).catch((cause: unknown) => setError(errorText(cause)));
  };
  // Who a conversation could move on to, as Settings › Providers asks [D182].
  const targets = (agents ?? [])
    .filter((each) => each.path && each.enabled !== false && (each.signed_in === true || visibleAccounts(accounts.agents?.find((item) => item.name === each.name)).some((row) => row.check.signed_in === true && row.check.kept_apart !== false)))
    .map((each) => each.label);
  const spinning = refreshing || accounts.loading;
  return (
    <SettingsPage
      title={USAGE_WORDS.title}
      description={USAGE_WORDS.description}
      actions={
        <>
          <Button variant="ghost" size="icon-sm" aria-label="Refresh usage" disabled={spinning} onClick={() => void refresh()} className="text-muted-foreground">
            <Reload aria-hidden className={cx(spinning && "animate-spin motion-reduce:animate-none")} />
          </Button>
          <Button variant="outline" size="sm" onClick={() => openSettings("providers")}>
            Providers
            <ChevronRight aria-hidden />
          </Button>
        </>
      }
    >
      <SettingsSection>
        <SettingsCard>
          <SettingsRow label={AT_LIMIT.label} description={AT_LIMIT.description} error={error}>
            <Select
              label={AT_LIMIT.label}
              value={mode}
              options={AT_LIMIT_OPTIONS}
              align="end"
              onChange={(to) => (to === "switch" ? setAsking(true) : void choose(to))}
            />
          </SettingsRow>
        </SettingsCard>
      </SettingsSection>
      <SettingsSection title="Agents">
        {accounts.agents === undefined ? (
          <SettingsCard>
            <SettingsRow label="Usage" description="Loading usage…" />
          </SettingsCard>
        ) : entries.length === 0 ? (
          <SettingsCard>
            <SettingsRow label="No usage reported" description="No agent has reported usage yet." />
          </SettingsCard>
        ) : (
          <div className="flex flex-col gap-3">
            {entries.map(({ name, label, account, limits = [], status, limitedUntil }) => {
              const agent = agents?.find((each) => each.name === name);
              const plan = activePlan(agent, accounts.agents?.find((each) => each.name === name));
              const go = () => (window.location.hash = agentHref(name));
              const meta = [account, plan && `${planName(plan)} subscription`].filter(Boolean).join(" · ");
              return (
                <SettingsCard key={name} split={false} className="gap-3 p-4">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-medium">{label}</span>
                    {meta && <span className="truncate text-xs text-muted-foreground">{meta}</span>}
                    <span className="flex-1" />
                    {(status === "limited" || limits.some((limit) => limit.used >= 100)) && <Badge variant="warning">At limit</Badge>}
                  </div>
                  {status === "signIn" || status === "unavailable" ? (
                    <div className="flex items-center gap-2">
                      <span className="flex-1 text-xs text-muted-foreground">{status === "signIn" ? "Sign in to see what's left" : "Folder unavailable"}</span>
                      <Button variant="outline" size="sm" onClick={go}>
                        {status === "signIn" ? "Sign in" : "Open"}
                      </Button>
                    </div>
                  ) : status === "limited" ? (
                    limitedUntil && <span className="text-xs text-muted-foreground">{resetsWords(limitedUntil, now)}</span>
                  ) : (
                    <div className="flex flex-col gap-3">
                      {limits.map((limit) => (
                        <div key={limit.name} className="flex flex-col gap-1.5">
                          <span className="flex items-baseline justify-between gap-2 text-sm tabular-nums">
                            <span className="truncate">{limit.name}</span>
                            <span className={cx("text-xs font-medium", tone(limit.used).text)}>{limit.used}%</span>
                          </span>
                          <UsageBar value={limit.used} fill={tone(limit.used).fill} label={limit.name} className="w-full" />
                          {limit.resets !== null && <span className="text-xs text-muted-foreground">{resetsWords(limit.resets, now)}</span>}
                        </div>
                      ))}
                    </div>
                  )}
                </SettingsCard>
              );
            })}
          </div>
        )}
      </SettingsSection>
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        busy={busy}
        title={asking ? SWITCH_ASKS.agentsTitle : null}
        description={SWITCH_ASKS.agents(targets)}
        confirm="Turn on"
        onConfirm={() => {
          setBusy(true);
          void choose("switch").finally(() => (setBusy(false), setAsking(false)));
        }}
      />
    </SettingsPage>
  );
}
