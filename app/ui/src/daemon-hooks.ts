import { useCallback, useSyncExternalStore } from "react";

import { applyListFrame, isHelper, type Daemon, type Project, type Row } from "../../shared/rows";
import { applySpacesFrame, type SpacesHeld } from "../../shared/spaces";
import type { ModelPick, ModelPicks } from "../../shared/session/model";

/*
 * What the window holds of the daemon's list, and the hooks that read it. Each hook listens only to what it reads: one
 * field, one session or one project, so a list update redraws only what it changed. daemon.ts alone writes it.
 */

export type View = {
  /** undefined until the first answer, then the running daemon or null. */
  daemon: Daemon | null | undefined;
  refused?: string;
  /** Unanswered for LASTING_MS: said quietly where it's waited on, never as the whole window [D2]. */
  stuck?: boolean;
  /** undefined until the first list; kept while disconnected, so it never flashes empty. */
  rows?: Row[];
  /** While the daemon's first pass still folds sessions: the rows so far, which only the sidebar's list shows. */
  indexing?: Row[];
  /** The same for the projects, which come with the rows [D40, D71]. */
  projects?: Project[];
  /** Keep awake's lid, which comes with them. */
  lid?: import("./settings/api").LidHold;
  /** When the accounts Rust keeps last changed: a reader reads them again [D213]. */
  usage?: number;
  routing?: number;
  /** Each new chat's model and effort, the last picked, Rust's: by project id, "" for chats in none. */
  picks?: ModelPicks;
} & /** The user's spaces and folders, whole whenever one changed; undefined from a daemon without them. */ Partial<SpacesHeld>;

export let view: View = { daemon: undefined };
/** The list by id, changed in place. */
export const rows = new Map<string, Row>();
const projects = new Map<string, Project>();

type Listener = () => void;
// The listeners to call once this task's changes are all in.
let dirty = new Set<Set<Listener>>();
function flush(): void {
  const now = dirty;
  dirty = new Set();
  for (const listeners of now) for (const listener of listeners) listener();
}

/** Listeners by key, told only of their own key's changes. */
function channel() {
  const byKey = new Map<string, Set<Listener>>();
  const mark = (listeners: Set<Listener> | undefined) => {
    if (!listeners) return;
    if (!dirty.size) queueMicrotask(flush);
    dirty.add(listeners);
  };
  return {
    on(key: string, listener: Listener): () => void {
      const listeners = byKey.get(key) ?? new Set();
      byKey.set(key, listeners.add(listener));
      return () => {
        listeners.delete(listener);
        if (!listeners.size && byKey.get(key) === listeners) byKey.delete(key);
      };
    },
    /** Those of `keys`, or every one. */
    changed(keys?: Iterable<string>): void {
      if (keys) for (const key of keys) mark(byKey.get(key));
      else byKey.forEach(mark);
    },
  };
}

const fields = channel();
const rowsById = channel();
const projectsById = channel();
/** The key of a listener to every field. */
const ANY = "*";

/** Puts `next` in the view: a field with the value it had tells nobody, and with none changed the view stays the same. */
export function set(next: Partial<View>): void {
  // The lid's hold is a new object in every frame.
  if (JSON.stringify(next.lid) === JSON.stringify(view.lid)) next = { ...next, lid: view.lid };
  const moved = (Object.keys(next) as (keyof View)[]).filter((key) => next[key] !== view[key]);
  if (!moved.length) return;
  view = { ...view, ...next };
  fields.changed([...moved, ANY]);
}

