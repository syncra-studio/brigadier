import { newId } from "../session/store";
import { openInPlace } from "../sidebar/in-place";

/*
 * The Notes page: `#notes`, and `#notes/<project>/<note>` with a note open. Every project's notes in the sidebar, a note
 * opened or made in the main area with no tab.
 */

const PREFIX = "#notes";
/** URL segment for notes in no project (`<data>/notes/`): `-` is outside `check_id` so it never collides with a project id. */
const NONE_SEGMENT = "-";

export type OpenNote = { project: string; note: string };

/** null off the page; "" on it with no note open; else the open note (`project === ""` for projectless notes). */
export function notesPageOf(hash: string): OpenNote | "" | null {
  if (hash === PREFIX) return "";
  if (!hash.startsWith(`${PREFIX}/`)) return null;
  try {
    const [rawProject, note] = hash.slice(PREFIX.length + 1).split("/").map(decodeURIComponent);
    if (!rawProject || !note) return "";
    return { project: rawProject === NONE_SEGMENT ? "" : rawProject, note };
  } catch {
    // A malformed address (`%`) is the page with none open.
    return "";
  }
}

/** The notes deleted here this run: Back to one shows none open, never a new note under its id. */
export const deletedNotes = new Set<string>();

// The open note's: keeps its edit before the page leaves it, and stays while that edit isn't kept.
let leaving: ((go: () => void) => void) | null = null;
export function holdLeave(hold: (go: () => void) => void): () => void {
  leaving = hold;
  return () => void (leaving === hold && (leaving = null));
}

/** The open note's own File actions, which its sidebar row's menu takes: its content as edited, kept or not, its move and its Delete. */
type OwnNote = { content: () => { emoji: string | null; title: string; body: string }; move: (to: string) => void; remove: () => Promise<string | null> };
let own: OwnNote | null = null;
export function ownNote(actions: OwnNote): () => void {
  own = actions;
  return () => void (own === actions && (own = null));
}
export const openOwn = () => own;

/** Opens `note` of `project` on the page, or the page with none, once the open note's edit is kept: in the Library's
 *  pane where it shows, else the sheet. */
export function openNote(open?: OpenNote): void {
  const segment = open ? (open.project === "" ? NONE_SEGMENT : encodeURIComponent(open.project)) : "";
  const go = () => {
    if (notesPageOf(window.location.hash) === null && openInPlace("notes", open ?? null)) return;
    window.location.hash = open ? `${PREFIX}/${segment}/${encodeURIComponent(open.note)}` : PREFIX;
  };
  if (leaving) leaving(go);
  else go();
}

/** The list's kept pick: a project's id, `""` for the notes in none, or every project's; one store for every list. */
export const PICK = "notes.project";
export const ALL = "all";
const picked = new Set<() => void>();
export const subscribePick = (on: () => void) => (picked.add(on), () => void picked.delete(on));
export const pickOf = () => localStorage.getItem(PICK);
export function setPick(next: string): void {
  localStorage.setItem(PICK, JSON.stringify(next));
  picked.forEach((on) => on());
}

// What each list in sight shows, the last shown last: the Library keeps its page mounted, hidden under another pane.
const lists = new Set<{ project: string }>();
export function showsNotes(project: string): () => void {
  const list = { project };
  lists.add(list);
  return () => void lists.delete(list);
}

/** A new note, its cursor ready: in the project the Notes page shows, else (All projects, or from anywhere else) in none. */
export function newNote(): void {
  const list = [...lists].at(-1);
  // A project picked the last time would leave the new note out of the list it opens beside.
  if (!list) setPick(ALL);
  openNote({ project: !list || list.project === ALL ? "" : list.project, note: newId() });
}
