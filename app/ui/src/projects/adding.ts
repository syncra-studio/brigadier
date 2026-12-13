import { useEffect, useMemo } from "react";

import { showToast } from "../components/toast";
import { connected, useDaemon, view } from "../daemon";
import { newSession } from "../home/start";
import { warmAvatars } from "../landing/pr-parts";
import { errorText, run, store } from "../onboarding/api";
import { ALL, spaceHere } from "../sidebar/here";
import { tintOf } from "../sidebar/row";
import { keepDraft, putProject } from "../sidebar/spaces";
import { ADD_WORDS, cloneUrl, folderFromUrl, folderProblem, SHORTHAND } from "../../../shared/projects";
import { addProject, baseName, holdProject, keepInSidebar, newProjectId, type Project, setProject, type Shown, useProjects } from "./projects";
import { daemonSource, type GitHub, type GitIdentity, openAddProject, showProject } from "./store";

/*
 * Adding a project with no form [NH-1.8]: projects not added yet are further down every list of projects (beside the
 * ones added, your GitHub repositories, those out of the sidebar). Choosing one adds it at once under an id made here,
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

type Nearby = { path: string; name: string; used: number };
const around = store<{ nearby?: Nearby[]; github?: GitHub; parent?: string }>({});
let looking = false;

/** Reads what's beside the projects added and your GitHub repositories again, the last answer staying meanwhile. */
function lookAround(): void {
  if (looking) return;
  looking = true;
  void Promise.allSettled([run(["projects", "nearby"]), daemonSource.github(), daemonSource.history()]).then(([nearby, github, history]) => {
    looking = false;
    const was = around.get();
    around.set({
      nearby: nearby.status === "fulfilled" ? (nearby.value.repos as Nearby[]) : (was.nearby ?? []),
      github: github.status === "fulfilled" ? github.value : was.github,
      parent: history.status === "fulfilled" ? history.value.parent : was.parent,
    });
    const { github: now } = around.get();
    if (now && "repos" in now) warmAvatars(new Set(now.repos.flatMap((each) => each.account ?? [])));
  });
}

const ownerOf = (repo: string) => repo.split("/")[0]!;

/** Each daemon reads the GitHub list once it's up, and its accounts' pictures load, so the first look shows both at once [D678, D627]. */
export function useWarmProjects(): void {
  const pid = useDaemon().daemon?.pid;
  useEffect(() => {
    if (pid) run(["projects", "warm"]).then(lookAround, () => {});
  }, [pid]);
}

const TINT_ORDER = [4, 2, 7, 5, 6, 8, 9, 1, 0, 3] as const;

/** The first project colour not in use (0–9, as `TAGS`), Sky when all are. */
export function nextProjectTint(projects: readonly Pick<Project, "name" | "colour">[]): number {
  const used = new Set(projects.map((each) => tintOf(each)));
  return TINT_ORDER.find((index) => !used.has(index)) ?? 4;
}

/** The colour a candidate takes: its own when it's a project, else the next free one. */
export const tintFor = (candidate: Candidate | undefined, next: number) => (candidate?.project ? tintOf(candidate.project) : next);

const isUrl = /^(https?:\/\/|git@|ssh:\/\/)|github\.com[/:]/i;
const isPath = /^(~|\/)/;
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

type Sections = { first?: Candidate; sections: [string, Candidate[]][]; order: Candidate[]; owners: [string, number][]; note?: string; loading: boolean };

/**
 * Every project not added yet matching `query`, in its section: beside yours, on GitHub, out of the sidebar. `owner`
 * keeps GitHub's to what one signed-in account sees; `owners` is each such account with how many of its match.
 */
