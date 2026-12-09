import { type ReactNode, useEffect, useState } from "react";

import { Badge } from "../components/badge";
import { Button } from "../components/button";
import { cx } from "../components/cx";
import { ErrorLine } from "../components/error-line";
import { RowText } from "../components/settings-card";
import { Skeleton } from "../components/skeleton";
import { ChevronRight, Plus } from "../icons";
import { errorText } from "../onboarding/api";
import type { ModItem, ModsPageData } from "../../../shared/mods";
import { type Entry, inCategory, type Kind, markOf, type Plugins } from "./plugins";
import type { AddFirst } from "./plugins-dialogs";
import { IntegrationsBrowseSection, ModMark } from "./plugins-integrations";
import { PluginMark } from "./plugins-marks";

/** One search result, as Rust's `plugins browse` says it [D434]: `mark` the address or package its maker's mark may come from, `form` what Add is filled in with, null with `why` where Brigadier can't add it. */
export type Found = {
  key: string;
  kind: Kind;
  name: string;
  description: string;
  publisher: string;
  how: string;
  mark: string;
  /** Its own icon where its source gives one, as Rust fetched it. */
  icon?: string | null;
  /** Cache key of `icon`, persisted when installed so the row keeps its icon. */
  icon_key?: string | null;
  in_library: boolean;
  /** Its catalog entry, matched by Rust using the server's normalized address. */
  catalog?: string | null;
  form: { remote: boolean; name: string; url?: string; command?: string; values: string[] } | { source: string; skill: string } | null;
  why: string | null;
};

/** Add filled in from a result, with its mark and icon key so the icon survives installation [D418 D726]. */
function firstOf({ form, mark, icon, icon_key }: Found & { form: object }): AddFirst {
  const saved = icon_key ?? undefined;
  if ("source" in form) return { form: { kind: "skill", from: form, icon_key: saved }, step: "install", mark: { detail: mark, icon } };
  const values = form.values.map((name, id) => ({ id, name, value: "" }));
  return {
    form: { kind: "server", remote: form.remote, name: form.name, url: form.url ?? "", command: form.command ?? "", values, icon_key: saved },
    step: values.length ? "form" : "install",
    mark: { detail: mark, icon },
  };
}

/** A row of Browse's 2 columns, 60 tall and 68 apart [D206]: its mark, name and line, opening its page where it has one, then + (or …); `dim` an off item's, its end not. */
export function Pick({ mark, name, line, end, onOpen, dim = false }: { mark: ReactNode; name: ReactNode; line: ReactNode; end: ReactNode; onOpen?: () => void; dim?: boolean }) {
  const text = (
    <>
      {mark}
      <RowText title={name} line={line} truncate />
    </>
  );
  return (
    <div data-slot="pick" className="flex items-center gap-3 rounded-control px-2 py-2.75 hover:bg-fill-subtle">
      {onOpen ? (
        <button type="button" onClick={onOpen} className={cx("flex min-w-0 flex-1 cursor-pointer items-center gap-3 text-start focus-visible:focus-ring", dim && "opacity-disabled")}>
          {text}
        </button>
      ) : (
        text
      )}
      {end}
    </div>
  );
}

/** A catalog entry's row, never an installed one's (Browse hides those [D323]): + installs it. */
export const entryRow = (entry: Entry, { onOpen, onInstall }: EntryActions) => (
  <Pick
    key={entry.id}
    mark={<PluginMark item={markOf(entry)} />}
    name={entry.name}
    line={entry.line}
    onOpen={() => onOpen(entry)}
    end={
      <Button variant="ghost" size="icon-md" aria-label={`Install ${entry.name}`} onClick={() => onInstall(entry)}>
        <Plus aria-hidden />
      </Button>
    }
  />
);
export type EntryActions = { onOpen: (entry: Entry) => void; onInstall: (entry: Entry) => void };

export const PickGrid = ({ children }: { children: ReactNode }) => <div className="grid grid-cols-1 gap-x-6 gap-y-2 @reading:grid-cols-2">{children}</div>;

/** A category's title, a link to its own page where it has one, over its rows. */
export function Category({ title, onOpen, children }: { title: string; onOpen?: () => void; children: ReactNode }) {
  return (
    <section aria-label={title} className="flex flex-col gap-6">
      {onOpen ? (
        <button type="button" onClick={onOpen} className="flex w-fit cursor-pointer items-center gap-1 text-sm font-medium focus-visible:focus-ring">
          {title}
          <ChevronRight aria-hidden className="size-3.5 text-quiet-foreground" />
        </button>
      ) : (
        <h2 className="text-sm font-medium">{title}</h2>
      )}
      {children}
    </section>
  );
}

