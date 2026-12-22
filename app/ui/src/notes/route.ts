import { view } from "../daemon";
import { homeProject } from "../home/start";
import { newId } from "../session/store";
import { closeSheets } from "../shell/close-sheets";
import { currentOwner, HOME, openTab, tabsOf } from "../shell/tab-store";

/*
 * Notes as full-page tabs: the Notes library tab (`notes`) and each note's own tab (`note`). Old `#notes` and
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

/** Opens the Notes library tab in the current chat, or on Home when in no chat. */
export function openNotes(): void {
  closeSheets();
  openTab(currentOwner(), "notes");
}

/** Opens `note` of `project` as a tab where the user is, or the Notes library tab when omitted. */
export function openNote(open?: OpenNote): void {
  closeSheets();
  const owner = currentOwner();
  if (!open) return void openTab(owner, "notes");
  startsIn.set(open.note, open.project);
  openTab(owner, "note", open.note);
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

// What each Notes library tab in sight shows, the last shown last.
const lists = new Set<{ project: string }>();
export function showsNotes(project: string): () => void {
  const list = { project };
  lists.add(list);
  return () => void lists.delete(list);
}

/** A new note, its cursor ready: opens as a tab where the user is, starting in the Notes list's filtered project if that
 *  tab is in front, else the open chat's project, else Home's picked project (or no project). */
export function newNote(): void {
  closeSheets();
  const owner = currentOwner();
  const list = [...lists].at(-1);
  const { tabs, active } = tabsOf(owner);
  const onNotes = tabs.some((tab) => tab.id === active && tab.kind === "notes");
  const hereProject = owner === HOME ? (homeProject() ?? "") : (view.rows?.find((row) => row.id === owner)?.project ?? "");
  const project = onNotes && list && list.project !== ALL ? list.project : hereProject;
  openNote({ project, note: newId() });
}
