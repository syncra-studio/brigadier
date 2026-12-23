import { view } from "../daemon";
import { homeProject } from "../home/start";
import { store } from "../onboarding/api";
import { newId } from "../session/store";
import type { Turn } from "../components/two-up";
import { closeSheets } from "../shell/close-sheets";
import { currentOwner, HOME, openTab } from "../shell/tab-store";

/*
 * Notes as full-page tabs: the Notes page (`notes`) and each note's own tab (`note`). Old `#notes` and
 * `#notes/<project>/<note>` addresses still parse and open in the current strip.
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

/** Opens the Notes page in the current chat, or on Home when in no chat. */
export function openNotes(): void {
  closeSheets();
  openTab(currentOwner(), "notes");
}

/** Opens `note` of `project` as a tab where the user is, or the Notes page when omitted. */
export function openNote(open?: OpenNote): void {
  closeSheets();
  const owner = currentOwner();
  if (!open) return void openTab(owner, "notes");
  startsIn.set(open.note, open.project);
  openTab(owner, "note", open.note);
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
  return (owner === HOME ? homeProject() : view.rows?.find((row) => row.id === owner)?.project) ?? "";
}

/** A new note in the Notes page, its cursor ready, from anywhere. */
export function newNote(): void {
  pickNote(newNoteProject(), newId());
  openNotes();
}