/**
 * Capabilities › Browse [D566, D569]: optional integrations at the top, then catalog servers & skills by category.
 */
export function BrowseTab({
  value,
  mods,
  onEntry,
  onCategory,
  onOpenMod,
  onInstallMod,
}: {
  value: Plugins;
  mods: ModsPageData | null;
  onEntry: EntryActions;
  onCategory: (name: string) => void;
  onOpenMod: (id: string) => void;
  onInstallMod: (mod: ModItem) => void;
}) {
  const catalog = value.catalog ?? { categories: [], entries: [] };
  return (
    <>
      <IntegrationsBrowseSection mods={mods} onOpen={onOpenMod} onInstall={onInstallMod} />
      {catalog.categories.map((name) => {
        const entries = catalog.entries.filter((each) => !each.installed && inCategory(each, name));
        return (
          entries.length > 0 && (
            <Category key={name} title={name} onOpen={() => onCategory(name)}>
              <PickGrid>{entries.slice(0, 6).map((each) => entryRow(each, onEntry))}</PickGrid>
            </Category>
          )
        );
      })}
    </>
  );
}

/** Substring match across normalized words, matching names, makers and descriptions. */
const norm = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const matchesQuery = (asked: string, ...texts: string[]) => {
  const q = norm(asked);
  return !q || texts.some((text) => norm(text).includes(q));
};
const installedBadge = <Badge variant="secondary">Installed</Badge>;
const plus = (name: string, onClick: () => void) => (
  <Button variant="ghost" size="icon-md" aria-label={`Install ${name}`} onClick={onClick}>
    <Plus aria-hidden />
  </Button>
);

type SourceState = {
  servers: Found[] | null;
  skills: Found[] | null;
  serverError: string | null;
  skillError: string | null;
};

/**
 * Capabilities search [D660, D661]: searches Integrations, Skills (catalog + installed + skills.sh) and
 * MCPs (catalog + installed + Official MCP Registry), grouped into clear sections.
 */
