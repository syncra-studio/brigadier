import { useEffect, useMemo } from "react";

import { showToast } from "../components/toast";
import { connected, useDaemonStatus, view } from "../daemon";
import { newSession } from "../home/start";
import { warmAvatars } from "../landing/pr-parts";
import { errorText, run, store } from "../onboarding/api";
import { activeSpace } from "../sidebar/active";
import { tintOf } from "../sidebar/row";
import { setSpaceHere } from "../sidebar/here";
import { draftSpace, keepDraft, putProject } from "../sidebar/spaces";
import { ADD_WORDS, cloneUrl, folderFromUrl, SHORTHAND } from "../../../shared/projects";
import { baseName, holdProject, keepInSidebar, newProjectId, type Project, type Shown, useProjects } from "./projects";
import { daemonSource, type GitHub, type GitIdentity, openAddProject, showProject } from "./store";

/*
 * Adding a project with no form [NH-1.8]: projects not added yet are further down every list of projects (those on
 * this computer, your GitHub repositories, those out of the sidebar). Choosing one adds it at once under an id made here,
 * shows its space as pending and lands there; what's rare (git's name and email, a failure) is asked in that space,
 * under its header, by id [D30, D165, D168].
 */

/** One project not added yet, or out of the sidebar, as every list shows it. */
export type Candidate = {
  key: string;
  kind: "folder" | "github" | "clone" | "path" | "hidden";
  name: string;
  /** Its grey end: the folder it's in, its owner. */
  hint: string;
  /** "folder" and "path": where it is. */
  path?: string;
  /** "github" and "clone": `owner/name` or the URL typed. */
  repo?: string;
  account?: string;
  /** "hidden": the project out of the sidebar. */
  project?: Project;
};

const around = store<{ found?: string[]; github?: GitHub; parent?: string }>({});
let looking = false;

/** Reads the projects on this computer and your GitHub repositories again, the last answer staying meanwhile. */
function lookAround(): void {
  if (looking) return;
  looking = true;
  void Promise.allSettled([daemonSource.history(), daemonSource.github()]).then(([history, github]) => {
    looking = false;
    const was = around.get();
    around.set({
      found: history.status === "fulfilled" ? history.value.found : (was.found ?? []),
      parent: history.status === "fulfilled" ? history.value.parent : was.parent,
      github: github.status === "fulfilled" ? github.value : was.github,
    });
    const { github: now } = around.get();
    if (now && "repos" in now) warmAvatars(new Set(now.repos.flatMap((each) => each.account ?? [])));
  });
}

const ownerOf = (repo: string) => repo.split("/")[0]!;

/** Each daemon reads the GitHub list once it's up, and its accounts' pictures load, so the first look shows both at once [D678, D627]. */
export function useWarmProjects(): void {
  const pid = useDaemonStatus().daemon?.pid;
  useEffect(() => {
    if (pid) run(["projects", "warm"]).then(lookAround, () => {});
  }, [pid]);
}

const TINT_ORDER = [4, 2, 7, 5, 6, 8, 9, 1, 0, 3] as const;

/** The first colour no space or project uses (0–9, as `TAGS`), Sky when all are: a new space's. */
export function nextProjectTint(projects: readonly Pick<Project, "name" | "colour">[]): number {
  const used = new Set(projects.map((each) => tintOf(each)));
  return TINT_ORDER.find((index) => !used.has(index)) ?? 4;
}

const isUrl = /^(https?:\/\/|git@|ssh:\/\/)|github\.com[/:]/i;
/** A folder's path: a home one, or a full one as any system writes it. */
export const isPath = /^(~|\/|\\\\|[a-z]:[\\/])/i;
const parentName = (path: string) => baseName(path.replace(/[\\/][^\\/]+[\\/]*$/, ""));

