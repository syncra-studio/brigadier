import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";

import { useDaemonStatus } from "../daemon";
import { showToast, toastManager } from "../components/toast";
import { noteProject } from "../note/meta";
import { onNoteChange, runNote, useNoteChanges, useNoteRefresh } from "../note/run";
import { daemonRun, failure } from "../session/composer";
import { allTabs, closeTab, HOME, moveTab, openTab, tabsOf } from "../shell/tab-store";
import { dropNotePin } from "../sidebar/pin-store";
import { useProjects } from "../projects/projects";
import { headOf, type Listed, UNTITLED_NOTE } from "../../../shared/notes";
import { deletedNotes, notesPageOf, openNote, openNotes, peekStartProject, unkept, writing } from "./route";

/* Shared per-project notes store and query hook, kept fresh as UI edits, tab focus, or agent turns land. */

/** Projectless notes (`<data>/notes/`), matching mobile. */
const NONE = "";
/** How long a deleted note waits for Undo, its toast in sight. */
const UNDO_MS = 12_000;
/** Waits this long after typing before the search is asked. */
const SEARCH_AFTER_MS = 120;

export type NoteRow = Listed & { project: string };

const byNewest = (a: NoteRow, b: NoteRow) => b.at - a.at;

// Shared per-project list cache so views never double-fetch, and single-project edits only refresh that project.
type Bucket = { rows: NoteRow[]; error: string | null };
const buckets = new Map<string, Bucket>();
const inFlight = new Map<string, Promise<void>>();
const pendingRefetch = new Set<string>();
const storeListeners = new Set<() => void>();
let storeTick = 0;

const subscribeBuckets = (listener: () => void) => (storeListeners.add(listener), () => void storeListeners.delete(listener));
const getStoreTick = () => storeTick;
function notifyBuckets(): void {
  storeTick += 1;
  for (const listener of storeListeners) listener();
}

function listArgs(project: string, words: string): string[] {
  return ["note", HOME, "list", ...(project ? ["--project", project] : []), ...(words ? ["--q", words] : [])];
}

/** Reads `project`'s list, again after the read under way if there is one; its old rows stay meanwhile. */
function fetchProject(project: string): void {
  if (inFlight.has(project)) return void pendingRefetch.add(project);
  const work = daemonRun(listArgs(project, ""))
    .then((reply) => {
      buckets.set(project, {
        // Not read (offline, say): the rows shown stay, with the error.
        rows: reply.ok ? (reply.notes as Listed[]).map((note) => ({ ...note, project })) : (buckets.get(project)?.rows ?? []),
        error: reply.ok ? null : failure(reply),
      });
      notifyBuckets();
    })
    .finally(() => {
      inFlight.delete(project);
      if (pendingRefetch.delete(project)) fetchProject(project);
    });
  inFlight.set(project, work);
}

/** Reads `projects`' lists again, after one failed. */
export const readNotes = (projects: string[]) => projects.forEach(fetchProject);

/** The project `note` was last known in, or starts in. */
const projectOf = (note: string) => noteProject(note) ?? peekStartProject(note);

/** Keeps an edit Rust couldn't, for its note opened again or its next write; the lists show it. */
export function holdEdit(note: string, edit: NonNullable<ReturnType<typeof unkept.get>>): void {
  unkept.set(note, edit);
  notifyBuckets();
}

/** Writes what's not kept yet of each note that's neither open in Notes at `at` nor in a tab, whose own editor does. */
function writeLeft(at: string): void {
  const open = notesPageOf(at);
  for (const note of unkept.keys()) {
    const project = projectOf(note);
    if (project === undefined || (open && open.note === note) || deletedNotes.has(note) || allTabs().some(({ tab }) => tab.kind === "note" && tab.target === note)) continue;
    const write = async () => {
      const mine = unkept.get(note);
      if (!mine) return;
      const reply = await runNote(HOME, project || null, ["write", note, headOf(mine.content), mine.content.body, ...(mine.base === null ? [] : ["--base", mine.base])], writeLeft);
      if (reply.ok && unkept.get(note) === mine) unkept.delete(note);
    };
    writing.set(note, (writing.get(note) ?? Promise.resolve()).then(write));
  }
}

/** New notes of `projects` not kept yet: with no file, Rust's `rows` don't have them. */
const unsaved = (projects: string[], rows: NoteRow[]): NoteRow[] =>
  [...unkept].flatMap(([id, { content }]) => {
    const project = projectOf(id);
    if (project === undefined || !projects.includes(project) || rows.some((row) => row.id === id)) return [];
    const preview = content.body.trim().split("\n", 1)[0]!;
    const title = content.title || preview;
    return { id, project, title, name: title, head: headOf(content), preview, at: Date.now(), pinned: false, match: null };
  });

/** Reads each project's list once Rust is there, so Notes opens with its rows; and as the user goes to `at` or Rust is back, a note left before it was kept is written all the same. */
export function useNotesFromRust(at: string): void {
  const { daemon } = useDaemonStatus();
  const projects = useProjects();
  useEffect(() => {
    if (daemon && projects) readNotes([...projects.filter((each) => !each.pending).map((each) => each.id), NONE].filter((id) => !buckets.has(id) && !inFlight.has(id)));
  }, [daemon, projects]);
  useEffect(() => {
    if (unkept.size === 0) return;
    notifyBuckets();
    if (daemon) writeLeft(at);
  }, [daemon, at]);
}

