// A setup or suggestion card's icon, by its feature's id in Rust's catalog; both apps use it.
import type { ComponentType } from "react";
import { Branch, Folder, type IconProps, Mcp } from ".";
import { Mic } from "./browser";
import { Moon, Sun } from "./composer";
import { Bell, Cursor, Eye, Phone, Plug, Plugin } from "./settings";
import { Download, Pin, SidebarClock } from "./sidebar";
import { Grid, StickyNote } from "./tab";
import { Globe, Sparkle } from "./thread";

const ICONS: Record<string, ComponentType<IconProps>> = {
  computer: Cursor,
  sim: Phone,
  phone: Phone,
  browser: Globe,
  "browser-import": Download,
  peek: Eye,
  github: Branch,
  gitlab: Branch,
  bitbucket: Branch,
  mcp: Mcp,
  extension: Plugin,
  connectors: Plug,
  awake: Sun,
  overnight: Moon,
  schedule: SidebarClock,
  dictation: Mic,
  mockups: Grid,
  notifications: Bell,
  pin: Pin,
  folder: Folder,
  note: StickyNote,
};
/** A feature it doesn't know yet gets the sparkle. */
export const offerIcon = (feature: string): ComponentType<IconProps> => ICONS[feature] ?? Sparkle;
