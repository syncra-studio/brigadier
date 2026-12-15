import type { ComponentType, ReactNode } from "react";

import type { AppPagePinId } from "../../../shared/pins";
import { NavBadge } from "../components/nav";
import { FileIcon } from "../icons/file-types";
import { BarChart, Clock, type IconProps, Plugin, PullRequestOpen } from "../icons";
import { BarChartFilled, ClockFilled, PluginFilled, PullRequestFilled, StickyNoteFilled } from "../icons/pins";
import { StickyNote } from "../icons/tab";
import { type TabKind, TAB_KINDS } from "../shell/tab-store";

// How each kind of pin looks: its outline picture, in a theme group's colour on its tile.

export function pageIcon(page: AppPagePinId, className?: string): ReactNode {
  if (page === "pulls") return <PullRequestOpen className={className} />;
  if (page === "notes") return <StickyNote className={className} />;
  if (page === "scheduled") return <Clock className={className} />;
  if (page === "extensions") return <Plugin className={className} />;
  return <BarChart className={className} />;
}

// An app page's colour: its tile's picture's (`ink`), and its chip's under a filled white one.
export const PAGE_LOOKS: Record<AppPagePinId, { ink: string; icon: ComponentType<IconProps>; tone: string }> = {
  pulls: { ink: "text-group-green", icon: PullRequestFilled, tone: "bg-group-green" },
  notes: { ink: "text-group-yellow", icon: StickyNoteFilled, tone: "bg-group-yellow" },
  scheduled: { ink: "text-group-teal", icon: ClockFilled, tone: "bg-group-teal" },
  extensions: { ink: "text-group-purple", icon: PluginFilled, tone: "bg-group-purple" },
  usage: { ink: "text-group-orange", icon: BarChartFilled, tone: "bg-group-orange" },
};

// A Settings page's tone as its tile's picture's, each written out: Tailwind makes only the classes it sees.
export const SETTINGS_INKS: Record<string, string> = Object.fromEntries(
  ["text-group-blue", "text-group-brown", "text-group-cyan", "text-group-green", "text-group-grey", "text-group-indigo", "text-group-orange", "text-group-pink", "text-group-purple", "text-group-red", "text-group-teal"].map((each) => [each.replace("text-", "bg-"), each]),
);

/** An app page's chip, as ⌘K shows it. */
export const PageChip = ({ page }: { page: AppPagePinId }) => <NavBadge icon={PAGE_LOOKS[page].icon} tone={PAGE_LOOKS[page].tone} />;

// A tab kind's colour: Pull requests', Notes' and a bare web page's own where it is one of those, else the nearest
// Settings or project page's (a terminal is project Setup's orange, a review Git's pink, Agents Providers' purple).
// Some pictures (a file's, the Agents glyph) bring their own colour: this wins.
const TAB_INKS: Record<TabKind, string> = {
  new: "text-group-grey!",
  terminal: "text-group-orange!",
  file: "text-group-blue!",
  pr: "text-group-green!",
  review: "text-group-pink!",
  attachment: "text-group-cyan!",
  background: "text-group-brown!",
  note: "text-group-yellow!",
  actions: "text-group-red!",
  browser: "text-group-grey!",
  mockup: "text-group-teal!",
  mockups: "text-group-teal!",
  workers: "text-group-purple!",
  subagents: "text-group-purple!",
};

/** A pinned tab's picture in its colour; a file's is its type's glyph. */
export function tabIcon(kind: string, label: string): ReactNode {
  const known = (kind in TAB_KINDS ? kind : "new") as TabKind;
  const Icon = TAB_KINDS[known].icon;
  return known === "file" ? <FileIcon name={label} className={TAB_INKS.file} /> : <Icon className={TAB_INKS[known]} />;
}
