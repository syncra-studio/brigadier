import { createContext, useCallback, useContext, useEffect, useRef } from "react";

import { useDaemonStatus } from "../daemon";
import { useRowsWord } from "../daemon-hooks";
import { useHomeProject } from "../home/start";
import { daemonRun } from "../session/composer";
import { HOME } from "../shell/tab-store";
import { readPins } from "../sidebar/pin-store";
import type { ModelChoice } from "../../../shared/session/model";

// What changed a note, so each other view of it reads it again: its tab, the notes column, the New tab [D922].
// `to`: the project it's on its way to ("" for none), told as the move starts; both projects are told again once it lands or not.
type NoteChange = { note: string; project: string | null; owner: string; to?: string };
const listeners = new Set<(change: NoteChange, from: unknown) => void>();
const CHANGES = new Set(["write", "rename", "pin", "delete"]);

/** Calls `listener` for every change to a note, whoever makes it, until what it returns is called. */
export function onNoteChange(listener: (change: NoteChange, from: unknown) => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** Calls `onChange` for each change to a note made by anyone but `self`, with its affected project/owner scope. */
export function useNoteChanges(onChange: (note: string, project: string | null, owner: string) => void, self?: unknown): void {
  useEffect(
    () =>
      onNoteChange((change, from) => {
        if (from !== self) onChange(change.note, change.project, change.owner);
      }),
    [onChange, self],
  );
}

/** Re-reads notes when any session turn ends or the window gets focus, so agent-made notes and file edits show at once. */
export function useNoteRefresh(active: boolean, onRefresh: () => void): void {
  const { daemon } = useDaemonStatus();
  const moved = useRowsWord((rows) =>
    rows ? `${rows.length}\n${rows.reduce((last, row) => Math.max(last, row.finished, row.touched ?? 0), 0)}` : "",
  );
  const latest = useRef(onRefresh);
  latest.current = onRefresh;
  const seen = useRef(moved);
  useEffect(() => {
    if (!daemon || !active || moved === seen.current) return;
    seen.current = moved;
    latest.current();
  }, [moved, daemon, active]);
  useEffect(() => {
    if (!daemon || !active) return;
    const onFocus = () => latest.current();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [daemon, active]);
}

/** On the Notes page: the open note's project ("" for projectless notes), the model its chat starts on, and whether models are still loading. */
export const NotesProject = createContext<{ project: string; model: ModelChoice | null; modelsLoading?: boolean } | undefined>(undefined);

/** The project a note view of `owner` names with `--project`: Home's only (null for projectless notes). */
export function useNotesProject(owner: string): string | null {
  const home = useHomeProject();
  const page = useContext(NotesProject);
  if (owner !== HOME) return null;
  if (page !== undefined) return page.project || null;
  return home?.id ?? null;
}

/**
 * `note <owner> …`: a session's notes are its project's, Home's those of the project it shows, or none's for a chat
 * [D913 D921]. A change it makes is told to the other views, `self` (the caller) left out.
 */
export function useNoteRun(owner: string, self?: unknown): typeof daemonRun {
  const project = useNotesProject(owner);
  return useCallback((args: string[]) => runNote(owner, project, args, self), [owner, project, self]);
}

/** `note <owner> … --project <project>`, its change told to the other views but `self`'s. */
export function runNote(owner: string, project: string | null, args: string[], self?: unknown): ReturnType<typeof daemonRun> {
  const to = args[0] === "move" ? args[2]! : undefined;
  const tell = (change: Partial<NoteChange>) => [...listeners].forEach((listener) => listener({ note: args[1]!, project, owner, ...change }, self));
  if (to !== undefined) tell({ to });
  return daemonRun(["note", owner, ...args, ...(project ? ["--project", project] : [])]).then((reply) => {
    if (to !== undefined) {
      tell({});
      tell({ project: to || null });
      // Rust moved its sidebar pin along.
      if (reply.ok) readPins();
    } else if (reply.ok && CHANGES.has(args[0]!)) tell({});
    return reply;
  });
}
