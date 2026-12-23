import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";

import { useDaemonStatus } from "../daemon";
import { showToast } from "../components/toast";
import { onNoteChange, runNote, useNoteChanges, useNoteRefresh } from "../note/run";
import { daemonRun, failure } from "../session/composer";
import { allTabs, closeTab, HOME } from "../shell/tab-store";
import { dropNotePin, toggleNotePin } from "../sidebar/pins";
import { type Listed, splitHead } from "../../../shared/notes";
import { deletedNotes } from "./route";

/* Shared per-project notes store and query hook, kept fresh as UI edits, tab focus, or agent turns land. */

/** Projectless notes (`<data>/notes/`), matching mobile. */
const NONE = "";
/** How long a deleted note waits for Undo, as long as the list says it's gone. */
const UNDO_MS = 12_000;
/** Waits this long after typing before the search is asked, as the notes column does. */
const SEARCH_AFTER_MS = 120;

export type NoteRow = Listed & { project: string };

const byNewest = (a: NoteRow, b: NoteRow) => Number(b.pinned) - Number(a.pinned) || b.at - a.at;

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
// be any's. A list showing (or being read) is read again; one that isn't is forgotten, so it never comes back stale.
onNoteChange(({ note, project, owner, to }) => {
  if (to !== undefined) return showMoved(note, to);
  for (const each of owner === HOME ? [project ?? NONE] : new Set([...buckets.keys(), ...inFlight.keys()])) {
    if (storeListeners.size > 0 || inFlight.has(each)) fetchProject(each);
    else buckets.delete(each);
  }
});

// Notes on their way out: Rust deletes each once Undo is gone, or as the window closes.
const leaving = new Map<string, () => void>();
window.addEventListener("pagehide", () => leaving.forEach((now) => now()));

/** Takes `note` out of every list and tab at once; what it returns brings it back, nothing of it lost. `pinned`: in the sidebar. */
export function removeNote({ project, id, title, head }: NoteRow, pinned: boolean): () => void {
  const back = () => {
    window.clearTimeout(timer);
    leaving.delete(id);
    deletedNotes.delete(id);
    if (pinned) toggleNotePin(project, id, title, splitHead(head).emoji);
    notifyBuckets();
  };
  const now = () => {
    window.clearTimeout(timer);
    leaving.delete(id);
    void runNote(HOME, project || null, ["delete", id], removeNote).then((reply) => reply.ok || (back(), showToast(failure(reply), { tone: "error" })));
  };
  const timer = window.setTimeout(now, UNDO_MS);
  leaving.set(id, now);
  deletedNotes.add(id);
  dropNotePin(id);
  for (const { owner, tab } of allTabs()) if (tab.kind === "note" && tab.target === id) closeTab(owner, tab.id);
  notifyBuckets();
  return back;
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
    const rows = entries.flatMap((entry) => entry!.rows).filter(kept).toSorted(byNewest);
    return { rows, error };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, words, tick, search]);
}
