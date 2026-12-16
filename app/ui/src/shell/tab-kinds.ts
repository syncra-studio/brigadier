import type { ComponentType } from "react";

import { Compare, Dock, Document, FileDocument, Globe, Grid, ImageSquare, PlayCircle, StickyNote } from "../icons";
import { TeamGlyph } from "../icons/worker-glyphs";
import { Clock, PullRequestOpen } from "../landing/icons";
import { TERMINAL_WORDS } from "../../../shared/terminal";
import { MOCKUPS_WORDS } from "../../../shared/mockup";
import { HOME_DRAFT } from "../session/draft";

/** What a tab is, kept apart from the store that keeps them (tab-store.ts). */
export const CHAT = "chat";
export const HOME = HOME_DRAFT;
/** Each kind's name and icon, shared by the tab bar and the page under it: a new kind adds one line. */
export const TAB_KINDS = {
  new: { name: "New tab", icon: Globe },
  terminal: { name: TERMINAL_WORDS.name, icon: Dock },
  file: { name: "File", icon: Document },
  pr: { name: "Pull request", icon: PullRequestOpen },
  review: { name: "Review", icon: Compare },
  attachment: { name: "Attachment", icon: FileDocument },
  background: { name: "Background history", icon: Clock },
  note: { name: "Note", icon: StickyNote },
  actions: { name: "Actions", icon: PlayCircle },
  browser: { name: "Browser", icon: Globe },
  mockup: { name: "Mockup", icon: ImageSquare },
  mockups: { name: MOCKUPS_WORDS.name, icon: Grid },
  // One Agents tab for both: `workers` on a worker or none, `subagents` on a CLI's own subagent [D80].
  workers: { name: "Agents", icon: TeamGlyph },
  subagents: { name: "Agents", icon: TeamGlyph },
} satisfies Record<string, { name: string; icon: ComponentType<{ className?: string }> }>;
export type TabKind = keyof typeof TAB_KINDS;
/**
 * `target`: a file tab's path, a PR tab's number [D1014], the worker or subagent the Agents tab shows (none: the one it picks) [D80], an attachment's `<id>/<name>` [D2104], a note's id [D244], a browser tab's page. A file tab also has the line last asked for, and whether it's
 * the preview the next file takes; a browser tab its profile, none for the default one.
 */
export type Tab = { id: string; kind: TabKind; opener: string; target?: string; line?: number; preview?: boolean; scope?: string; profile?: string; driver?: string; given?: boolean };
/** The tab group a browser tab is in: its agent's own [D793]. */
export const groupOf = (tab: Tab | undefined): string | undefined => (tab?.kind === "browser" ? tab.driver : undefined);
/** A PR named in full, the same from any project. */
export const isRef = (target?: string) => /^[^/#]+(?:\/[^/#]+){2,}#\d+$/.test(target ?? "");
/** An agent's tab group, by its session's id: its colour's name and whether it's folded to its chip (tabs/group.rs). */
export type TabGroup = { color: string; folded?: boolean };
export type Tabs = { tabs: Tab[]; active: string; groups: Record<string, TabGroup> };
/** Whether `tab` is in a group folded to its chip. */
export const isFolded = (now: Tabs, tab: Tab | undefined): boolean => now.groups[groupOf(tab) ?? ""]?.folded === true;
