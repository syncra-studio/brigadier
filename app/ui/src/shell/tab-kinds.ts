import type { ComponentType } from "react";

import { Compare, Dock, Document, FileDocument, Globe, Grid, ImageSquare, PlayCircle, StickyNote } from "../icons";
import { TeamGlyph } from "../icons/worker-glyphs";
import { Clock } from "../landing/icons";
import { TAB_NAMES } from "../../../shared/tabs";
import { HOME_DRAFT } from "../session/draft";

/** What a tab is, kept apart from the store that keeps them (tab-store.ts). */
export const CHAT = "chat";
export const HOME = HOME_DRAFT;
/** Each kind's name and icon, shared by the tab bar and the page under it: a new kind adds one line. */
export const TAB_KINDS = {
  new: { name: TAB_NAMES.new, icon: Globe },
  terminal: { name: TAB_NAMES.terminal, icon: Dock },
  file: { name: TAB_NAMES.file, icon: Document },
  review: { name: TAB_NAMES.review, icon: Compare },
  attachment: { name: TAB_NAMES.attachment, icon: FileDocument },
  background: { name: TAB_NAMES.background, icon: Clock },
  note: { name: TAB_NAMES.note, icon: StickyNote },
  notes: { name: TAB_NAMES.notes ?? "Notes", icon: StickyNote },
  actions: { name: TAB_NAMES.actions, icon: PlayCircle },
  browser: { name: TAB_NAMES.browser, icon: Globe },
  mockup: { name: TAB_NAMES.mockup, icon: ImageSquare },
  mockups: { name: TAB_NAMES.mockups, icon: Grid },
  // One Agents tab for both: `workers` on a worker or none, `subagents` on a CLI's own subagent [D80].
  workers: { name: TAB_NAMES.workers, icon: TeamGlyph },
  subagents: { name: TAB_NAMES.subagents, icon: TeamGlyph },
  schedule: { name: TAB_NAMES.schedule, icon: Clock },
  scheduled: { name: TAB_NAMES.scheduled ?? "Scheduled", icon: Clock },
} satisfies Record<string, { name: string; icon: ComponentType<{ className?: string }> }>;
export type TabKind = keyof typeof TAB_KINDS;
/**
 * `target`: a file tab's path, the worker or subagent the Agents tab shows (none: the one it picks) [D80], an attachment's `<id>/<name>` [D2104], a note's id [D244], a schedule's id (none: a new one), a browser tab's page, a mockups tab's feature id (none: the front feature). A file tab also has the line last asked for, and whether it's
 * the preview the next file takes; a browser tab its profile, none for the default one.
 */
export type Tab = { id: string; kind: TabKind; opener: string; target?: string; line?: number; preview?: boolean; scope?: string; profile?: string; driver?: string; given?: boolean };
/** The tab group a browser tab is in: its agent's own [D793]. */
export const groupOf = (tab: Tab | undefined): string | undefined => (tab?.kind === "browser" ? tab.driver : undefined);
/** An agent's tab group, by its session's id: its colour's name and whether it's folded to its chip (tabs/group.rs). */
export type TabGroup = { color: string; folded?: boolean };
export type Tabs = { tabs: Tab[]; active: string; groups: Record<string, TabGroup> };
/** Whether `tab` is in a group folded to its chip. */
export const isFolded = (now: Tabs, tab: Tab | undefined): boolean => now.groups[groupOf(tab) ?? ""]?.folded === true;
