import { useCallback, useRef, useSyncExternalStore } from "react";

import { applyListFrame, isHelper, type Daemon, type Project, type Row } from "../../shared/rows";
import { liveLine } from "../../shared/session/turn";
import { applySpacesFrame, type SpacesHeld } from "../../shared/spaces";
import type { ModelPick, ModelPicks } from "../../shared/session/model";

/*
 * What the window holds of the daemon's list, and the hooks that read it. Each hook listens only to what it reads: one
 * field, one session or one project, so a list update redraws only what it changed. daemon.ts alone writes it.
 */

export type View = {
  /** undefined until the first answer, then the running daemon, or null once it's been gone a few seconds (QUIET_MS). */
  daemon: Daemon | null | undefined;
  refused?: string;
  /** Unanswered for LASTING_MS: said quietly where it's waited on, never as the whole window [D2]. */
  stuck?: boolean;
  /** undefined until the first list; kept while disconnected, so it never flashes empty. */
  rows?: Row[];
  /** The rows that aren't workers: the same array while only workers change, so their ticks redraw none of it. */
  sessions?: Row[];
  /** While the daemon's first pass still folds sessions: the rows so far, which only the sidebar's list shows. */
  indexing?: Row[];
  /** The same for the projects, which come with the rows [D40, D71]. */
  projects?: Project[];
  /** Keep awake's lid, which comes with them. */
  lid?: import("./settings/api").LidHold;
  /** When the accounts Rust keeps last changed: a reader reads them again [D213]. */
  usage?: number;
  routing?: number;
  /** When a search kept for the pull requests folders last changed: they read theirs again. */
  pulls?: number;
  /** Each new chat's model and effort, the last picked, Rust's: by project id, "" for chats in none. */
  picks?: ModelPicks;
} & /** The user's spaces and folders, whole whenever one changed; undefined from a daemon without them. */ Partial<SpacesHeld>;

export let view: View = { daemon: undefined };
/** The list by id, changed in place. */
export const rows = new Map<string, Row>();
// Same rows, kept referentially equal across 500ms ticks when only log-time/count fields (`updated`, `items`, `sent`) moved.
const steadyRows = new Map<string, Row>();
const projects = new Map<string, Project>();

type Listener = () => void;
// The listeners to call once this task's changes are all in; visual-only channels wait while hidden.
let dirty = new Set<Set<Listener>>();
const heldDirty = new Set<Set<Listener>>();
function flush(): void {
  const now = dirty;
  dirty = new Set();
  for (const listeners of now) for (const listener of listeners) listener();
}
if (typeof document !== "undefined") {
  const reduced = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
  const clearShimmer = () => {
    for (const el of document.querySelectorAll("[data-shimmer]")) el.removeAttribute("data-shimmer");
  };
  const pulseShimmer = () => {
    if (document.hidden || !document.hasFocus() || reduced()) return;
    for (const el of document.querySelectorAll(".shimmer")) if (!el.hasAttribute("data-shimmer")) el.setAttribute("data-shimmer", "");
  };
  const endShimmer = (event: AnimationEvent) => {
    if (event.animationName === "shimmer" && event.target instanceof Element) event.target.removeAttribute("data-shimmer");
  };
  // Marks that turn or pulse all step at the same moments, so many of them cost one redraw a step, not one each.
  const align = (animations: Animation[]) => {
    for (const each of animations) if (each.playState === "running" && each.effect?.getTiming().iterations === Infinity) each.startTime = 0;
  };
  const syncWindow = () => {
    const hidden = document.hidden;
    const focused = document.hasFocus();
    document.documentElement.toggleAttribute("data-hidden", hidden);
    document.documentElement.toggleAttribute("data-unfocused", !focused);
    if (hidden || !focused) clearShimmer();
    // Paused while hidden, they come back out of step.
    if (!hidden) requestAnimationFrame(() => align(document.getAnimations()));
  };
  syncWindow();
  setTimeout(() => {
    pulseShimmer();
    setInterval(pulseShimmer, 4000);
  }, 600);
  document.addEventListener("animationstart", (event) => event.target instanceof Element && align(event.target.getAnimations()));
  document.addEventListener("animationend", endShimmer);
  document.addEventListener("animationcancel", endShimmer);
  window.addEventListener("focus", syncWindow);
  window.addEventListener("blur", syncWindow);
  document.addEventListener("visibilitychange", () => {
    syncWindow();
    if (document.hidden || !heldDirty.size) return;
    for (const listeners of heldDirty) dirty.add(listeners);
    heldDirty.clear();
    flush();
  });
}