export function SearchResults({
  value,
  mods,
  asked,
  browse,
  onEntry,
  onOpen,
  onAdd,
  onOpenMod,
  onInstallMod,
}: {
  value: Plugins;
  mods: ModsPageData | null;
  asked: string;
  browse: (kind: Kind, query: string) => Promise<Found[]>;
  onEntry: EntryActions;
  onOpen: (key: string) => void;
  onAdd: (first: AddFirst, added: () => void) => void;
  onOpenMod: (id: string) => void;
  onInstallMod: (mod: ModItem) => void;
}) {
  const [state, setState] = useState<SourceState>({ servers: null, skills: null, serverError: null, skillError: null });
  useEffect(() => {
    setState({ servers: null, skills: null, serverError: null, skillError: null });
    let live = true;
    const timer = setTimeout(() => {
      browse("server", asked).then(
        (servers) => live && setState((now) => ({ ...now, servers, serverError: null })),
        (cause) => live && setState((now) => ({ ...now, servers: [], serverError: errorText(cause) })),
      );
      browse("skill", asked).then(
        (skills) => live && setState((now) => ({ ...now, skills, skillError: null })),
        (cause) => live && setState((now) => ({ ...now, skills: [], skillError: errorText(cause) })),
      );
    }, 300);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [asked]);

  const markHeld = (kind: Kind, key: string) =>
    setState((now) => {
      const list = kind === "server" ? now.servers : now.skills;
      if (!list) return now;
      const next = list.map((each) => (each.key === key ? { ...each, in_library: true } : each));
      return kind === "server" ? { ...now, servers: next } : { ...now, skills: next };
    });

  const loading = state.servers === null && state.skills === null;
  const catalogEntries = value.catalog?.entries ?? [];
  const allMods = [...(mods?.installed ?? []), ...(mods?.catalog ?? []).filter((each) => !each.installed)];
  const modHits = allMods.filter((each) => matchesQuery(asked, each.name, each.line, each.about, each.maker, each.verb ?? ""));

  const renderSection = (kind: Kind, liveHits: Found[] | null, sourceError: string | null) => {
    const entries = catalogEntries.filter((each) => each.kind === kind && matchesQuery(asked, each.name, each.maker, each.line));
    const items = value.items.filter((each) => each.kind === kind && !entries.some((entry) => entry.installed === each.key) && matchesQuery(asked, each.name, each.description));
    const remote = (liveHits ?? []).filter((each) => !catalogEntries.some((entry) => entry.id === each.catalog));
    const rows = [
      ...entries.map((each) => (
        <Pick
          key={each.id}
          mark={<PluginMark item={markOf(each)} />}
          name={each.name}
          line={`${each.maker} • ${each.line}`}
          onOpen={() => onEntry.onOpen(each)}
          end={each.installed ? installedBadge : plus(each.name, () => onEntry.onInstall(each))}
        />
      )),
      ...items.map((each) => (
        <Pick
          key={each.key}
          mark={<PluginMark item={{ ...each, logo: each.catalog, icon: each.icon }} />}
          name={each.name}
          line={each.description || each.detail}
          onOpen={() => onOpen(each.key)}
          end={installedBadge}
        />
      )),
      ...remote.map((each) => (
        <Pick
          key={each.key}
          mark={<PluginMark item={{ kind: each.kind, name: "", detail: each.mark, icon: each.icon }} exact />}
          name={each.name}
          line={[each.publisher, each.form ? each.description || each.how : each.why].filter(Boolean).join(" • ")}
          end={each.in_library ? installedBadge : each.form && plus(each.name, () => onAdd(firstOf({ ...each, form: each.form! }), () => markHeld(kind, each.key)))}
        />
      )),
    ];
    return { rows, hasRemote: remote.length > 0, loading: liveHits === null, error: sourceError };
  };

  if (loading && modHits.length === 0) return <Loading />;
  const skills = renderSection("skill", state.skills, state.skillError);
  const servers = renderSection("server", state.servers, state.serverError);
  const anyRows = modHits.length > 0 || skills.rows.length > 0 || servers.rows.length > 0;
  const anyLoading = skills.loading || servers.loading;

  return (
    <div className="flex flex-col gap-9.5">
      {modHits.length > 0 && (
        <Category title="Integrations">
          <PickGrid>
            {modHits.map((mod) => (
              <Pick
                key={mod.id}
                mark={<ModMark mod={mod} />}
                name={mod.name}
                line={`${mod.maker || "Brigadier"} • ${mod.line}`}
                onOpen={() => onOpenMod(mod.id)}
                end={mod.installed ? installedBadge : plus(mod.name, () => onInstallMod(mod))}
              />
            ))}
          </PickGrid>
        </Category>
      )}
      {(skills.rows.length > 0 || skills.error || skills.loading) && (
        <Category title="Skills">
          {skills.rows.length > 0 && <PickGrid>{skills.rows}</PickGrid>}
          {skills.loading && <Loading />}
          <ErrorLine error={skills.error} />
        </Category>
      )}
      {(servers.rows.length > 0 || servers.error || servers.loading) && (
        <Category title="MCPs">
          {servers.rows.length > 0 && <PickGrid>{servers.rows}</PickGrid>}
          {servers.loading && <Loading />}
          <ErrorLine error={servers.error} />
        </Category>
      )}
      {!anyRows && !anyLoading && !skills.error && !servers.error && (
        <p className="py-6 text-center text-label text-quiet-foreground">Nothing matches “{asked}”.</p>
      )}
      {(skills.hasRemote || servers.hasRemote) && (
        <p className="text-xs text-faint-foreground">Results from the MCP Registry and skills.sh aren't reviewed by Brigadier: install only what you trust.</p>
      )}
    </div>
  );
}

/** Grey rows while a search is out: six, in the grid's two columns. */
function Loading() {
  return (
    <div role="status" aria-label="Searching" className="contents">
      <PickGrid>
        {[0, 1, 2, 3, 4, 5].map((at) => (
          <div key={at} className="flex items-center gap-3 px-2 py-2.75">
            <Skeleton className="size-9 shrink-0" />
            <div className="flex flex-1 flex-col gap-1.5">
              <Skeleton className="h-3 w-24" />
              <Skeleton className={at % 3 === 1 ? "h-3 w-56" : "h-3 w-44"} />
            </div>
            <Skeleton className="h-8 w-14 rounded-full" />
          </div>
        ))}
      </PickGrid>
    </div>
  );
}
