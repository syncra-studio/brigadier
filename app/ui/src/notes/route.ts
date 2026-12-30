import { view } from "../daemon";
import { homeProject } from "../home/start";
import { store } from "../onboarding/api";
import { newId } from "../session/store";
import type { Turn } from "../components/two-up";
import { openPage } from "../shell/page-place";
import { CHAT, currentOwner, isHome, openTab, pageOwner, selectTab } from "../shell/tab-store";

/*
 * The Notes page at `#notes`, and each note opened from it in its own tab (`note`) beside it. `#notes/<project>/<note>`
 * opens that note there.
 */

const PREFIX = "#notes";
/** URL segment for notes in no project (`<data>/notes/`): `-` is outside `check_id` so it never collides with a project id. */
const NONE_SEGMENT = "-";

export type OpenNote = { project: string; note: string };

/** null off the old hash; "" for the Notes list; else the named note (`project === ""` for projectless notes). */
export function notesPageOf(hash: string): OpenNote | "" | null {
  if (hash === PREFIX) return "";
  if (!hash.startsWith(`${PREFIX}/`)) return null;
  try {
    const [rawProject, note] = hash.slice(PREFIX.length + 1).split("/").map(decodeURIComponent);
    if (!rawProject || !note) return "";
    return { project: rawProject === NONE_SEGMENT ? "" : rawProject, note };
  } catch {
    return "";
  }
}

/** The notes deleted here this run: Back to one never brings it back blank. */
export const deletedNotes = new Set<string>();

/** The starting project for a note opened before its first write, by note id. */
const startsIn = new Map<string, string>();
export const setStartProject = (note: string, project: string): void => void startsIn.set(note, project);
export const peekStartProject = (note: string): string | undefined => startsIn.get(note);

/** Opens the Notes page itself. */
export function openNotes(): void {
  selectTab(pageOwner("notes"), CHAT);
  openPage("notes");
}

/** Opens `note` of `project` in its tab beside the Notes page. */
export function openNote({ project, note }: OpenNote): void {
  startsIn.set(note, project);
  openTab(pageOwner("notes"), "note", note);
  openPage("notes");
}

/** The page both sides: `item`: the note open, none for the first there is. The same in every chat. */
export const notesPlace = store<{ item?: string; turn: Turn }>({ turn: "list" });

// Keeps the last edit of the note the page has open before another takes its place.
let keepsFirst: ((go: () => void) => void) | null = null;
export function keepFirst(leave: (go: () => void) => void): () => void {
  keepsFirst = leave;
  return () => void (keepsFirst === leave && (keepsFirst = null));
}

/** Opens `note` of `project` in the page. */
export function pickNote(project: string, note: string): void {
  const go = () => {
    startsIn.set(note, project);
    notesPlace.set({ item: note, turn: "item" });
  };
  if (keepsFirst && notesPlace.get().item !== note) keepsFirst(go);
  else go();
}

/** The project a new note starts in: the open chat's, else Home's picked one, else none. */
export function newNoteProject(): string {
  const owner = currentOwner();
  return (isHome(owner) ? homeProject() : view.rows?.find((row) => row.id === owner)?.project) ?? "";
}

/** A new note in the Notes page, its cursor ready, from anywhere. */
export function newNote(): void {
  pickNote(newNoteProject(), newId());
  openNotes();
}
