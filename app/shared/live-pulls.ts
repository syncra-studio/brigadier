import { inPullRepos } from "./live-folders";
import { pastedRef } from "./prs";
import type { Row } from "./rows";
import type { PullFolderPrefs } from "./spaces";

/* What a Pull requests folder is about, for both apps: the repositories it searches, and the chats whose own it lists. */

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
