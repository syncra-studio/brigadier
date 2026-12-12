import type { ComponentType } from "react";

import { PROVIDERS_ROWS, ProvidersPage } from "../accounts/providers";
import { Archive, BarChart, Bell, Branch, Globe, type IconProps, Key, KeyboardShortcut, Plugin, RobotHead, SettingsCog, ShieldTerminal, Shuffle, Storage } from "../icons";
import { BROWSER_ROWS, BrowserPage } from "./browser";
import { BROWSER_IMPORT_ROWS } from "./browser-import";
import { ARCHIVED_ROWS, ArchivedPage } from "./archived";
import { computerUseRows } from "./computer-use";
import { CONFIGURATION_ROWS, ConfigurationPage } from "./configuration";
import { CONNECTIONS_ROWS } from "./connections";
import { GENERAL_ROWS, GeneralPage } from "./general";
import { GIT_ROWS, GitPage } from "./git";
import { NOTIFICATIONS_ROWS, NotificationsPage } from "./notifications";
import { PLUGINS_ROWS, PluginsSettings } from "./plugins";
import { ROUTING_ROWS, RoutingSettings } from "./routing";
import { SHORTCUTS_ROWS, ShortcutsPage } from "./shortcuts";
import { SIMULATOR_WORDS } from "../../../shared/device";
import { STORAGE_ROWS, StoragePage } from "./storage";
import { USAGE_ROWS, UsagePage } from "./usage";
import { VAULT_ROWS, VaultPage } from "./vault";

/**
 * The pages of Settings [D2004, D2022], in the order the nav lists them. A page's rows
 * (label and line) are what Settings search finds; each page exports the words it draws, so the two never drift.
 */

/** A row search finds; `section` is the part of the page it sits in, `detail` opens a sub-page directly. */
export type SettingsRowCopy = { readonly label: string; readonly description?: string; readonly section?: string; /** Its old names, still found by search. */ readonly formerly?: readonly string[]; readonly detail?: string };

/** A group of the nav; "top" is untitled at the top, followed by named sections. */
type SettingsGroup = "top" | "Agents" | "Browser" | "Data";

export type SettingsPageId =
  | "general"
  | "notifications"
  | "connections"
  | "shortcuts"
  | "providers"
  | "usage"
  | "plugins"
  | "routing"
  | "configuration"
  | "git"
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
  /** `detail` is what follows the page in its route (an agent under Providers, or a capability under Extensions). */
  component: ComponentType<{ detail?: string }>;
  rows: readonly SettingsRowCopy[];
};

export const SETTINGS_GROUPS: readonly SettingsGroup[] = ["top", "Agents", "Browser", "Data"];

