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
  const [project, note] = hash.slice(PREFIX.length + 1).split("/").map(decodeURIComponent);
  return project && note ? { project, note } : "";
}

/** Opens `note` of `project` on the page, or the page with none. */
export function openNote(open?: OpenNote): void {
  window.location.hash = open ? `${PREFIX}/${encodeURIComponent(open.project)}/${encodeURIComponent(open.note)}` : PREFIX;
}