/** What a typed URL or path adds, offered first. */
function typedCandidate(typed: string): Candidate | undefined {
  if (isPath.test(typed)) return { key: `path:${typed}`, kind: "path", name: baseName(typed), hint: parentName(typed), path: typed };
  if (!isUrl.test(typed)) return undefined;
  const at = typed.match(/github\.com[/:]([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i);
  const repo = at ? `${at[1]}/${at[2]}` : typed;
  return { key: `clone:${typed}`, kind: "clone", name: folderFromUrl(repo), hint: at ? at[1]! : "", repo };
}

/** A candidate as its row reads: a pasted URL says it clones. */
export const labelOf = (candidate: Candidate) => (candidate.kind === "clone" ? ADD_WORDS.clone(candidate.name) : candidate.name);

type Sections = { first?: Candidate; sections: [string, Candidate[]][]; order: Candidate[]; note?: string; loading: boolean };

/** Every project not added yet matching `query`, in its section: on this computer, on GitHub, out of the sidebar. */
export function useCandidates(query: string, hidden = true): Sections {
  const { found, github } = around.use();
  const projects = useProjects();
  useEffect(lookAround, []);
  return useMemo(() => {
    const typed = query.trim();
    const needle = typed.toLowerCase();
    const has = (...texts: (string | null | undefined)[]) => texts.some((text) => text?.toLowerCase().includes(needle));
    const added = new Set((projects ?? []).flatMap((each) => [each.folder, baseName(each.folder).toLowerCase()]));
    const here = (found ?? [])
      .filter((path) => !added.has(path) && has(baseName(path)))
      .map((path): Candidate => ({ key: `folder:${path}`, kind: "folder", name: baseName(path), hint: parentName(path), path }));
    // One a few accounts see is listed once.
    const mine = (github && "repos" in github ? github.repos : []).filter((each) => !added.has(folderFromUrl(each.name).toLowerCase()));
    const seen = new Set<string>();
    const repos = mine
      .filter((each) => has(each.name, each.description) && !seen.has(each.name) && (seen.add(each.name), true))
      .map((each): Candidate => ({ key: `github:${each.name}`, kind: "github", name: folderFromUrl(each.name), hint: ownerOf(each.name), repo: each.name, account: each.account }));
    const out = !hidden ? [] : (projects ?? [])
      .filter((each) => each.out_of_sidebar && !each.leaving && has(each.name))
      .toSorted((a, b) => b.added - a.added)
      .map((each): Candidate => ({ key: `hidden:${each.id}`, kind: "hidden", name: each.name, hint: "", project: each }));
    const first = typedCandidate(typed);
    const sections: [string, Candidate[]][] = [
      ["", first ? [first] : []],
      [ADD_WORDS.here, here],
      [ADD_WORDS.github, repos],
      [ADD_WORDS.hidden, out],
    ];
    const note = github && "gh" in github ? (github.gh === "missing" ? ADD_WORDS.noGh : ADD_WORDS.signedOut) : undefined;
    return { first, sections, order: sections.flatMap(([, list]) => list), note, loading: found === undefined };
  }, [query, found, github, projects, hidden]);
}

/** Where a clone or a new project goes: the folder most of yours are in. */
const parentFolder = () => around.get().parent ?? "~/Development/";
/** Where a repository, `owner/name` or a URL, is cloned. */
export const cloneDest = (repo: string) => `${parentFolder()}${folderFromUrl(repo.replace(/\.git$/i, ""))}`;

/** What a pending add is doing, and what it asks or why it failed, by the project's id. */
type Task = { doing: string; ask?: GitIdentity; error?: string };
const tasks = store<ReadonlyMap<string, Task>>(new Map());
const works = new Map<string, { doing: string; space: string; kept: Promise<boolean>; work: (who?: GitIdentity) => Promise<Project> }>();
export const useTask = (id: string) => tasks.use().get(id);

function setTask(id: string, task?: Task) {
  const next = new Map(tasks.get());
  if (task) next.set(id, task);
  else next.delete(id);
  tasks.set(next);
}

/** Git has no name and email to commit as: asked in the new space. */
class Asks extends Error {
  constructor(readonly who: GitIdentity) {
    super("identity");
  }
}

/** Runs a pending add again: Retry, or with git's name and email once asked. Its id stays, so nothing is made twice [D168]. */
export async function retryAdd(id: string, who?: GitIdentity): Promise<void> {
  const held = works.get(id);
  if (!held) return;
  setTask(id, { doing: held.doing });
  try {
    // Made already, its answer lost: only its place is left.
    const project = view.projects?.find((each) => each.id === id) ?? (await held.work(who));
    // Rust puts it in the first space: it's held in its own till that move shows, so it's never seen in another.
    if (await held.kept) void putProject(project, held.space);
    holdProject(id);
    works.delete(id);
    setTask(id);
  } catch (cause) {
    if (cause instanceof Asks) return setTask(id, { doing: held.doing, ask: cause.who });
    const error = errorText(cause);
    // Away, it stays pending and settles by id when the daemon is back.
    if (error === "disconnected") return setTask(id, { doing: held.doing, error: ADD_WORDS.offline });
    setTask(id, { doing: held.doing, error });
  }
}

/** Takes a pending or failed add away. */
export function dropAdd(id: string): void {
  works.delete(id);
  setTask(id);
  holdProject(id);
}

/** What to add: the folder at `folder`, git started in it first with `init` (in place, or in a new one), or `repo` cloned there, through gh with `github`. */
export type Picked = { folder: string; init?: "here" | "new"; repo?: string; github?: boolean; account?: string };

/** A pending add into `space`, shown there at once; its badge takes its colour from its name. */
function start({ folder, init, repo, github, account }: Picked, space = activeSpace()): string {
  const id = newProjectId();
  const name = repo?.replace(/\.git$/i, "");
  const args = name
    ? ["clone", github ? name : cloneUrl(repo!), "--to", folder, ...(github ? ["--github"] : []), ...(account ? ["--account", account] : [])]
    : init ? ["init", folder, ...(init === "here" ? ["--here"] : [])] : ["add", folder];
  // A new space is kept by what's added to it.
  const draft = draftSpace.get();
  holdProject(id, { id, name: baseName(folder), folder, trusted: true, setup: "", include: [], added: Date.now(), pending: true, space });
  works.set(id, {
    doing: name ? ADD_WORDS.cloning(name) : init === "new" ? ADD_WORDS.starting : ADD_WORDS.adding,
    space,
    kept: draft && draft.id !== space ? Promise.resolve(true) : keepDraft(),
    work: async (who) => {
      if (init) await withWho(folder, who);
      return (await run(["projects", ...args, "--id", id])).project as Project;
    },
  });
  void retryAdd(id);
  return id;
}

/** A new repository at `dest`: git's name and email first, asked in the space when git has none. */
async function withWho(dest: string, who?: GitIdentity) {
  if (who) {
    await daemonSource.identity(dest, who.name, who.email);
    // Git has one name and email: the other adds waiting on it go on too.
    for (const [id, task] of tasks.get()) if (task.ask) void retryAdd(id);
    return;
  }
  const known = await daemonSource.identity(dest);
  if (!known.set) throw new Asks(known);
}

/** Adds the folder at `path` after Rust's check: a repository or a folder of them as it is, git started in any other, one already added opens. */
async function addPath(path: string): Promise<string | null> {
  const check = await daemonSource.check(path);
  if (check.kind === "invalid") throw new Error(check.reason);
  if (check.kind === "missing") return start({ folder: check.path, init: "new" });
  if (check.kind !== "plain" && check.project_id) return check.project_id;
  return start(check.kind === "plain" ? { folder: check.path, init: "here" } : { folder: check.kind === "repo" ? check.repo : check.path });
}

/** Adds a candidate at once and gives its id; one out of the sidebar goes back in. */
async function addCandidate(candidate: Candidate): Promise<string | null> {
  if (candidate.project) {
    void keepInSidebar(candidate.project, true);
    return candidate.project.id;
  }
  if (candidate.kind === "folder" || candidate.kind === "path") return addPath(candidate.path!);
  const repo = candidate.repo!.replace(/\.git$/i, "");
  const { github } = around.get();
  return start({ folder: cloneDest(repo), repo: candidate.repo!, github: SHORTHAND.test(repo) && !(github && "gh" in github), account: candidate.account });
}

/** Adds the sheet's picks side by side into `space` and lands on the first; what's asked or fails is said there, by id. */
export function addPicks(picks: readonly Picked[], space: string): void {
  const ids = picks.map((each) => start(each, space));
  setSpaceHere(space);
  if (ids[0]) land(ids[0]);
}

/** Adds and lands; a failure says why in a toast. */
export async function addAndLand(candidate: Candidate, from?: DOMRect): Promise<string | null> {
  try {
    // One out of the sidebar goes back in as it shows.
    const id = candidate.project ? candidate.project.id : await addCandidate(candidate);
    if (id) land(id, from);
    return id;
  } catch (cause) {
    showToast(errorText(cause), { tone: "error" });
    return null;
  }
}

/** The space a project lands in, from where its name was: the sidebar flies its header from `from` [aE7YA]. */
export const landing = store<{ id: string; from?: DOMRect } | null>(null);
function land(id: string, from?: DOMRect): void {
  landing.set({ id, from });
  showProject(id);
  newSession(id);
}

/** Folders picked with ⇧⌘O or dropped on the window: each is added at once, one already added opens, and the last lands. */
export async function openFolders(paths: readonly string[]): Promise<void> {
  let shown: string | null = null;
  for (const path of paths) {
    try {
      shown = (await addPath(path)) ?? shown;
    } catch (cause) {
      showToast(errorText(cause), { tone: "error" });
    }
  }
  if (shown) land(shown);
}

/** The app menu's View › Add project… and File › Open Folder… (⇧⌘O) [D165]; called once by the app. */
export const listenToMenu = () =>
  window.brigadier?.onMenu((command, paths) => (command === "add-project" ? openAddProject() : command === "open-folders" && void connected().then(() => openFolders(paths ?? []))));
