import type { ComponentType, ReactNode } from "react";

import type { AppPagePinId } from "../../../shared/pins";
import { NavBadge } from "../components/nav";
import { FileIcon } from "../icons/file-types";
import { BarChart, Clock, type IconProps, Plugin, PullRequestOpen } from "../icons";
import { BarChartFilled, ClockFilled, GlobeFilled, PluginFilled, PullRequestFilled, StickyNoteFilled } from "../icons/pins";
import { StickyNote } from "../icons/tab";
import { type TabKind, TAB_KINDS } from "../shell/tab-store";

// How each kind of pin looks: its picture, and its colour as a theme group's over the tile's plain fill.

export function pageIcon(page: AppPagePinId): ReactNode {
  if (page === "pulls") return <PullRequestOpen />;
  if (page === "notes") return <StickyNote />;
  if (page === "scheduled") return <Clock />;
  if (page === "extensions") return <Plugin />;
  return <BarChart />;
}

// A tile's colour (a theme group's, over its plain fill) and its filled white picture, 20 across.
export const PAGE_TILES: Record<AppPagePinId, { icon: ComponentType<IconProps>; tone: string }> = {
  pulls: { icon: PullRequestFilled, tone: "bg-group-green!" },
  notes: { icon: StickyNoteFilled, tone: "bg-group-yellow!" },
  scheduled: { icon: ClockFilled, tone: "bg-group-teal!" },
  extensions: { icon: PluginFilled, tone: "bg-group-purple!" },
  usage: { icon: BarChartFilled, tone: "bg-group-orange!" },
};

// A Settings page's tone made to win over the tile's own fill, each written out: Tailwind makes only the classes it sees.
export const SETTINGS_TONES: Record<string, string> = Object.fromEntries(
  ["bg-group-blue!", "bg-group-brown!", "bg-group-cyan!", "bg-group-green!", "bg-group-grey!", "bg-group-indigo!", "bg-group-orange!", "bg-group-pink!", "bg-group-purple!", "bg-group-red!", "bg-group-teal!"].map((each) => [each.slice(0, -1), each]),
);

/** An app page's chip: its tile's picture on its tile's colour, as ⌘K shows it. */
export const PageChip = ({ page }: { page: AppPagePinId }) => <NavBadge icon={PAGE_TILES[page].icon} tone={PAGE_TILES[page].tone} />;


// A tab kind's colour: Pull requests', Notes' and a bare web page's own where it is one of those, else the nearest
// Settings or project page's (a terminal is project Setup's orange, a review Git's pink, Agents Providers' purple).
const TAB_TONES: Record<TabKind, string> = {
  new: "bg-group-grey!",
  terminal: "bg-group-orange!",
  file: "bg-group-blue!",
  pr: "bg-group-green!",
  review: "bg-group-pink!",
  attachment: "bg-group-cyan!",
  background: "bg-group-brown!",
  note: "bg-group-yellow!",
  actions: "bg-group-red!",
  browser: "bg-group-grey!",
  mockup: "bg-group-teal!",
  mockups: "bg-group-teal!",
  workers: "bg-group-purple!",
  subagents: "bg-group-purple!",
};
const TAB_FILLED: Partial<Record<TabKind, ComponentType<IconProps>>> = { pr: PullRequestFilled, note: StickyNoteFilled, browser: GlobeFilled };

/** A pinned tab's picture and colour; a file's is its type's glyph, white. */
export function tabTile(kind: string, label: string): { icon: ReactNode; tone: string } {
  const known = (kind in TAB_KINDS ? kind : "new") as TabKind;
  const Icon = TAB_FILLED[known] ?? TAB_KINDS[known].icon;
  // Some pictures (a file's, the Agents glyph) bring their own colour: the tile's white wins.
  return { icon: known === "file" ? <FileIcon name={label} className="text-chat-title!" /> : <Icon aria-hidden className="text-chat-title!" />, tone: TAB_TONES[known] };
}