/** Listeners by key, told only of their own key's changes. `deferWhenHidden` pauses UI-only updates while the window is hidden, once its first screen is in: one that loads covered is ready when it shows. */
function channel(deferWhenHidden = false) {
  const byKey = new Map<string, Set<Listener>>();
  const mark = (listeners: Set<Listener> | undefined) => {
    if (!listeners) return;
    if (deferWhenHidden && typeof document !== "undefined" && document.hidden && !document.getElementById("splash")) {
      heldDirty.add(listeners);
      return;
    }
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

const fields = channel(true);
// Non-UI listeners (notifications, Dock badge, tray, connection promise) stay live while the window is hidden.
const liveFields = channel(false);
const rowsById = channel(true);
const steadyById = channel(true);
const projectsById = channel(true);
/** Workers by their family's first session (`worker.root`). */
const families = channel(true);
const familyCache = new Map<string, Row[]>();
const familyRows = (root: string): Row[] => {
  let got = familyCache.get(root);
  // While a rebuild folds again the map is short: the window's rows stay, as `rowOf`'s.
  if (!got) familyCache.set(root, (got = [...((view.indexing && view.rows) || rows.values())].filter((row) => row.worker?.root === root)));
  return got;
};
/** The key of a listener to every field. */
const ANY = "*";

/** Calls `listener` as the pull requests folders' kept searches change; once shown again, while the window is hidden. */
export const onPulls = (listener: Listener): (() => void) => fields.on("pulls", listener);
/** The same as the splits Rust keeps change: with what's drawn from them, so both show in one go. */
export const onSplits = (listener: Listener): (() => void) => fields.on("splits", listener);

/** Puts `next` in the view: a field with the value it had tells nobody, and with none changed the view stays the same. */
export function set(next: Partial<View>): void {
  // The lid's hold is a new object in every frame.
  if (JSON.stringify(next.lid) === JSON.stringify(view.lid)) next = { ...next, lid: view.lid };
  const moved = (Object.keys(next) as (keyof View)[]).filter((key) => next[key] !== view[key]);
  if (!moved.length) return;
  view = { ...view, ...next };
  const keys = [...moved, ANY];
  fields.changed(keys);
  liveFields.changed(keys);
}

/** Keeps the previous object/array reference when structurally equal, so 500ms ticks don't churn unchanged nested fields. */
function reuse<T>(prev: T, next: T): T {
  if (Object.is(prev, next) || typeof prev !== "object" || prev === null || typeof next !== "object" || next === null) return next;
  if (Array.isArray(prev) || Array.isArray(next)) {
    if (!Array.isArray(prev) || !Array.isArray(next)) return next;
    let same = prev.length === next.length;
    const out = next.map((item, i) => {
      const kept = i < prev.length ? reuse(prev[i], item) : item;
      if (kept !== prev[i]) same = false;
      return kept;
    });
    return (same ? prev : out) as T;
  }
  const a = prev as Record<string, unknown>;
  const b = next as Record<string, unknown>;
  const keys = Object.keys(b);
  let same = keys.length === Object.keys(a).length;
  const out: Record<string, unknown> = {};
  for (const key of keys) {
    const has = Object.hasOwn(a, key);
    const kept = has ? reuse(a[key], b[key]) : b[key];
    out[key] = kept;
    if (!has || !Object.is(kept, a[key])) same = false;
  }
  return (same ? prev : out) as T;
}

/** True when two rows (already processed by `reuse`) differ only in high-frequency tick fields (`updated`, `items`, `sent`). */
function sameSteady(a: Row, b: Row): boolean {
  const ak = Object.keys(a) as (keyof Row)[];
  const bk = Object.keys(b) as (keyof Row)[];
  if (ak.length !== bk.length) return false;
  for (const key of bk) {
    if (key === "updated" || key === "items" || key === "sent") continue;
    if (!Object.is(a[key], b[key])) return false;
  }
  return true;
}

/** A list frame: `first` replaces all there was, any other changes the rows and projects it names. */
export function putList(frame: Record<string, any>, first: boolean): void {
  const frameRows = frame.rows as Row[];
  const frameGone = (frame.gone as string[] | undefined) ?? [];
  const frameProjects = (frame.projects as Project[] | undefined) ?? [];
  const frameProjectsGone = (frame.projects_gone as string[] | undefined) ?? [];
  const prevRows = new Map(first ? rows : [...frameRows.map((row) => row.id), ...frameGone].map((id) => [id, rows.get(id)] as const).filter((e): e is [string, Row] => e[1] !== undefined));
  const prevSteady = new Map(first ? steadyRows : [...frameRows.map((row) => row.id), ...frameGone].map((id) => [id, steadyRows.get(id)] as const).filter((e): e is [string, Row] => e[1] !== undefined));
  const prevProjects = new Map(first ? projects : [...frameProjects.map((p) => p.id), ...frameProjectsGone].map((id) => [id, projects.get(id)] as const).filter((e): e is [string, Project] => e[1] !== undefined));
  if (first) {
    rows.clear();
    steadyRows.clear();
    projects.clear();
    for (const row of frameRows) if (!isHelper(row)) rows.set(row.id, row);
    for (const project of frameProjects) projects.set(project.id, project);
  } else applyListFrame(frame, rows, projects);
  const ids: string[] = [];
  const steadyIds: string[] = [];
  const was: (Row | undefined)[] = [];
  for (const row of frameRows) {
    const cur = rows.get(row.id);
    const prev = prevRows.get(row.id);
    const kept = prev && cur ? reuse(prev, cur) : cur;
    if (kept && kept !== cur) rows.set(row.id, kept);
    if (kept !== prev) {
      ids.push(row.id);
      was.push(prev);
    }
    const prevS = prevSteady.get(row.id);
    if (!kept) {
      if (steadyRows.delete(row.id)) steadyIds.push(row.id);
    } else if (!prevS || !sameSteady(prevS, kept)) {
      steadyRows.set(row.id, kept);
      steadyIds.push(row.id);
    } else if (first) {
      steadyRows.set(row.id, prevS);
    }
  }
  for (const id of frameGone) {
    if (prevRows.has(id)) {
      ids.push(id);
      was.push(prevRows.get(id));
    }
    if (steadyRows.delete(id)) steadyIds.push(id);
  }
  const movedProjects: string[] = [];
  for (const project of frameProjects) {
    const cur = projects.get(project.id);
    const prev = prevProjects.get(project.id);
    const kept = prev && cur ? reuse(prev, cur) : cur;
    if (kept && kept !== cur) projects.set(project.id, kept);
    if (kept !== prev) movedProjects.push(project.id);
  }
  for (const id of frameProjectsGone) if (prevProjects.has(id)) movedProjects.push(id);
  // The first list once folded is whole too: no hook has read its rows till now.
  const whole = first || !view.rows || view.indexing !== undefined;
  // A row as it was and as it is: a worker's tells its family, any other's the sessions.
  const touched = [...was, ...ids.map((id) => rows.get(id))];
  const roots = new Set(touched.flatMap((row) => (row?.worker ? [row.worker.root] : [])));
  if (whole) familyCache.clear();
  else for (const root of roots) familyCache.delete(root);
  if (whole || roots.size) families.changed(whole ? undefined : roots);
  if (whole || ids.length) rowsById.changed(whole ? undefined : ids);
  if (whole || steadyIds.length) steadyById.changed(whole ? undefined : steadyIds);
  if (whole || movedProjects.length) projectsById.changed(whole ? undefined : movedProjects);
  const list = whole || ids.length ? [...rows.values()] : view.rows;
  set({
    ...(frame.indexing ? { indexing: list } : { rows: list, indexing: undefined, sessions: whole || touched.some((row) => row && !row.worker) || !view.sessions ? list!.filter((row) => !row.worker) : view.sessions }),
    projects: whole || movedProjects.length ? [...projects.values()] : view.projects,
    lid: frame.lid,
    usage: frame.usage,
    routing: frame.routing,
    pulls: frame.pulls,
    ...(frame.picks && { picks: reuse(view.picks, (rustPicks = frame.picks)) }),
    ...((frame.spaces || frame.folders || frame.pull_prefs || frame.splits) && applySpacesFrame(frame, { spaces: view.spaces ?? [], folders: view.folders ?? [], pullPrefs: view.pullPrefs, splits: view.splits })),
  });
}

function useKey<T>(from: ReturnType<typeof channel>, key: string, get: () => T): T {
  return useSyncExternalStore(useCallback((listener) => from.on(key, listener), [from, key]), get);
}
const useField = <K extends keyof View>(key: K): View[K] => useKey(fields, key, () => view[key]);

/** Every field at once: redraws on every list update, so only for what reads most of it. */
export const useDaemon = (): View => useKey(fields, ANY, () => view);

/** The daemon while connected, else null: a new one on each reconnect, so an effect keyed on it runs again though a short drop never showed. */
export const useOnline = (): Daemon | null => useKey(fields, "daemon", () => view.daemon ?? null);
/** The connection alone: a new `daemon` on each reconnect. */
export const useDaemonStatus = (): Pick<View, "daemon" | "refused" | "stuck"> => ({ daemon: useField("daemon"), refused: useField("refused"), stuck: useField("stuck") });
export const useDaemonProjects = (): View["projects"] => useField("projects");
export const useDaemonSpaces = (): Partial<SpacesHeld> => ({ spaces: useField("spaces"), folders: useField("folders"), pullPrefs: useField("pullPrefs"), splits: useField("splits") });
export const useDaemonUsage = (): View["usage"] => useField("usage");
/** Each new chat's last model and effort, by project id ("" no project's). */
export const usePicks = (): View["picks"] => useField("picks");
// The picks as Rust last sent them, which one it refused goes back to.
let rustPicks: ModelPicks | undefined;
/** A pick shown at once, till Rust's list sends its own [D30]; `pick` undefined: back to Rust's. */
export const showPick = (key: string, pick?: ModelPick) => set({ picks: pick ? { ...view.picks, [key]: pick } : rustPicks });
/** Every row, for what reads them all; one session's is `useRow`. */
export const useRows = (): View["rows"] => useField("rows");
/** The rows that aren't workers: a worker's progress redraws none of what reads them. */
export const useSessionRows = (): View["sessions"] => useField("sessions");
export const useIndexing = (): View["indexing"] => useField("indexing");
export const useLid = (): View["lid"] => useField("lid");
export const useLiveLid = (): View["lid"] => useKey(liveFields, "lid", () => view.lid);
/** Words picked from every row, drawn again only when they change: a tick that doesn't move them draws nothing. */
export const useRowsWord = (pick: (rows: readonly Row[] | undefined) => string): string => useKey(fields, "rows", () => pick(view.rows));
export const useLiveRowsWord = (pick: (rows: readonly Row[] | undefined) => string): string => useKey(liveFields, "rows", () => pick(view.rows));
/** Whether the first list is in. */
export const useHasRows = (): boolean => useKey(fields, "rows", () => view.rows !== undefined);

// While a rebuild folds again the map is short of rows the window still shows: those stay as they were.
const rowOf = (id: string | undefined): Row | undefined =>
  id === undefined || !view.rows ? undefined : view.indexing ? view.rows.find((row) => row.id === id) : rows.get(id);
const steadyRowOf = (id: string | undefined): Row | undefined =>
  id === undefined || !view.rows ? undefined : view.indexing ? view.rows.find((row) => row.id === id) : steadyRows.get(id);
/** One session's row by id, so consumers only redraw when that session changes. */
export const useRow = (id: string | undefined): Row | undefined => useKey(rowsById, id ?? "", () => rowOf(id));
/** One session's row, ignoring 500ms `updated`/`items`/`sent` ticks so open threads and composers don't churn while streaming. */
export const useSteadyRow = (id: string | undefined): Row | undefined => useKey(steadyById, id ?? "", () => steadyRowOf(id));
/** The rows of the session `id`'s family's workers, theirs too, by its first session: only their changes redraw. */
export function useFamilyRows(id: string | undefined): readonly Row[] {
  const root = useKey(rowsById, id ?? "", () => rowOf(id)?.worker?.root) ?? id ?? "";
  return useKey(families, root, () => (root ? familyRows(root) : NONE));
}
const NONE: readonly Row[] = [];

/** The rows of `ids`, in order, redrawn only when one of them changes. */
export function useRowsOf(ids: readonly string[]): (Row | undefined)[] {
  const key = ids.join(" ");
  const last = useRef<{ key: string; rows: (Row | undefined)[] }>(undefined);
  const subscribe = useCallback((listener: () => void) => {
    const offs = key ? key.split(" ").map((id) => rowsById.on(id, listener)) : [];
    return () => offs.forEach((off) => off());
  }, [key]);
  return useSyncExternalStore(subscribe, () => {
    const now = key ? key.split(" ").map(rowOf) : [];
    if (last.current?.key === key && last.current.rows.every((row, at) => row === now[at])) return last.current.rows;
    return (last.current = { key, rows: now }).rows;
  });
}
/** Rust's state for one session's row, so a line drawn by it redraws only when it changes. */
export const useRowState = (id: string | undefined): string | undefined => useKey(rowsById, id ?? "", () => rowOf(id)?.state);
/** Rust's live activity line for one session's row (state + optimizing), redrawn only when it changes. */
export const useRowActivity = (id: string | undefined): ReturnType<typeof liveLine> =>
  useKey(rowsById, id ?? "", () => {
    const row = rowOf(id);
    return liveLine(row?.state, row?.optimizing);
  });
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
    const off = liveFields.on("daemon", check);
    check();
  });
