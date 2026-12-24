import { dismissal, dismissArgs, inPullRepos, type LivePull, livePulls, mergePullUnits, normalizePullStates, normPullRef, parsePullRead, prRowOf, PULL_PREFS, pullReadKey, type pullReads, pullsQuery, type SeenPull, wholeSha } from "./live-folders";
import { pastedRef } from "./prs";
import type { PullRequest } from "./pull-requests";
import type { Row } from "./rows";
import type { PullFilter, PullFolderPrefs, SpaceCommand } from "./spaces";

/* What a Pull requests folder is about, for both apps: what it searches, the chats whose own it lists, its rows and what it says of their read. */

/** A project's repositories, in the order Rust's `host @ scopes` gives the projects: a kept search is found by its words. */
export type RepoScope = { id: string; repos: string[] };

/** The one project a folder is set to, while it's still there. */
export const pickedScope = <T extends RepoScope>(prefs: PullFolderPrefs, projects: readonly T[] | undefined): T | undefined =>
  prefs.project && prefs.project !== "all" ? projects?.find((each) => each.id === prefs.project) : undefined;

/** The repositories a folder searches, those of the projects `inside` its space unless it's set to others; none, with all, is any. */
export function pullRepos(prefs: PullFolderPrefs, projects: readonly RepoScope[], inside: (project: string) => boolean): string[] {
  if (prefs.project === "all") return prefs.filter !== "all" || prefs.query?.trim() ? [] : projects.flatMap((each) => each.repos);
  return pickedScope(prefs, projects)?.repos ?? projects.filter((each) => inside(each.id)).flatMap((each) => each.repos);
}

/**
 * Whether a folder's search of `repos` is sure to list a chat's pull request, as its account's own: it shows before the
 * host's index has it. `accounts`: those signed in, each `forge:host:login`, as Rust's `host @ scopes` gives them.
 */
export function ownPulls(prefs: PullFolderPrefs, repos: readonly string[], accounts: readonly string[] = []): (pull: LivePull) => boolean {
  const pick = prefs.account?.trim().toLowerCase();
  const all = accounts.map((each) => {
    const key = each.toLowerCase(), from = key.indexOf(":"), to = key.lastIndexOf(":");
    return { key, forge: key.slice(0, from), host: key.slice(from + 1, to), login: key.slice(to + 1) };
  });
  const mine = pick ? all.filter(({ key, forge, login }) => [key, `${forge}:${login}`, login].includes(pick)) : all;
  // Where a pick names several, only Rust can tell which it searches as.
  if (prefs.query?.trim() || prefs.filter === "review" || (pick && mine.length > 1)) return () => false;
  return ({ ref, url, author }) => {
    const host = normPullRef(ref, url).split("/")[0];
    return mine.some((each) => each.host === host && each.login === author?.toLowerCase()) && (!repos.length || inPullRepos(ref, repos));
  };
}

/** The chats whose pull requests a folder can list, `picked` its one project; a worker's go where its lead is, after the leads' own. */
export function pullChats<T extends Pick<Row, "id" | "prs" | "archived" | "worker">>(rows: readonly T[], prefs: PullFolderPrefs, picked: RepoScope | undefined, inside: (chat: T) => boolean): T[] {
  const by = new Map(rows.map((row) => [row.id, row]));
  const chats = rows.flatMap((row) => {
    if (!row.prs?.prs.length || row.archived) return [];
    const lead = row.worker ? by.get(row.worker.root) : row;
    if (!lead || lead.archived || !(picked || prefs.project === "all" || inside(lead))) return [];
    if (!picked) return [row];
    const prs = row.prs.prs.filter((pr) => {
      const ref = pr.url && pastedRef(pr.url);
      return Boolean(ref && inPullRepos(ref, picked.repos));
    });
    return prs.length ? [{ ...row, prs: { ...row.prs, prs } }] : [];
  });
  return [...chats.filter((row) => !row.worker), ...chats.filter((row) => row.worker)];
}

/** What a folder reads, `scopes` being its computer's repositories (null until read) and `inside` its space's projects; `scoped`: its one project has a repository to search. */
export function pullsAbout(prefs: PullFolderPrefs, scopes: { projects: readonly RepoScope[] } | null | undefined, inside: (project: string) => boolean) {
  const picked = pickedScope(prefs, scopes?.projects);
  const scoped = !picked || picked.repos.length > 0;
  const repos = scopes ? pullRepos(prefs, scopes.projects, inside) : [];
  return { picked, scoped, repos, query: scopes && scoped ? pullsQuery(prefs, repos, prefs.project === "all") : null };
}

/** The searches a folder's one read `key` is made of. */
export function pullUnits(key: string): string[] {
  const { queries, account } = parsePullRead(key);
  return queries.map((query) => pullReadKey(query, account));
}