export function useCandidates(query: string, hidden = true, owner: string | null = null): Sections {
  const { nearby, github } = around.use();
  const projects = useProjects();
  useEffect(lookAround, []);
  return useMemo(() => {
    const typed = query.trim();
    const needle = typed.toLowerCase();
    const has = (...texts: (string | null | undefined)[]) => texts.some((text) => text?.toLowerCase().includes(needle));
    const added = new Set((projects ?? []).flatMap((each) => [each.folder, baseName(each.folder).toLowerCase()]));
    const here = (nearby ?? [])
      .filter((each) => !added.has(each.path) && has(each.name))
      .map((each): Candidate => ({ key: `folder:${each.path}`, kind: "folder", name: each.name, hint: parentName(each.path), path: each.path }));
    // One a few accounts see comes once under each: counted for each, listed once.
    const mine = (github && "repos" in github ? github.repos : []).filter((each) => !added.has(folderFromUrl(each.name).toLowerCase()));
    const counts = new Map<string, number>();
    for (const each of mine) if (each.account) counts.set(each.account, (counts.get(each.account) ?? 0) + Number(has(each.name, each.description)));
    // An account whose last one was just added no longer narrows.
    const only = owner !== null && counts.has(owner) ? owner : null;
    const seen = new Set<string>();
    const repos = mine
      .filter((each) => (only === null || each.account === only) && has(each.name, each.description) && !seen.has(each.name) && (seen.add(each.name), true))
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
    return { first, sections, order: sections.flatMap(([, list]) => list), owners: [...counts], note, loading: nearby === undefined };
  }, [query, nearby, github, projects, hidden, owner]);
}

/** Where a clone or a new project goes: the folder most of yours are in. */
export const parentFolder = () => around.get().parent ?? "~/Development/";
/** Where a repository, `owner/name` or a URL, is cloned. */
export const cloneDest = (repo: string) => `${parentFolder()}${folderFromUrl(repo.replace(/\.git$/i, ""))}`;

/** What a pending add is doing, and what it asks or why it failed, by the project's id. */
type Task = { doing: string; ask?: GitIdentity; error?: string };
const tasks = store<ReadonlyMap<string, Task>>(new Map());
const works = new Map<string, { ghost: Shown; doing: string; work: (who?: GitIdentity) => Promise<void> }>();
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
  // Made already, its answer lost: nothing to run again.
  if (view.projects?.some((each) => each.id === id)) return void (works.delete(id), setTask(id));
  setTask(id, { doing: held.doing });
  try {
    await held.work(who);
    works.delete(id);
    setTask(id);
  } catch (cause) {
    if (cause instanceof Asks) return setTask(id, { doing: held.doing, ask: cause.who });
    const error = errorText(cause);
    // Away, it stays pending and settles by id when the daemon is back.
    if (error === "disconnected") return setTask(id, { doing: held.doing, error: ADD_WORDS.offline });
    holdProject(id, held.ghost);
    setTask(id, { doing: held.doing, error });
  }
}

/** Takes a pending or failed add away. */
export function dropAdd(id: string): void {
  works.delete(id);
  setTask(id);
  holdProject(id);
}

/** A pending add in `folder`, shown at once in its colour and any name given. */
type Look = { tint: number; name?: string };

function start(id: string, folder: string, doing: string, { tint, name }: Look, work: (id: string, look: Partial<Shown>, who?: GitIdentity) => Promise<Project>) {
  // It shows pending in the space it was added from, a new one kept by it, and Rust puts it there once it's made.
  const space = spaceHere() !== ALL ? spaceHere() : null;
  const kept = space ? keepDraft() : null;
  const look = { colour: tint, ...(name && { name }), ...(space && { space }) };
  const ghost: Shown = { id, name: baseName(folder), folder, trusted: true, setup: "", include: [], added: Date.now(), pending: true, ...look };
  holdProject(id, ghost);
  works.set(id, {
    ghost,
    doing,
    work: async (who) => {
      const project = await work(id, look, who);
      if (space) void kept!.then((ok) => ok && putProject(project, space));
      // Its colour, as it showed while pending.
      await setProject(project, look, ["--icon", `tag:${tint}`, ...(name ? ["--name", name] : [])]).catch((cause: unknown) => showToast(errorText(cause), { tone: "error" }));
    },
  });
  void retryAdd(id);
  return id;
}

/** A new repository at `dest`: git's name and email first, asked in the space when git has none. */
async function withWho(dest: string, who?: GitIdentity) {
  if (who) return void (await daemonSource.identity(dest, who.name, who.email));
  const known = await daemonSource.identity(dest);
  if (!known.set) throw new Asks(known);
}

