import type { ComponentType } from "react";

import { Compare, Dock, Document, FileDocument, Folder, Globe, Grid, ImageSquare, Phone, PlayCircle, StickyNote } from "../icons";
import { TeamGlyph } from "../icons/worker-glyphs";
import { Clock } from "../landing/icons";
import { TAB_NAMES } from "../../../shared/tabs";
import { HOME_DRAFT } from "../session/draft";

/** What a tab is, kept apart from the store that keeps them (tab-store.ts). */
export const CHAT = "chat";
export const HOME = HOME_DRAFT;
/** The app's own pages: each is the first tab of a strip of its own, as a chat is of its. Its icon and colour (`ink`, and `tone` under a white icon) stand for it, its notes and its schedules everywhere. */
export const PAGES = {
  notes: { name: TAB_NAMES.notes, icon: StickyNote, ink: "text-group-yellow", tone: "bg-group-yellow" },
  scheduled: { name: TAB_NAMES.scheduled, icon: Clock, ink: "text-group-teal", tone: "bg-group-teal" },
} satisfies Record<string, { name: string; icon: ComponentType<{ className?: string }>; ink: string; tone: string }>;
export type Page = keyof typeof PAGES;
// The underscore keeps it apart from Home's per project, whose ids never start with one (tabs/home.rs's `is_page`).
export const pageOwner = (page: Page): string => `${HOME}:_${page}`;
const PAGE_OF = new Map((Object.keys(PAGES) as Page[]).map((page) => [pageOwner(page), page]));
/** The page `owner`'s tabs are, or null for a chat's or Home's. */
export const pageOf = (owner: string): Page | null => PAGE_OF.get(owner) ?? null;
/** The page at `hash`, or null. */
export const pageAt = (hash: string): Page | null => pageOf(pageOwner(hash.slice(1) as Page));
/** Whose tabs show at `hash`: the chat's, the page's, else Home's. */
export const ownerAt = (hash: string): string => {
  if (hash.startsWith("#thread/")) return decodeURIComponent(hash.slice("#thread/".length));
  const page = pageAt(hash);
  return page ? pageOwner(page) : HOME;
};
/** Where `owner`'s tabs show: `ownerAt` the other way. */
export const hashOf = (owner: string): string => (isHome(owner) ? (pageOf(owner) ? `#${pageOf(owner)}` : "") : `#thread/${encodeURIComponent(owner)}`);
/** Whether `owner` is in no session: New chat's, or a page's. */
export const isHome = (owner: string): boolean => owner === HOME || owner.startsWith(`${HOME}:`);
/** Each kind's name and icon, shared by the tab bar and the page under it: a new kind adds one line. */
export const TAB_KINDS = {
  new: { name: TAB_NAMES.new, icon: Globe },
  terminal: { name: TAB_NAMES.terminal, icon: Dock },
  file: { name: TAB_NAMES.file, icon: Document },
  review: { name: TAB_NAMES.review, icon: Compare },
  attachment: { name: TAB_NAMES.attachment, icon: FileDocument },
  background: { name: TAB_NAMES.background, icon: Clock },
  note: { name: TAB_NAMES.note, icon: PAGES.notes.icon },
  actions: { name: TAB_NAMES.actions, icon: PlayCircle },
  browser: { name: TAB_NAMES.browser, icon: Globe },
  mockup: { name: TAB_NAMES.mockup, icon: ImageSquare },
  mockups: { name: TAB_NAMES.mockups, icon: Grid },
  // One Agents tab for both: `workers` on a worker or none, `subagents` on a CLI's own subagent [D80].
  workers: { name: TAB_NAMES.workers, icon: TeamGlyph },
  subagents: { name: TAB_NAMES.subagents, icon: TeamGlyph },
  files: { name: TAB_NAMES.files, icon: Folder },
  device: { name: TAB_NAMES.device, icon: Phone },
  // A schedule's run beside its schedule, by its chat's id.
  run: { name: TAB_NAMES.run, icon: PAGES.scheduled.icon },
} satisfies Record<string, { name: string; icon: ComponentType<{ className?: string }> }>;
export type TabKind = keyof typeof TAB_KINDS;
/**
 * `target`: a file tab's path, the worker or subagent the Agents tab shows (none: the one it picks) [D80], an attachment's `<id>/<name>` [D2104], a note's id [D244], a browser tab's page, a mockups tab's feature id (none: the front feature). A file tab also has the line last asked for, and whether it's
 * the preview the next file takes; a browser tab its profile, none for the default one; a terminal, when it was opened (`made`).
 */
export type Tab = { id: string; kind: TabKind; opener: string; target?: string; line?: number; preview?: boolean; scope?: string; profile?: string; driver?: string; given?: boolean; made?: number };
/** The tab group a browser tab is in: its agent's own [D793]. */
export const groupOf = (tab: Tab | undefined): string | undefined => (tab?.kind === "browser" ? tab.driver : undefined);
/** An agent's tab group, by its session's id: its colour's name and whether it's folded to its chip (tabs/group.rs). */
export type TabGroup = { color: string; folded?: boolean };
export type Tabs = { tabs: Tab[]; active: string; groups: Record<string, TabGroup>; /** When the tab ⇧⌘T brings back closed. */ closed?: number | null };
/** Whether `tab` is in a group folded to its chip. */
export const isFolded = (now: Tabs, tab: Tab | undefined): boolean => now.groups[groupOf(tab) ?? ""]?.folded === true;