/** Where a folder's read stands: all it found, or a part (`lowerBound`) with more to load or a search still out. */
export function pullsStand(reads: Pick<ReturnType<typeof pullReads>, "units" | "rowAts" | "isLoadingMore">, key: string, units: string[] = pullUnits(key)) {
  const { found, loaded, allOk, hasMore, rowAt } = mergePullUnits(key, units, reads.units, reads.rowAts);
  return { found: found ?? undefined, loaded, hasMore, rowAt, loadingMore: units.some(reads.isLoadingMore), complete: allOk && !hasMore && !found?.error && !found?.authIssue, lowerBound: hasMore || !allOk };
}
export type PullsStand = ReturnType<typeof pullsStand>;

/** A folder's rows: what its search found and its `chats` have, each as last read, a page's newer read (`seen`) too. */
export const folderPulls = (chats: Parameters<typeof livePulls>[0], prefs: PullFolderPrefs, repos: readonly string[], accounts: readonly string[] | undefined, stand: Pick<PullsStand, "found" | "hasMore" | "rowAt"> | null, seen?: ReadonlyMap<string, SeenPull>): LivePull[] =>
  livePulls(chats, stand?.found?.prs ?? [], prefs, { rowAt: stand?.rowAt, seen, own: ownPulls(prefs, repos, accounts), wholeAt: stand?.hasMore ? null : stand?.found?.okAt });

/** A pull request's page as the folders' rows take it, by its key among them; none where it was never read whole. */
export function seenPull(pr: PullRequest): [key: string, seen: SeenPull] | null {
  const row = prRowOf(pr);
  const at = pr.checkedAtMs ?? 0;
  if (!row || at <= 0) return null;
  const failing = pr.checks.filter((each) => each.state === "failed").map((each) => ({ name: each.name, url: each.url }));
  const viewer = pr.viewer?.trim().toLowerCase();
  const asked = viewer ? pr.reviewers.some((each) => each.state === "requested" && each.login.toLowerCase() === viewer) : undefined;
  return [normPullRef(row.ref, row.url), { row, at, sha: wholeSha(pr.head), failed: failing.length, failedCheckItems: row.checks != null ? failing : undefined, asked }];
}

/** Whether `prefs` narrows or changes the default open-involved folder. */
export function isPullsFiltered(prefs: PullFolderPrefs): boolean {
  const states = normalizePullStates(prefs.states);
  return (
    prefs.filter !== PULL_PREFS.filter ||
    !prefs.includeDrafts ||
    states.length !== 1 ||
    states[0] !== "open" ||
    Boolean(prefs.query?.trim()) ||
    Boolean(prefs.project) ||
    Boolean(prefs.account)
  );
}

/** Visible count text for live folders and tiles: lower bound (`30+`) while incomplete, capped at `max` (`99+`), null at zero. */
export const pullCountText = (count: number, lowerBound: boolean, max?: number): string | null =>
  count <= 0 ? null : max != null && count > max ? `${max}+` : lowerBound ? `${count}+` : String(count);

/** A quiet line under a folder's rows; `does`, what pressing it asks for. */
export type PullsLine = { key: "unscoped" | "more" | "offline" | "loading" | "none" | "stale"; words: string; does?: "more" | "again" };

/** What a folder says under its `count` rows: more to load, none, or how their read went. */
export function pullsLines(prefs: PullFolderPrefs, count: number, at: { scoped: boolean; read: boolean; complete: boolean; hasMore: boolean; loadingMore: boolean; online: boolean; stale: string | null }): PullsLine[] {
  if (!at.scoped) return [{ key: "unscoped", words: "No connected git host repository" }];
  const lines: PullsLine[] = at.hasMore ? [{ key: "more", words: at.loadingMore ? "Loading more…" : "Load more", does: at.loadingMore || !at.online ? undefined : "more" }] : [];
  if (at.stale) return [...lines, { key: "stale", words: at.stale, does: at.online ? "again" : undefined }];
  if (!at.online) return [...lines, { key: "offline", words: "Offline" }];
  if (count || at.hasMore) return lines;
  if (!at.read) return [{ key: "loading", words: "Loading…" }];
  return at.complete ? [{ key: "none", words: isPullsFiltered(prefs) ? "None match these filters" : "No pull requests" }] : [];
}

const edit = (id: string, args: string[], to: (prefs: PullFolderPrefs) => Partial<PullFolderPrefs>): SpaceCommand => [
  ["folder", "pulls", id, ...args],
  { pulls: (all) => ({ ...all, [id]: { ...PULL_PREFS, ...all[id], ...to(all[id] ?? PULL_PREFS) } }) },
];

/** Each change to a folder's filters and dismissed ones, by its id. */
export const pullCommands = {
  filter: (id: string, filter: PullFilter) => edit(id, ["filter", filter], () => ({ filter })),
  drafts: (id: string, on: boolean) => edit(id, ["drafts", on ? "on" : "off"], () => ({ includeDrafts: on })),
  set: (id: string, patch: Partial<Omit<PullFolderPrefs, "dismissed">>) => edit(id, ["set", JSON.stringify(patch)], () => patch),
  dismiss: (id: string, pull: LivePull) => edit(id, dismissArgs(pull), (prefs) => ({ dismissed: { ...prefs.dismissed, [pull.ref]: dismissal(pull) } })),
  restore: (id: string) => edit(id, ["restore", "all"], () => ({ dismissed: {} })),
};
