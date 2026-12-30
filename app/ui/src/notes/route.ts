import { view } from "../daemon";
import { homeProject } from "../home/start";
import { setNoteEmoji, setNoteTitle } from "../note/meta";
import { store } from "../onboarding/api";
import { newId } from "../session/store";
import { openPage } from "../shell/page-place";
import { CHAT, currentOwner, isHome, openTab, pageOf, pageOwner, selectTab } from "../shell/tab-store";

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

/** An edit not kept yet, by note, and the revision it was made on (null for none): its tab, opened again, goes on from it. */
export const unkept = new Map<string, { content: { emoji: string | null; title: string; body: string }; base: string | null }>();

/** The project whose notes the page shows ("" for none's), or null for every one's. */
export const shownProject = store<string | null>(null);

/** The project a new note starts in: the one Notes shows, the open chat's, else Home's picked one, else none. */
function newNoteProject(): string {
  const owner = currentOwner();
  if (pageOf(owner) === "notes") return shownProject.get() ?? "";
  return (isHome(owner) ? homeProject() : view.rows?.find((row) => row.id === owner)?.project) ?? "";
}

/** A new note in its tab beside the Notes page, its cursor ready, from anywhere; `title` and `body` are kept as it opens. */
export function newNote(title = "", body = "", emoji: string | null = null): void {
  const note = newId();
  if (title || body) {
    unkept.set(note, { content: { emoji, title, body }, base: null });
    setNoteTitle(note, title);
    setNoteEmoji(note, emoji);
  }
  openNote({ project: newNoteProject(), note });
}