/** A list frame: `first` replaces all there was, any other changes the rows and projects it names. */
export function putList(frame: Record<string, any>, first: boolean): void {
  if (first) {
    rows.clear();
    projects.clear();
    for (const row of frame.rows as Row[]) if (!isHelper(row)) rows.set(row.id, row);
    for (const project of frame.projects as Project[]) projects.set(project.id, project);
  } else applyListFrame(frame, rows, projects);
  // The first list once folded is whole too: no hook has read its rows till now.
  const whole = first || !view.rows || view.indexing !== undefined;
  const movedRows = [...(frame.rows as Row[]).map((row) => row.id), ...((frame.gone as string[] | undefined) ?? [])];
  const movedProjects = [...((frame.projects as Project[] | undefined) ?? []).map((project) => project.id), ...((frame.projects_gone as string[] | undefined) ?? [])];
  rowsById.changed(whole ? undefined : movedRows);
  projectsById.changed(whole ? undefined : movedProjects);
  const list = whole || movedRows.length ? [...rows.values()] : view.rows;
  set({
    ...(frame.indexing ? { indexing: list } : { rows: list, indexing: undefined }),
    projects: whole || movedProjects.length ? [...projects.values()] : view.projects,
    lid: frame.lid,
    usage: frame.usage,
    routing: frame.routing,
    ...(frame.picks && { picks: (rustPicks = frame.picks) }),
    ...((frame.spaces || frame.inbox || frame.folders || frame.pull_prefs) && applySpacesFrame(frame, { spaces: view.spaces ?? [], inbox: view.inbox, folders: view.folders ?? [], pullPrefs: view.pullPrefs })),
  });
}

function useKey<T>(from: ReturnType<typeof channel>, key: string, get: () => T): T {
  return useSyncExternalStore(useCallback((listener) => from.on(key, listener), [from, key]), get);
}
const useField = <K extends keyof View>(key: K): View[K] => useKey(fields, key, () => view[key]);

/** Every field at once: redraws on every list update, so only for what reads most of it. */
export const useDaemon = (): View => useKey(fields, ANY, () => view);

/** Whether the daemon is connected. */
export const useOnline = (): boolean => useKey(fields, "daemon", () => Boolean(view.daemon));
/** The connection alone: a new `daemon` on each reconnect. */
export const useDaemonStatus = (): Pick<View, "daemon" | "refused" | "stuck"> => ({ daemon: useField("daemon"), refused: useField("refused"), stuck: useField("stuck") });
export const useDaemonProjects = (): View["projects"] => useField("projects");
export const useDaemonSpaces = (): Partial<SpacesHeld> => ({ spaces: useField("spaces"), inbox: useField("inbox"), folders: useField("folders"), pullPrefs: useField("pullPrefs") });
export const useDaemonUsage = (): View["usage"] => useField("usage");
/** Each new chat's last model and effort, by project id ("" no project's). */
export const usePicks = (): View["picks"] => useField("picks");
// The picks as Rust last sent them, which one it refused goes back to.
let rustPicks: ModelPicks | undefined;
/** A pick shown at once, till Rust's list sends its own [D30]; `pick` undefined: back to Rust's. */
export const showPick = (key: string, pick?: ModelPick) => set({ picks: pick ? { ...view.picks, [key]: pick } : rustPicks });
/** Every row, for what reads them all; one session's is `useRow`. */
export const useRows = (): View["rows"] => useField("rows");
export const useIndexing = (): View["indexing"] => useField("indexing");
/** Whether the first list is in. */
export const useHasRows = (): boolean => useKey(fields, "rows", () => view.rows !== undefined);

// While a rebuild folds again the map is short of rows the window still shows: those stay as they were.
const rowOf = (id: string | undefined): Row | undefined =>
  id === undefined || !view.rows ? undefined : view.indexing ? view.rows.find((row) => row.id === id) : rows.get(id);
/** One session's row by id, so consumers only redraw when that session changes. */
export const useRow = (id: string | undefined): Row | undefined => useKey(rowsById, id ?? "", () => rowOf(id));
/** Rust's state for one session's row, so a line drawn by it redraws only when it changes. */
export const useRowState = (id: string | undefined): string | undefined => useKey(rowsById, id ?? "", () => rowOf(id)?.state);
/** A project's folder icon as Rust found it (its `logo`), by id, so a badge redraws only when it changes. */
export const useProjectLogo = (id: string | undefined): string | null | undefined => useKey(projectsById, id ?? "", () => (id === undefined ? undefined : projects.get(id)?.logo));

/** Whether a session is a chat on a folder of repos [D494]. */
export function useFolderChat(id: string | undefined): boolean {
  const project = useKey(rowsById, id ?? "", () => rowOf(id)?.project) ?? "";
  return useKey(projectsById, project, () => projects.get(project)?.kind === "folder");
}

/** Resolves once the daemon has said hello: a folder Finder opens the app with reaches the page before it does. */
export const connected = (): Promise<void> =>
  new Promise((done) => {
    const check = () => void (view.daemon && (off(), done()));
    const off = fields.on("daemon", check);
    check();
  });
