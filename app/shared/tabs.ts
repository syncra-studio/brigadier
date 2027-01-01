// A session tab's name, both apps' (the desktop's tab bar and the phone's Tabs sheet): each kind's, and a tab's own.
import { baseName } from "./files";
import { TERMINAL_WORDS } from "./terminal";

/** Each kind's name; one Agents tab for both `workers` and `subagents` [D80]. */
export const TAB_NAMES = {
  new: "New tab",
  terminal: TERMINAL_WORDS.name,
  file: "File",
  pr: "Pull request",
  review: "Review",
  attachment: "Attachment",
  background: "Background history",
  note: "Note",
  notes: "Notes",
  actions: "Actions",
  browser: "Browser",
  mockup: "Mockup",
  mockups: "Mockups",
  workers: "Agents",
  subagents: "Agents",
  files: "Files",
  device: "Simulators",
  schedule: "Schedule",
  scheduled: "Scheduled",
  run: "Chat",
} as const;

/** A kind's name, else the kind itself. */
export const kindName = (kind: string): string => TAB_NAMES[kind as keyof typeof TAB_NAMES] ?? kind;

/** A PR named in full, the same from any project. */
export const isRef = (target?: string | null) => /^[^/#]+(?:\/[^/#]+){2,}#\d+$/.test(target ?? "");

/** A PR tab's name: the list's, "repo #12" for one named in full, else "#12". */
export const prTabName = (target: string) => (target === "list" || !target ? "Pull requests" : target.includes("#") ? target.slice(target.indexOf("/") + 1).replace("#", " #") : `#${target}`);

/** A tab's name without its live title: an attachment's, a file's, a PR's, else its kind's (a Review, Agents, Note or
 * Schedule tab keeps its kind's, whatever it shows). */
export function tabName(tab: { kind: string; target?: string | null }): string {
  const target = tab.target ?? undefined;
  if (tab.kind === "attachment") return target?.split("/")[1] ?? TAB_NAMES.attachment;
  if (target === undefined || ["review", "workers", "subagents", "note", "notes", "schedule", "scheduled", "run", "mockups"].includes(tab.kind)) return kindName(tab.kind);
  return tab.kind === "pr" ? prTabName(target) : baseName(target);
}

/** A terminal tab's name among its chat's `tabs`: numbered as they were opened when there are several, so moving one renames none. */
export function terminalName(id: string, tabs: readonly { id: string; kind: string; made?: number }[]): string {
  const ids = tabs.filter((tab) => tab.kind === "terminal").sort((a, b) => (a.made ?? 0) - (b.made ?? 0)).map((tab) => tab.id);
  return ids.length > 1 && ids.includes(id) ? `${TERMINAL_WORDS.name} ${ids.indexOf(id) + 1}` : TERMINAL_WORDS.name;
}
