/*
 * The Notes page: `#notes`, and `#notes/<project>/<note>` with a note open. Every project's notes in the sidebar, a note
 * opened or made in the main area with no tab.
 */

const PREFIX = "#notes";

export type OpenNote = { project: string; note: string };

/** null off the page; "" on it with no note open; else the open note. */
export function notesPageOf(hash: string): OpenNote | "" | null {
  if (hash === PREFIX) return "";
  if (!hash.startsWith(`${PREFIX}/`)) return null;
  try {
    const [project, note] = hash.slice(PREFIX.length + 1).split("/").map(decodeURIComponent);
    return project && note ? { project, note } : "";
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

/** The open note's own File actions, which its sidebar row's menu takes: its content as edited, kept or not, and its Delete. */
export type OwnNote = { content: () => { emoji: string | null; title: string; body: string }; remove: () => Promise<string | null> };
let own: OwnNote | null = null;
export function ownNote(actions: OwnNote): () => void {
  own = actions;
  return () => void (own === actions && (own = null));
}
export const openOwn = () => own;

/** Opens `note` of `project` on the page, or the page with none, once the open note's edit is kept. */
export function openNote(open?: OpenNote): void {
  const go = () => void (window.location.hash = open ? `${PREFIX}/${encodeURIComponent(open.project)}/${encodeURIComponent(open.note)}` : PREFIX);
  if (leaving) leaving(go);
  else go();
}
