import { createContext, useCallback, useContext, useEffect } from "react";

import { useHomeProject } from "../home/start";
import { daemonRun } from "../session/composer";
import { HOME } from "../shell/tab-store";
import type { ModelChoice } from "../../../shared/session/model";

// What changed a note, so each other view of it reads it again: its tab, the notes column, the New tab [D922].
type NoteChange = { note: string; project: string | null; owner: string };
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
  return daemonRun(["note", owner, ...args, ...(project ? ["--project", project] : [])]).then((reply) => {
    if (reply.ok && CHANGES.has(args[0]!)) {
      const change: NoteChange = { note: args[1]!, project, owner };
      for (const listener of [...listeners]) listener(change, self);
    }
    return reply;
  });
}
