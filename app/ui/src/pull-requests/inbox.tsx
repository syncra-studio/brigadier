import { useEffect, useState } from "react";

import { Button } from "../components/button";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "../components/context-menu";
import { cx } from "../components/cx";
import { EmptyState } from "../components/empty-state";
import { TooltipIconButton } from "../components/icon-button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from "../components/menu";
import { RowAction, RowActionsSlot } from "../components/row-action";
import { ScrollFade } from "../components/scroll-fade";
import { Segmented } from "../components/segmented";
import { Select } from "../components/select";
import { Skeleton } from "../components/skeleton";
import { ask, useDaemon } from "../daemon";
import { Check, DotsHorizontal, MagnifyingGlassSearch, Reload, XCircleFilled } from "../icons";
import { Pin, SettingsSlider } from "../icons/sidebar";
import { Avatar, StateIcon } from "../landing/pr-parts";
import { Login } from "../projects/settings";
import { useStored } from "../sidebar/sidebar";
import { age, PrRowItems } from "./row-menu";
import { openPrPage, pastedRef, pinned, type PrRow } from "./route";
import { SECTIONS, useSections, type View } from "./sections";

/*
 * The Pull Requests page's list tab [D241 D243]: Open / Closed, the filter menu (which sections show, and the view), a
 * search that takes GitHub's qualifiers (label:bug) or a pasted link, the Project and Account menus, then Pinned, Authored
 * by me, Needs my review, Needs my team's review and, with Open, Recently merged (words: every PR you're in, as Found);
 * each row its repo, head → base and a checks dot, its "…" and right-click its menu. A pick opens the PR in its tab. The filters are kept.
 * In a session's Pull requests tab [D314] it's the list alone, preset to the session's project, a pick opening the PR's own tab.
 */

type State = "open" | "closed";
type Show = "all" | "pinned" | (typeof SECTIONS)[number]["id"];
type Filters = { state: State; words: string; project: string; account?: string; show?: Show };
/** A Pull requests tab's: its filters kept under `key`, first `preset`; its project's account until one is picked, null for
 *  none; `open` takes a pick. */
export type InboxTab = { key: string; preset: Partial<Filters>; account: string | null; open: (ref: string) => void };
type Scopes = { accounts: string[]; projects: { id: string; name: string; repos: string[] }[] };

export const ALL = "all";
const STATES: Record<State, string> = { open: "is:open", closed: "is:closed is:unmerged" };
const FOUND = { id: "found", title: "Found", query: "involves:@me" };
const SHOWS: { value: Show; label: string }[] = [{ value: "all", label: "Everything" }, { value: "pinned", label: "Pinned" }, ...SECTIONS.map((each) => ({ value: each.id, label: each.title }))];
const CHECKS: Record<string, [string, string]> = {
  success: ["bg-success", "Checks passed"],
  failure: ["bg-destructive", "Checks failing"],
  error: ["bg-destructive", "Checks failing"],
  pending: ["bg-warning", "Checks running"],
  expected: ["bg-warning", "Checks running"],
};
const compact = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });

export function PrInbox({ tab }: { tab?: InboxTab }) {
  const [filters, setFilters] = useStored<Filters>(tab?.key ?? "pullRequests.inbox", { state: "open", words: "", project: ALL, ...tab?.preset });
  const open = (row: PrRow | string) => (tab ? tab.open(typeof row === "string" ? row : row.ref) : openPrPage(row));
  const set = (next: Partial<Filters>) => setFilters({ ...filters, ...next });
  const [view, setView] = useStored<View>("pullRequests.view", "detailed");
  const pinnedRows = pinned.use();
  const show = filters.show ?? "all";
  // Merged PRs live under Closed: a kept Merged state, from before Open or Closed, and Show's Recently merged read as Closed.
  const state: State = filters.state === "closed" || (filters.state as string) === "merged" || show === "merged" ? "closed" : "open";
  const words = useSettled(filters.words.trim());
  const { scopes, project, account, repos, scoped, as } = useScoped(filters, tab ? tab.account : ALL);
  // Recently merged is merged PRs, so under Closed only, beside the closed unmerged. Words search every PR you're in, as one section, unless one is picked.
  const searched = words && (show === "all" || show === "pinned") ? [FOUND] : SECTIONS.filter((each) => (each.id !== "merged" || state === "closed") && (show === "all" || show === each.id));
  const queries = scopes && scoped ? searched.map((each) => [each.id !== "merged" && STATES[state], each.query, repos, words].filter(Boolean).join(" ")) : [];
  const { daemon } = useDaemon();
  const { read, reading, again } = useSections(queries, as);
  const busy = reading || (Boolean(daemon) && !scopes);
  // A PR that's in an earlier section isn't listed again (two accounts: authored by one, asked of the other); Pinned first.
  const seen = new Set<string>();
  // Closed with the merged, as Recently merged is; none while words search.
  const pinnedHere = pinnedRows.filter((row) => {
    if (words || (row.state !== "open") !== (state === "closed")) return false;
    return inProject(row, project);
  });
  const pins = show === "all" || show === "pinned" ? [{ id: "pinned", title: "Pinned", rows: pinnedHere.filter((row) => seen.add(row.ref)), more: false, error: null }] : [];
  const found = searched.map((each, i) => {
    const got = read?.found[queries[i]!];
    const rows = got?.prs.filter((row) => !seen.has(row.ref) && seen.add(row.ref));
    return { id: each.id, title: each.title, rows, more: !!got?.next, error: got?.error ?? null };
  });
  const sections = [...pins, ...found];
  // A pinned PR read again keeps its row as it is now, so its state and menu aren't the ones it was pinned with.
  useEffect(() => {
    const fresh = new Map(Object.values(read?.found ?? {}).flatMap((each) => each?.prs ?? []).map((row) => [row.ref, row]));
    const now = pinned.get();
    const next = now.map((row) => fresh.get(row.ref) ?? row);
    if (next.some((row, i) => JSON.stringify(row) !== JSON.stringify(now[i]))) pinned.set(next);
  }, [read]);
  const loading = !scopes || (scoped && !read?.error && sections.some((each) => !each.rows));
  // A failed refresh leaves the rows it had in place, as the sidebar does [D262].
  const failed = sections.every((each) => !each.rows?.length) ? (read?.error ?? (found.length && found.every((each) => each.error) ? found[0]!.error : null)) : null;
  return (
    // Under its tab bar, the page's or the session's.
    <main className="relative flex min-h-0 flex-1 flex-col">
      <ScrollFade side="top" />
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto scroll-gutter">
        <div className="flex w-full flex-col gap-5 px-6 pt-8 pb-12">
          <header className="flex items-center gap-4">
            <h1 className="min-w-0 flex-1 text-page-title font-medium">Pull Requests</h1>
            <Segmented
              label="State"
              value={state}
              onChange={(next) => set({ state: next, ...(next === "open" && show === "merged" && { show: "all" }) })}
              options={[
                { value: "open", label: "Open" },
                { value: "closed", label: "Closed" },
              ]}
            />
            {/* Which sections show, then the view; lit while it shows less than everything. */}
            <DropdownMenu modal={false}>
              <DropdownMenuTrigger render={<TooltipIconButton size="icon-sm" tooltip="Filter and view" className={cx(show !== "all" && "text-link")}><SettingsSlider /></TooltipIconButton>} />
              <DropdownMenuContent align="end" className="w-56">
                <DropdownMenuLabel variant="heading">Show</DropdownMenuLabel>
                <DropdownMenuRadioGroup value={show} onValueChange={(next: Show) => set({ show: next, ...(next === "merged" && { state: "closed" }) })}>
                  {SHOWS.map((each) => (
                    <DropdownMenuRadioItem key={each.value} value={each.value} indicator={<Check className="size-icon-md" />}>
                      {each.label}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
                <DropdownMenuSeparator />
                <DropdownMenuLabel variant="heading">View</DropdownMenuLabel>
                <DropdownMenuRadioGroup value={view} onValueChange={(next: View) => setView(next)}>
                  <DropdownMenuRadioItem value="compact" indicator={<Check className="size-icon-md" />}>Compact</DropdownMenuRadioItem>
                  <DropdownMenuRadioItem value="detailed" indicator={<Check className="size-icon-md" />}>Detailed</DropdownMenuRadioItem>
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
            {/* Spins over every read, the menus' first too; a press during one does nothing. */}
            <TooltipIconButton tooltip={busy ? "Refreshing…" : "Refresh"} size="icon-sm" disabled={!daemon || !queries.length} aria-busy={busy} onClick={() => busy || again()}>
              <Reload className={cx(busy && "animate-spin motion-reduce:animate-none")} />
            </TooltipIconButton>
          </header>
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex h-nav-search min-w-0 flex-1 basis-64 items-center gap-2 rounded-capsule border border-fill-active bg-fill px-3 has-focus-visible:focus-ring">
              <MagnifyingGlassSearch aria-hidden className="size-icon-md shrink-0 text-quiet-foreground" />
              <input
                aria-label="Search pull requests"
                placeholder="Search, label:bug, or paste a PR link"
                value={filters.words}
                autoComplete="off"
                autoCorrect="off"
                spellCheck={false}
                className="min-w-0 flex-1 cursor-text bg-transparent text-sm outline-none placeholder:text-faint-foreground"
                onChange={(event) => {
                  // A pasted link opens its PR at once, as the sidebar's search does [D160].
                  const ref = pastedRef(event.target.value);
                  if (ref) open(ref);
                  else set({ words: event.target.value });
                }}
                onKeyDown={(event) => {
                  if (event.key !== "Escape" || !filters.words) return;
                  event.stopPropagation();
                  set({ words: "" });
                }}
              />
              {filters.words && (
                <button type="button" aria-label="Clear search" className="flex shrink-0 cursor-pointer items-center rounded-capsule text-faint-foreground hover:text-foreground focus-visible:focus-ring" onClick={() => set({ words: "" })}>
                  <XCircleFilled className="size-icon-sm" />
                </button>
              )}
            </label>
            <Select
              label="Project"
              value={project ? project.id : ALL}
              onChange={(id) => set({ project: id })}
              options={[
                { value: ALL, label: "All projects", shown: "Project: All" },
                ...(scopes?.projects ?? []).map((each) => ({
                  value: each.id,
                  label: each.name,
                  shown: `Project: ${each.name}`,
                  hint: each.repos.length ? each.repos.join(", ") : "No connected git host repository",
                })),
              ]}
            />
            {/* Connected host accounts, each with its picture and login. */}
            <Select
              label="Account"
              value={account}
              align="end"
              onChange={(login) => set({ account: login })}
              options={[{ value: ALL, label: "All accounts" }, ...(scopes?.accounts ?? []).map((login) => ({ value: login, label: <Login login={login} /> }))]}
            />
          </div>
          {!scoped ? (
            <EmptyState variant="centered" title="No connected git host repository" detail={`${project!.name} isn't on a connected git host`} className="py-16" />
          ) : failed ? (
            <div className="flex flex-col items-center gap-3 py-16 text-center">
              <EmptyState variant="centered" title="Unable to load pull requests" detail={failed} />
              <Button variant="outline" size="sm" onClick={() => busy || again()}>
                Try again
              </Button>
            </div>
          ) : loading ? (
            <div aria-label="Loading pull requests" className="flex flex-col gap-5 pt-2">
              {[0, 1, 2].map((i) => (
                <div key={i} className="flex flex-col gap-2 px-3">
                  <Skeleton className="h-4 w-3/5" />
                  <Skeleton className="h-3 w-2/5" />
                </div>
              ))}
            </div>
          ) : sections.every((each) => !each.rows?.length) ? (
            <EmptyState variant="centered" title="No pull requests" detail={words || project || account !== ALL ? "None match these filters" : `You have no ${state} pull requests`} className="py-16" />
          ) : (
            sections.map(
              (each) =>
                !!each.rows?.length && (
                  <section key={each.id} className="flex flex-col gap-1">
                    {/* One section picked: its rows alone. */}
                    {show === "all" && (
                      <h2 className="flex items-center gap-2 px-3 text-sm text-quiet-foreground">
                        {each.id === "pinned" && <Pin className="size-icon-sm" />}
                        {each.title}
                        <span className="text-faint-foreground">
                          {each.rows.length}
                          {each.more && "+"}
                        </span>
                      </h2>
                    )}
                    {each.error && <p className="px-3 text-xs text-destructive">{each.error}</p>}
                    <ul className="flex flex-col">
                      {each.rows.map((row) => (
                        <InboxRow key={row.ref} row={row} view={view} onOpen={() => open(row)} onChanged={again} />
                      ))}
                    </ul>
                  </section>
                ),
            )
          )}
        </div>
      </div>
    </main>
  );
}

/** A PR in the list: Detailed, its state, title, checks and size over its author, age, repo #n and head → base; Compact, one
 *  line of them. Its "…" over its end while hovered, and a right-click, open its menu. */
function InboxRow({ row, view, onOpen, onChanged }: { row: PrRow; view: View; onOpen: () => void; onChanged: () => void }) {
  const repo = row.ref.split("#")[0]!.split("/").slice(1).join("/");
  const checks = row.checks ? CHECKS[row.checks] : undefined;
  const dot = checks && <span role="img" aria-label={checks[1]} title={checks[1]} className={cx("size-1.5 shrink-0 rounded-full", checks[0])} />;
  const state = <StateIcon state={row.state === "open" && row.draft ? "draft" : row.state} className={cx(view === "detailed" && "pt-0.5")} />;
  const items = <PrRowItems row={row} onOpen={onOpen} onChanged={onChanged} />;
  return (
    <ContextMenu>
      <ContextMenuTrigger render={<li className="group/row relative" />}>
        {view === "compact" ? (
          <button type="button" onClick={onOpen} className="flex w-full cursor-pointer items-center gap-3 rounded-row ps-3 pe-10 py-1.5 text-start group-hover/row:bg-fill focus-visible:focus-ring">
            {state}
            <span className="min-w-0 flex-1 truncate text-sm text-foreground">{row.title}</span>
            <span className="shrink-0 text-xs text-faint-foreground">
              {repo} #{row.number}
            </span>
            {dot}
            {row.createdAtMs && <span className="w-7 shrink-0 text-end text-xs tabular-nums text-faint-foreground">{age(row.createdAtMs)}</span>}
          </button>
        ) : (
          <button type="button" onClick={onOpen} className="flex w-full cursor-pointer gap-3 rounded-row ps-3 pe-10 py-2.5 text-start group-hover/row:bg-fill focus-visible:focus-ring">
            {state}
            <span className="flex min-w-0 flex-1 flex-col gap-1">
              <span className="flex min-w-0 items-center gap-3">
                <span className="min-w-0 flex-1 truncate text-sm text-foreground">{row.title}</span>
                {dot}
                {row.additions != null && (
                  <span className="shrink-0 text-xs tabular-nums">
                    <span className="text-success">+{compact.format(row.additions)}</span> <span className="text-destructive">−{compact.format(row.deletions ?? 0)}</span>
                  </span>
                )}
              </span>
              <span className="flex min-w-0 items-center gap-1.5 text-xs whitespace-nowrap text-faint-foreground">
                <Avatar login={row.author ?? null} size="size-4" />
                <span>{row.author ?? "ghost"}</span>
                {row.createdAtMs && <span>· {age(row.createdAtMs)}</span>}
                <span>
                  · {repo} #{row.number}
                </span>
                {row.head && (
                  <span className="min-w-0 truncate font-mono">
                    · {row.head} → {row.base}
                  </span>
                )}
              </span>
            </span>
          </button>
        )}
        <RowActionsSlot thread className="end-3">
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger render={<RowAction thread aria-label={`Actions for ${row.title}`} />}>
              <DotsHorizontal />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">{items}</DropdownMenuContent>
          </DropdownMenu>
        </RowActionsSlot>
      </ContextMenuTrigger>
      <ContextMenuContent>{items}</ContextMenuContent>
    </ContextMenu>
  );
}

const SCOPES_TTL_MS = 60_000;
let scopesCache: { value: Scopes; at: number } | null = null;
let scopesPending: Promise<Scopes | null> | null = null;

function fetchScopes(): Promise<Scopes | null> {
  if (scopesCache && Date.now() - scopesCache.at < SCOPES_TTL_MS) return Promise.resolve(scopesCache.value);
  if (!scopesPending) {
    scopesPending = new Promise<Scopes | null>((resolve) => {
      ask({ op: "run", args: ["host", "@", "scopes"] }, (reply) => {
        scopesPending = null;
        if (reply.ok) {
          const next: Scopes = { accounts: reply.accounts, projects: reply.projects };
          scopesCache = { value: next, at: Date.now() };
          resolve(next);
        } else {
          resolve(null);
        }
      });
    });
  }
  return scopesPending;
}

/** A kept Project and Account pick read against `host @ scopes`: one that's gone (a project removed, an account signed
 *  out) reads as all; with no account picked, `fallback`. `repos` and `as` narrow the search to them. */
export function useScoped(pick: { project: string; account?: string }, fallback: string | null) {
  const scopes = useScopes();
  const project = scopes?.projects.find((each) => each.id === pick.project);
  const picked = pick.account ?? fallback;
  const account = !picked || (scopes && !scopes.accounts.includes(picked)) ? ALL : picked;
  const repos = project ? project.repos.map((repo) => `repo:${repo}`).join(" ") : "";
  const scoped = !project || project.repos.length > 0;
  return { scopes, project, account, repos, scoped, as: account === ALL ? [] : ["--as", account] };
}

/** Whether a PR is in one of `project`'s repositories; every PR is with none picked. */
export function inProject(row: PrRow, project: Scopes["projects"][number] | undefined): boolean {
  if (!project) return true;
  const hostPath = row.ref.split("#")[0]!;
  const path = hostPath.split("/").slice(1).join("/");
  return project.repos.includes(hostPath) || project.repos.includes(path);
}

/** The menus' choices, Rust's `host @ scopes`: signed-in accounts and each project's repositories, cached in memory. */
export function useScopes(): Scopes | null {
  const { daemon } = useDaemon();
  // The last read at once, so a revisit doesn't wait on it to ask for its rows [D262].
  const [scopes, setScopes] = useStored<Scopes | null>("pullRequests.scopes", null);
  useEffect(() => {
    if (!daemon) return;
    if (scopesCache && Date.now() - scopesCache.at < SCOPES_TTL_MS) {
      if (scopes !== scopesCache.value) setScopes(scopesCache.value);
      return;
    }
    let live = true;
    void fetchScopes().then((next) => {
      if (!live) return;
      // Unread, the menus offer All alone and the search still goes.
      setScopes(next ?? scopes ?? { accounts: [], projects: [] });
    });
    return () => {
      live = false;
    };
  }, [daemon]);
  return scopesCache?.value ?? scopes;
}

/** `value` once it has held still for 400ms, as the sidebar's search waits. */
export function useSettled(value: string): string {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const wait = setTimeout(() => setSettled(value), 400);
    return () => clearTimeout(wait);
  }, [value]);
  return settled;
}
