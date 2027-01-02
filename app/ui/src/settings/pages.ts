import type { ComponentType } from "react";

import { CONFIGURATION_WORDS } from "../../../shared/settings";
import { type SettingsRowCopy, searchPages } from "../../../shared/settings-search";
import { PROVIDERS_ROWS, ProvidersPage } from "../accounts/providers";
import { PluginFilled } from "../icons/pins";
import { Archive, Bell, Branch, Globe, type IconProps, Key, KeyboardShortcut, RobotHead, SettingsCog, Shuffle, Storage } from "../icons";
import { SettingsSlider } from "../icons/sidebar";
import { BROWSER_ROWS, BrowserPage } from "./browser";
import { BROWSER_IMPORT_ROWS } from "./browser-import";
import { ARCHIVED_ROWS, ArchivedPage } from "./archived";
import { ConfigurationPage } from "./configuration";
import { GENERAL_ROWS, GeneralPage } from "./general";
import { GIT_ROWS, GitPage } from "./git";
import { NOTIFICATIONS_ROWS, NotificationsPage } from "./notifications";
import { PLUGINS_ROWS } from "../../../shared/plugins";
import { PluginsSettings } from "./plugins-page";
import { ROUTING_ROWS, RoutingSettings } from "./routing";
import { SHORTCUTS_ROWS, ShortcutsPage } from "./shortcuts";
import { STORAGE_ROWS, StoragePage } from "./storage";
import { VAULT_ROWS, VaultPage } from "./vault";

/**
 * The pages of Settings [D2004, D2022], in the order the nav lists them. A page's rows
 * (label and line) are what Settings search finds; each page exports the words it draws, so the two never drift.
 */

/** A group of the nav; "top" is untitled at the top, followed by named sections. */
type SettingsGroup = "top" | "Agents" | "Browser" | "Data";

export type SettingsPageId =
  | "general"
  | "notifications"
  | "connections"
  | "shortcuts"
  | "providers"
  | "routing"
  | "configuration"
  | "git"
  | "plugins"
  | "computerUse"
  | "simulators"
  | "browser"
  | "vault"
  | "storage"
  | "archived";

type SettingsPageEntry = {
  id: SettingsPageId;
  label: string;
  /** Names it went by, which search still finds it under. */
  formerly?: readonly string[];
  icon: ComponentType<IconProps>;
  /** Background colour token for the sidebar's macOS-style icon badge. */
  tone: string;
  group: SettingsGroup;
  /** `detail` is what follows the page in its `route` (an agent under Providers). */
  component: ComponentType<{ route: string; detail?: string }>;
  rows: readonly SettingsRowCopy[];
};

export const SETTINGS_GROUPS: readonly SettingsGroup[] = ["top", "Agents", "Browser", "Data"];

export const SETTINGS_PAGES: readonly SettingsPageEntry[] = [
  { id: "general", label: "General", formerly: ["Permissions"], icon: SettingsCog, tone: "bg-group-grey", group: "top", component: GeneralPage, rows: Object.values(GENERAL_ROWS) },
  { id: "notifications", label: "Notifications", formerly: ["Alerts", "Sound"], icon: Bell, tone: "bg-group-red", group: "top", component: NotificationsPage, rows: Object.values(NOTIFICATIONS_ROWS) },
  { id: "shortcuts", label: "Keyboard shortcuts", icon: KeyboardShortcut, tone: "bg-group-indigo", group: "top", component: ShortcutsPage, rows: SHORTCUTS_ROWS },
  { id: "providers", label: "Providers", formerly: ["Accounts", "Switching", "Models"], icon: RobotHead, tone: "bg-group-purple", group: "Agents", component: ProvidersPage, rows: Object.values(PROVIDERS_ROWS) },
  { id: "routing", label: "Routing", formerly: ["Who does what"], icon: Shuffle, tone: "bg-group-teal", group: "Agents", component: RoutingSettings, rows: Object.values(ROUTING_ROWS) },
  { id: "configuration", label: "Behavior", formerly: ["Configuration", "Rules", "Hooks", "Memory"], icon: SettingsSlider, tone: "bg-group-green", group: "Agents", component: ConfigurationPage, rows: Object.values(CONFIGURATION_WORDS) },
  { id: "git", label: "Git", formerly: ["Commits", "Pull requests", "Branches"], icon: Branch, tone: "bg-group-pink", group: "Agents", component: GitPage, rows: Object.values(GIT_ROWS) },
  { id: "plugins", label: "Plugins", formerly: ["Extensions"], icon: PluginFilled, tone: "bg-group-purple", group: "Agents", component: PluginsSettings, rows: Object.values(PLUGINS_ROWS) },
  // Importing, a dialog over the page, reads other browsers' profiles, each system's own way (crates/browser-data).
  { id: "browser", label: "Browser", formerly: ["Import Browser Data"], icon: Globe, tone: "bg-group-blue", group: "Browser", component: BrowserPage, rows: [...Object.values(BROWSER_ROWS), ...Object.values(BROWSER_IMPORT_ROWS)] },
  // Logins and secrets agents fill by reference, never seeing them (crates/cli/src/browser/vault).
  { id: "vault", label: "Brigadier Vault", formerly: ["Passwords", "Credentials", "Apple Passwords", "Autofill"], icon: Key, tone: "bg-group-grey", group: "Browser", component: VaultPage, rows: Object.values(VAULT_ROWS).filter((row) => row !== VAULT_ROWS.autoLock || window.brigadier?.platform === "darwin") },
  { id: "storage", label: "Storage", icon: Storage, tone: "bg-group-brown", group: "Data", component: StoragePage, rows: Object.values(STORAGE_ROWS) },
  { id: "archived", label: "Archived", icon: Archive, tone: "bg-group-grey", group: "Data", component: ArchivedPage, rows: Object.values(ARCHIVED_ROWS) },
];

/** The page a route names (`providers/<agent>` is Providers; legacy `permissions` is General, `browserImport` Browser). */
export function settingsPage(route: string): SettingsPageEntry {
  const raw = route.split("/")[0];
  const id = raw === "permissions" ? "general" : raw === "browserImport" ? "browser" : raw;
  return SETTINGS_PAGES.find((page) => page.id === id) ?? SETTINGS_PAGES[0]!;
}

export type SettingsSearchResult = { page: SettingsPageEntry; row: SettingsRowCopy | null };

export const searchSettings = (query: string): SettingsSearchResult[] => searchPages(SETTINGS_PAGES, query);