export const SETTINGS_PAGES: readonly SettingsPageEntry[] = [
  { id: "general", label: "General", icon: SettingsCog, tone: "bg-group-grey", group: "top", component: GeneralPage, rows: Object.values(GENERAL_ROWS) },
  { id: "notifications", label: "Notifications", formerly: ["Alerts", "Sound"], icon: Bell, tone: "bg-group-red", group: "top", component: NotificationsPage, rows: Object.values(NOTIFICATIONS_ROWS) },
  { id: "shortcuts", label: "Keyboard shortcuts", icon: KeyboardShortcut, tone: "bg-group-indigo", group: "top", component: ShortcutsPage, rows: SHORTCUTS_ROWS },
  { id: "providers", label: "Providers", formerly: ["Accounts", "Switching", "Models"], icon: RobotHead, tone: "bg-group-purple", group: "Agents", component: ProvidersPage, rows: Object.values(PROVIDERS_ROWS) },
  { id: "usage", label: "Usage", formerly: ["Limits", "Quota"], icon: BarChart, tone: "bg-group-cyan", group: "Agents", component: UsagePage, rows: Object.values(USAGE_ROWS) },
  // The one list of integrations (Voice, Computer Use, Simulators, Phone Connections, external), skills and MCP servers [D62, D138].
  {
    id: "plugins",
    label: "Extensions",
    formerly: ["Capabilities", "Plugins", "Voice", "Integrations", "Computer Use", "Simulators", "Connections", "Phone", "Devices"],
    icon: Plugin,
    tone: "bg-group-orange",
    group: "Agents",
    component: PluginsSettings,
    rows: [
      ...Object.values(PLUGINS_ROWS),
      { label: "Voice", description: "Dictate prompts with on-device speech recognition.", section: "Extensions", detail: "mod:voice" },
      ...(window.brigadier?.platform === "darwin" || window.brigadier?.platform === "win32"
        ? Object.values(computerUseRows).map((row) => ({ ...row, section: "Computer Use", detail: "mod:computer-use" }))
        : []),
      ...[SIMULATOR_WORDS.helper, SIMULATOR_WORDS.xcode, SIMULATOR_WORDS.runtime, SIMULATOR_WORDS.androidSdk, SIMULATOR_WORDS.buildTools].map((label) => ({
        label,
        section: "Simulators",
        detail: "mod:simulators",
      })),
      ...Object.values(CONNECTIONS_ROWS).map((row) => ({ ...row, section: "Phone Connections", detail: "mod:connections" })),
    ],
  },
  { id: "routing", label: "Routing", formerly: ["Who does what"], icon: Shuffle, tone: "bg-group-teal", group: "Agents", component: RoutingSettings, rows: Object.values(ROUTING_ROWS) },
  { id: "configuration", label: "Permissions", formerly: ["Configuration", "Rules", "Hooks", "Memory"], icon: ShieldTerminal, tone: "bg-group-green", group: "Agents", component: ConfigurationPage, rows: Object.values(CONFIGURATION_ROWS) },
  { id: "git", label: "Git", formerly: ["Commits", "Pull requests", "Branches"], icon: Branch, tone: "bg-group-pink", group: "Agents", component: GitPage, rows: Object.values(GIT_ROWS) },
  // Importing, a dialog over the page, reads other browsers' profiles, each system's own way (crates/browser-data).
  { id: "browser", label: "Browser", formerly: ["Import Browser Data"], icon: Globe, tone: "bg-group-blue", group: "Browser", component: BrowserPage, rows: [...Object.values(BROWSER_ROWS), ...Object.values(BROWSER_IMPORT_ROWS)] },
  // Logins and secrets agents fill by reference, never seeing them (crates/cli/src/browser/vault).
  { id: "vault", label: "Brigadier Vault", formerly: ["Passwords", "Credentials", "Apple Passwords", "Autofill"], icon: Key, tone: "bg-group-grey", group: "Browser", component: VaultPage, rows: Object.values(VAULT_ROWS) },
  { id: "storage", label: "Storage", icon: Storage, tone: "bg-group-brown", group: "Data", component: StoragePage, rows: Object.values(STORAGE_ROWS) },
  { id: "archived", label: "Archived", icon: Archive, tone: "bg-group-grey", group: "Data", component: ArchivedPage, rows: Object.values(ARCHIVED_ROWS) },
];

/** The page a route names (`providers/<agent>` is Providers; legacy `computerUse` and `simulators` live under Extensions, `browserImport` under Browser). */
export function settingsPage(route: string): SettingsPageEntry {
  const raw = route.split("/")[0];
  const id =
    raw === "capabilities" || raw === "computerUse" || raw === "simulators" || raw === "connections"
      ? "plugins"
      : raw === "permissions"
        ? "configuration"
        : raw === "browserImport"
          ? "browser"
          : raw;
  return SETTINGS_PAGES.find((page) => page.id === id) ?? SETTINGS_PAGES[0]!;
}

export type SettingsSearchResult = { page: SettingsPageEntry; row: SettingsRowCopy | null };

/** Pages, then rows, whose words hold every word of the query. */
export function searchSettings(query: string): SettingsSearchResult[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const matches = (text: string) => words.every((word) => text.toLowerCase().includes(word));
  return [
    ...SETTINGS_PAGES.filter((page) => matches([page.label, ...(page.formerly ?? [])].join(" "))).map((page) => ({ page, row: null })),
    ...SETTINGS_PAGES.flatMap((page) => page.rows.filter((row) => matches(`${row.label} ${row.description ?? ""} ${row.section ?? ""} ${row.formerly?.join(" ") ?? ""}`)).map((row) => ({ page, row }))),
  ];
}