/** Starts an empty project named `name` in `parent`, the usual folder unless another was chosen; the name's problem, if any. */
export function startEmpty(name: string, tint: number, parent = parentFolder()): string | null {
  const problem = folderProblem(name.trim());
  if (problem) return problem;
  const dest = `${parent.replace(/\/*$/, "/")}${name.trim()}`;
  const id = start(newProjectId(), dest, ADD_WORDS.starting, { tint }, async (id, look, who) => (await withWho(dest, who), addProject(dest, ["init", dest], id, look)));
  land(id);
  return null;
}

/** Adds the folder at `path` after Rust's check: a repository or a folder of them as it is, git started in any other, one already added opens. */
async function addPath(path: string, look: Look): Promise<string | null> {
  const check = await daemonSource.check(path);
  if (check.kind === "invalid") throw new Error(check.reason);
  if (check.kind === "missing") return start(newProjectId(), check.path, ADD_WORDS.starting, look, async (id, look, who) => (await withWho(check.path, who), addProject(check.path, ["init", check.path], id, look)));
  if (check.kind !== "plain" && check.project_id) return check.project_id;
  const folder = check.kind === "repo" ? check.repo : check.path;
  if (check.kind !== "plain") return start(newProjectId(), folder, ADD_WORDS.adding, look, (id, look) => addProject(folder, ["add", folder], id, look));
  return start(newProjectId(), folder, ADD_WORDS.adding, look, async (id, look, who) => (await withWho(folder, who), addProject(folder, ["init", folder, "--here"], id, look)));
}

/** Adds a candidate at once and gives its id; one out of the sidebar goes back in. */
export async function addCandidate(candidate: Candidate, tint: number, name?: string): Promise<string | null> {
  if (candidate.project) {
    void keepInSidebar(candidate.project, true);
    return candidate.project.id;
  }
  if (candidate.kind === "folder" || candidate.kind === "path") return addPath(candidate.path!, { tint, name });
  const repo = candidate.repo!.replace(/\.git$/i, "");
  const dest = cloneDest(repo);
  const github = around.get().github;
  const byName = SHORTHAND.test(repo) && !(github && "gh" in github);
  const from = byName ? repo : cloneUrl(candidate.repo!);
  const args = ["clone", from, "--to", dest, ...(byName ? ["--github"] : []), ...(candidate.account ? ["--account", candidate.account] : [])];
  return start(newProjectId(), dest, ADD_WORDS.cloning(repo), { tint, name }, (id, look) => addProject(dest, args, id, look));
}

/** Adds and lands; a failure says why in a toast. */
export async function addAndLand(candidate: Candidate, tint: number, from?: DOMRect, name?: string): Promise<string | null> {
  try {
    // One out of the sidebar goes back in as it shows.
    const id = candidate.project ? candidate.project.id : await addCandidate(candidate, tint, name);
    if (id) land(id, from);
    return id;
  } catch (cause) {
    showToast(errorText(cause), { tone: "error" });
    return null;
  }
}

/** The space a project lands in, from where its name was: the sidebar flies its header from `from` [aE7YA]. */
export const landing = store<{ id: string; from?: DOMRect; fresh: boolean } | null>(null);
function land(id: string, from?: DOMRect): void {
  landing.set({ id, from, fresh: works.has(id) });
  showProject(id);
  newSession(id);
}

/** The project the next-space list points at: Home's composer shows its name meanwhile. */
export const previewing = store<string | null>(null);

/** Folders picked with ⇧⌘O or dropped on the window: each is added at once, one already added opens, and the last lands. */
export async function openFolders(paths: readonly string[]): Promise<void> {
  let shown: string | null = null;
  for (const path of paths) {
    try {
      shown = (await addPath(path, { tint: nextProjectTint(view.projects ?? []) })) ?? shown;
    } catch (cause) {
      showToast(errorText(cause), { tone: "error" });
    }
  }
  if (shown) land(shown);
}

/** The app menu's View › Add project… and File › Open Folder… (⇧⌘O) [D165]; called once by the app. */
export const listenToMenu = () =>
  window.brigadier?.onMenu((command, paths) => (command === "add-project" ? openAddProject() : command === "open-folders" && void connected().then(() => openFolders(paths ?? []))));
