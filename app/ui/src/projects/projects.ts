import { useMemo } from "react";

import { showToast } from "../components/toast";
import { type Project, useDaemonProjects } from "../daemon";
import { errorText, run, store } from "../onboarding/api";
import { baseName } from "../../../shared/files";
import { newProjectId } from "../../../shared/rows";

export type { Project };
/** A project as shown: `pending` while Rust hasn't answered an add made here [D30], `leaving` while a Remove is on its way. */
export type Shown = Project & { pending?: boolean; leaving?: boolean };

// Memory only, by id. The daemon pushes a change before it answers the command, so a settled
// entry can go the moment its reply lands: the list already holds Rust's record [D30, D40].
const overlay = store<ReadonlyMap<string, Shown>>(new Map());

/** Shows `project` under `id` till Rust's record, or with none takes it back [D30]. */
export function holdProject(id: string, project?: Shown): void {
  const next = new Map(overlay.get());
  if (project) next.set(id, project);
  else next.delete(id);
  overlay.set(next);
}

export { baseName };

// This window's Removes in flight, by id: their projects leave at once [D30].
const leaving = store<ReadonlySet<string>>(new Set());

export function setLeaving(id: string, on: boolean): void {
  const next = new Set(leaving.get());
  if (on) next.add(id);
  else next.delete(id);
  leaving.set(next);
}

/** Projects on their way out: this window's Removes and those Rust holds as removing. Their sessions leave the sidebar with them. */
export function useLeaving(): ReadonlySet<string> {
  const list = useDaemonProjects();
  const mine = leaving.use();
  return useMemo(() => new Set([...mine, ...(list ?? []).filter((each) => each.removing).map((each) => each.id)]), [list, mine]);
}

// The order just dragged, every project's id, till Rust answers.
const dragged = store<string[] | null>(null);
let ordering = false;

/** Puts `ids`, some of `all`, in that order in the places they hold among them: shown at once, taken back with Rust's reason [D30]. */
export async function orderProjects(all: readonly Project[], ids: string[]): Promise<void> {
  const next = [...ids];
  dragged.set(all.map((each) => (ids.includes(each.id) ? next.shift()! : each.id)));
  // One at a time, so of quick steps the last is the one kept.
  if (ordering) return;
  ordering = true;
  try {
    for (let sent: string[] | null = null; sent !== dragged.get(); ) {
      sent = dragged.get()!;
      await run(["projects", "order", ...sent]);
    }
  } catch (cause) {
    showToast(`Couldn't reorder the projects: ${errorText(cause)}`, { tone: "error", id: "order-projects" });
  } finally {
    ordering = false;
    dragged.set(null);
  }
}

/** The projects in Rust's order (oldest first till dragged), with this window's unanswered changes on top and those leaving marked; undefined until the first list. */
export function useAllProjects(): Shown[] | undefined {
  const list = useDaemonProjects();
  const mine = overlay.use();
  const gone = useLeaving();
  const order = dragged.use();
  if (!list) return undefined;
  const at = (each: Project) => (order ? (order.indexOf(each.id) + 1 || Infinity) : (each.place ?? 0));
  // A pending add gives way to Rust's record once the list holds it, in the space it was added to till it's put there.
  const shown: Shown[] = list.toSorted((a, b) => at(a) - at(b) || 0).map((project) => {
    const held = mine.get(project.id);
    return held?.pending ? { ...project, space: held.space ?? project.space } : (held ?? project);
  });
  for (const [id, project] of mine) if (!list.some((each) => each.id === id)) shown.push(project);
  return shown.map((each) => (gone.has(each.id) ? { ...each, leaving: true } : each));
}

/** useAllProjects without those leaving. */
export function useProjects(): Shown[] | undefined {
  return useAllProjects()?.filter((each) => !each.leaving);
}

export { newProjectId };

/**
 * Adds the repository `folder` is in as a project, or with `args` a clone or new repository there:
 * shown at once as pending under `id`, then Rust's record under the same id, or gone with Rust's
 * reason thrown [D30, D165]. Through a lost daemon it stays pending (the "disconnected" error is
 * still thrown) and settles when the list holds `id`.
 */
export async function addProject(folder: string, args = ["add", folder], id = newProjectId()): Promise<Project> {
  holdProject(id, { id, name: baseName(folder), folder, trusted: true, setup: "", include: [], added: Date.now(), pending: true });
  try {
    const reply = await run(["projects", ...args, "--id", id]);
    holdProject(id);
    return reply.project as Project;
  } catch (cause) {
    // shortcut: an add that fails while the daemon is away stays pending until the app restarts; keep each run's outcome by id in the daemon if that shows up.
    if (errorText(cause) !== "disconnected") holdProject(id);
    throw cause;
  }
}

/**
 * Changes a project's record with `projects set <id> …args`: shown at once, then Rust's record by id,
 * or taken back with Rust's reason thrown [D30].
 */
export async function setProject(project: Project, change: Partial<Project>, args: string[]): Promise<void> {
  const shown = { ...project, ...change };
  holdProject(project.id, shown);
  try {
    const reply = await run(["projects", "set", project.id, ...args]);
    // The answer is saved even where a CLI's own trust entry couldn't be written [D166, D253].
    for (const { agent, error } of (reply.trust_errors ?? []) as { agent: string; error: string }[]) {
      showToast(agent
        ? `Saved. Brigadier couldn't record it for ${agent}, so ${agent} may ask again in its terminal: ${error}`
        : `Saved. Brigadier couldn't record it everywhere: ${error}`, { tone: "error" });
    }
  } finally {
    // A later change holds its own: only this one's overlay goes.
    if (overlay.get().get(project.id) === shown) holdProject(project.id);
  }
}

/** Puts a project in the sidebar as one of its spaces, or takes it out, deleting nothing: shown at once, taken back with Rust's reason [D30]. */
export async function keepInSidebar(project: Project, on: boolean): Promise<void> {
  const shown = { ...project, out_of_sidebar: !on };
  holdProject(project.id, shown);
  try {
    await run(["projects", "sidebar", project.id, ...(on ? [] : ["--off"])]);
  } catch (cause) {
    showToast(`Couldn't ${on ? "add" : "remove"} ${project.name} ${on ? "to" : "from"} the sidebar: ${errorText(cause)}`, { tone: "error" });
  } finally {
    if (overlay.get().get(project.id) === shown) holdProject(project.id);
  }
}

/** Pins a project to the top of its space's pinned (`at`, the order a drop gives), or unpins it: shown at once, taken back with Rust's reason [D30, D808]. */
export async function pinProject(project: Project, on: boolean, at = Date.now()): Promise<void> {
  const shown = { ...project, pinned: on ? at : null };
  holdProject(project.id, shown);
  try {
    await run(["projects", "pin", project.id, ...(on ? ["--at", String(at)] : ["--off"])]);
  } catch (cause) {
    showToast(`Couldn't ${on ? "pin" : "unpin"} ${project.name}: ${errorText(cause)}`, { tone: "error" });
  } finally {
    if (overlay.get().get(project.id) === shown) holdProject(project.id);
  }
}
