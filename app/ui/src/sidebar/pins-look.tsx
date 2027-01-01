import type { ComponentType, ReactNode } from "react";

import type { AppPagePinId } from "../../../shared/pins";
import { NavBadge } from "../components/nav";
import { FileIcon } from "../icons/file-types";
import { type IconProps, Plugin } from "../icons";
import { PluginFilled } from "../icons/pins";
import { PAGES, type TabKind, TAB_KINDS } from "../shell/tab-kinds";

// How each kind of pin looks: its outline picture, in a theme group's colour on its tile.

export function pageIcon(page: AppPagePinId, className?: string): ReactNode {
  const Icon = page === "extensions" ? Plugin : PAGES[page].icon;
  return <Icon className={className} />;
}

// An app page's colour: its tile's picture's (`ink`), and its chip's under a white one.
export const PAGE_LOOKS: Record<AppPagePinId, { ink: string; icon: ComponentType<IconProps>; tone: string }> = {
  notes: PAGES.notes,
  scheduled: PAGES.scheduled,
  extensions: { ink: "text-group-purple", icon: PluginFilled, tone: "bg-group-purple" },
};

// A Settings page's tone as its tile's picture's, each written out: Tailwind makes only the classes it sees.
export const SETTINGS_INKS: Record<string, string> = Object.fromEntries(
  ["text-group-blue", "text-group-brown", "text-group-cyan", "text-group-green", "text-group-grey", "text-group-indigo", "text-group-orange", "text-group-pink", "text-group-purple", "text-group-red", "text-group-teal"].map((each) => [each.replace("text-", "bg-"), each]),
);

/** An app page in ⌘K: Notes and Scheduled in their one outlined icon, Extensions its chip. */
export const PageChip = ({ page }: { page: AppPagePinId }) => (page === "extensions" ? <NavBadge {...PAGE_LOOKS[page]} /> : pageIcon(page, PAGE_LOOKS[page].ink));

// A tab kind's colour: Notes', Scheduled's and a bare web page's own where it is one of those, else the nearest
// Settings or project page's (a terminal is project Setup's orange, a review Git's pink, Agents Providers' purple).
// Some pictures (a file's, the Agents glyph) bring their own colour: this wins.
const TAB_INKS: Record<TabKind, string> = {
  new: "text-group-grey!",
  terminal: "text-group-orange!",
  file: "text-group-blue!",
  review: "text-group-pink!",
  attachment: "text-group-cyan!",
  background: "text-group-brown!",
  note: PAGES.notes.ink,
  actions: "text-group-red!",
  browser: "text-group-grey!",
  mockup: "text-group-teal!",
  mockups: "text-group-teal!",
  workers: "text-group-purple!",
  subagents: "text-group-purple!",
  files: "text-group-blue!",
  device: "text-group-indigo!",
  run: PAGES.scheduled.ink,
};

/** A pinned tab's picture in its colour; a file's is its type's glyph. */
export function tabIcon(kind: string, label: string): ReactNode {
  const known = (kind in TAB_KINDS ? kind : "new") as TabKind;
  const Icon = TAB_KINDS[known].icon;
  return known === "file" ? <FileIcon name={label} className={TAB_INKS.file} /> : <Icon className={TAB_INKS[known]} />;
}