/** Shows `note` in project `to` at once; the lists are read again when the move lands or not. */
function showMoved(note: string, to: string): void {
  const row = [...buckets.values()].flatMap((each) => each.rows).find((each) => each.id === note);
  if (!row) return;
  for (const [project, bucket] of buckets) {
    const rest = bucket.rows.filter((each) => each.id !== note);
    buckets.set(project, { ...bucket, rows: project === to ? [...rest, { ...row, project }] : rest });
  }
  notifyBuckets();
}

// For the app's lifetime, lists on screen or not: a note changed on Home is its project's, one changed in a session may
// be any's. A list showing (or being read) is read again now; any other keeps its rows until it shows, and is read then.
onNoteChange(({ note, project, owner, to }) => {
  if (to !== undefined) return showMoved(note, to);
  for (const each of owner === HOME ? [project ?? NONE] : new Set([...buckets.keys(), ...inFlight.keys()])) {
    if (storeListeners.size > 0 || inFlight.has(each)) fetchProject(each);
  }
});

// Notes on their way out: Rust deletes each once Undo is gone, or as the window closes.
const leaving = new Map<string, () => void>();
window.addEventListener("pagehide", () => leaving.forEach((now) => now()));

/** Takes the note out of every list and tab at once, with Undo: that brings back the note, its tabs and its place in the favorites. */
export function removeNote({ project, id, title }: Pick<NoteRow, "project" | "id" | "title">): void {
  const tabs = allTabs()
    .filter(({ tab }) => tab.kind === "note" && tab.target === id)
    .map(({ owner, tab }) => ({ owner, tab, at: tabsOf(owner).tabs.indexOf(tab), front: tabsOf(owner).active === tab.id }));
  const on = notesPageOf(window.location.hash);
  const here = on && on.note === id;
  const favor = dropNotePin(id);
  const back = () => {
    leaving.delete(id);
    deletedNotes.delete(id);
    favor();
    for (const { owner, tab, at, front } of tabs) {
      openTab(owner, "note", id, tab.id, !front);
      moveTab(owner, tab.id, at);
    }
    if (here) openNote({ project, note: id });
    notifyBuckets();
  };
  const now = () => {
    if (!leaving.delete(id)) return;
    unkept.delete(id);
    void runNote(HOME, project || null, ["delete", id], removeNote).then((reply) => reply.ok || (back(), showToast(failure(reply), { tone: "error" })));
  };
  leaving.set(id, now);
  deletedNotes.add(id);
  for (const { owner, tab } of tabs) closeTab(owner, tab.id);
  if (here) openNotes();
  notifyBuckets();
  // Gone for good once its Undo is.
  toastManager.add({ title: `Deleted “${title || UNTITLED_NOTE}”`, type: "neutral", timeout: UNDO_MS, data: { actions: [{ label: "Undo", run: back }] }, onClose: now });
}

const kept = (row: NoteRow) => !deletedNotes.has(row.id);

/** `projects`' notes, Rust's `note list` of each, matching `query`; refreshes on reconnect, tab focus, window focus and agent turns. */
export function useNotes(projects: string[], query: string, active = true): { rows: NoteRow[] | null; error: string | null } {
  const words = query.trim();
  const key = projects.join("\n");
  const { daemon } = useDaemonStatus();
  const tick = useSyncExternalStore(subscribeBuckets, getStoreTick);
  const [search, setSearch] = useState<{ key: string; rows: NoteRow[] | null; error: string | null }>({ key: "", rows: null, error: null });
  const [searchVersion, setSearchVersion] = useState(0);

  // A search looks again; the lists themselves are kept fresh above.
  useNoteChanges(useCallback(() => void (words && setSearchVersion((n) => n + 1)), [words]));

  // Each list is read again as it shows or reconnects; the rows kept stay meanwhile, and while offline.
  useEffect(() => {
    if (!daemon || !active) return;
    if (words) setSearchVersion((n) => n + 1);
    else for (const p of projects) fetchProject(p);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, words, daemon, active]);

  // Shared refresh on agent turn end and window focus.
  useNoteRefresh(active, () => {
    if (words) setSearchVersion((n) => n + 1);
    else for (const p of projects) fetchProject(p);
  });

  // Debounced search query (never cached in the shared empty-query buckets).
  useEffect(() => {
    if (!daemon || !words) return;
    let live = true;
    const timer = window.setTimeout(
      () =>
        void Promise.all(projects.map((project) => daemonRun(listArgs(project, words)).then((reply) => ({ project, reply })))).then((replies) => {
          if (!live) return;
          const failed = replies.find((each) => !each.reply.ok);
          const rows = replies.flatMap(({ project, reply }) => (reply.ok ? (reply.notes as Listed[]).map((note) => ({ ...note, project })) : []));
          setSearch({ key: `${key}\0${words}`, rows: rows.toSorted(byNewest), error: failed ? failure(failed.reply) : null });
        }),
      SEARCH_AFTER_MS,
    );
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, words, searchVersion, daemon]);

  return useMemo(() => {
    void tick;
    if (words) return search.key === `${key}\0${words}` ? { ...search, rows: search.rows?.filter(kept) ?? null } : { rows: null, error: null };
    if (projects.length === 0) return { rows: null, error: null };
    const entries = projects.map((p) => buckets.get(p));
    if (entries.some((entry) => entry === undefined)) return { rows: null, error: null };
    const error = entries.find((entry) => entry?.error)?.error ?? null;
    const read = entries.flatMap((entry) => entry!.rows);
    const rows = [...read, ...unsaved(projects, read)].filter(kept).toSorted(byNewest);
    return { rows, error };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, words, tick, search]);
}
