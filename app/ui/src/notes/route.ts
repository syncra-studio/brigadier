import { setNoteEmoji, setNoteTitle } from "../note/meta";
import { store } from "../onboarding/api";
import { newId } from "../session/store";
import { openPage } from "../shell/page-place";
import { closeSheets } from "../shell/close-sheets";

/*
 * The Notes page: its list at `#notes`, a note open in it at `#notes/<project>/<note>`.
 */

const PREFIX = "#notes";
/** URL segment for notes in no project (`<data>/notes/`): `-` is outside `check_id` so it never collides with a project id. */
const NONE_SEGMENT = "-";

export type OpenNote = { project: string; note: string };

/** null off Notes; "" for its list; else the named note (`project === ""` for projectless notes). */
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

/** Opens the Notes list. */
export const openNotes = (): void => openPage("notes");

/** Opens `note` of `project` in the Notes page. */
export function openNote({ project, note }: OpenNote): void {
  startsIn.set(note, project);
  closeSheets();
  window.location.hash = `${PREFIX}/${encodeURIComponent(project || NONE_SEGMENT)}/${encodeURIComponent(note)}`;
}

/** An edit not kept yet, by note, and the revision it was made on (null for none): the note, opened again, goes on from it. */
export const unkept = new Map<string, { content: { emoji: string | null; title: string; body: string }; base: string | null }>();

/** Each note's last write, so one opened again at once reads what it left. */
export const writing = new Map<string, Promise<void>>();

/** The project whose notes the page shows ("" for none's), or null for every one's. */
export const shownProject = store<string | null>(null);

/** A new note in the Notes page, in the project its list shows, its cursor ready; `title` and `body` are kept as it opens. */
export function newNote(title = "", body = "", emoji: string | null = null): void {
  const note = newId();
  if (title || body) {
    unkept.set(note, { content: { emoji, title, body }, base: null });
    setNoteTitle(note, title);
    setNoteEmoji(note, emoji);
  }
  openNote({ project: shownProject.get() ?? "", note });
}
