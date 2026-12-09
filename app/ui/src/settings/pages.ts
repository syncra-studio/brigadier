import type { ComponentType } from "react";

import { PROVIDERS_ROWS, ProvidersPage } from "../accounts/providers";
import { Archive, Cursor, Download, Globe, type IconProps, Key, KeyboardShortcut, Phone, Plug, Plugin, RobotHead, SettingsCog, SettingsSlider, Shuffle, Storage } from "../icons";
import { BROWSER_ROWS, BrowserPage } from "./browser";
import { BROWSER_IMPORT_ROWS, BrowserImportPage } from "./browser-import";
import { ARCHIVED_ROWS, ArchivedPage } from "./archived";
import { computerUseRows, ComputerUsePage } from "./computer-use";
import { CONFIGURATION_ROWS, ConfigurationPage } from "./configuration";
import { CONNECTIONS_ROWS, ConnectionsPage } from "./connections";
import { GENERAL_ROWS, GeneralPage } from "./general";
import { PLUGINS_ROWS, PluginsSettings } from "./plugins";
import { ROUTING_ROWS, RoutingSettings } from "./routing";
import { SHORTCUTS_ROWS, ShortcutsPage } from "./shortcuts";
import { SimulatorsPage } from "./simulators";
import { SIMULATOR_WORDS } from "../../../shared/device";
import { STORAGE_ROWS, StoragePage } from "./storage";
import { VAULT_ROWS, VaultPage } from "./vault";

/**
 * The pages of Settings, the old app's cut down [D2004, D2022], in the order the nav lists them. A page's rows
 * (label and line) are what Settings search finds; each page exports the words it draws, so the two never drift.
 */

/** A row search finds; `section` is the part of the page it sits in. */
export type SettingsRowCopy = { readonly label: string; readonly description?: string; readonly section?: string; /** Its old names, still found by search. */ readonly formerly?: readonly string[] };

/** A group of the nav; "end" is the last, untitled. */
type SettingsGroup = "Personal" | "Agents" | "Browser" | "end";

export type SettingsPageId = "general" | "configuration" | "shortcuts" | "providers" | "plugins" | "routing" | "computerUse" | "simulators" | "connections" | "browser" | "browserImport" | "vault" | "storage" | "archived";

type SettingsPageEntry = {
  id: SettingsPageId;
  label: string;
  /** Names it went by, which search still finds it under. */
  formerly?: readonly string[];
  icon: ComponentType<IconProps>;
  group: SettingsGroup;
  /** `detail` is what follows the page in its route (an agent, under Providers). */
  component: ComponentType<{ detail?: string }>;
  rows: readonly SettingsRowCopy[];
};

export const SETTINGS_GROUPS: readonly SettingsGroup[] = ["Personal", "Agents", "Browser", "end"];

export const SETTINGS_PAGES: readonly SettingsPageEntry[] = [
  { id: "general", label: "General", icon: SettingsCog, group: "Personal", component: GeneralPage, rows: Object.values(GENERAL_ROWS) },
  // Phones controlling this Mac.
  { id: "connections", label: "Connections", icon: Plug, group: "Personal", component: ConnectionsPage, rows: Object.values(CONNECTIONS_ROWS) },
  { id: "configuration", label: "Configuration", formerly: ["Git"], icon: SettingsSlider, group: "Personal", component: ConfigurationPage, rows: Object.values(CONFIGURATION_ROWS) },
  { id: "shortcuts", label: "Keyboard shortcuts", icon: KeyboardShortcut, group: "Personal", component: ShortcutsPage, rows: SHORTCUTS_ROWS },
  { id: "routing", label: "Routing", formerly: ["Who does what"], icon: Shuffle, group: "Agents", component: RoutingSettings, rows: Object.values(ROUTING_ROWS) },
  { id: "providers", label: "Providers", formerly: ["Accounts", "Usage", "Switching"], icon: RobotHead, group: "Agents", component: ProvidersPage, rows: Object.values(PROVIDERS_ROWS) },
  // The one list of servers and skills every agent loads [D62, D138].
  { id: "plugins", label: "Plugins", icon: Plugin, group: "Agents", component: PluginsSettings, rows: Object.values(PLUGINS_ROWS) },
  // The helper drives macOS apps through Accessibility and Windows apps through UI Automation.
  ...(window.brigadier?.platform === "darwin" || window.brigadier?.platform === "win32"
    ? [{ id: "computerUse", label: "Computer Use", icon: Cursor, group: "Agents", component: ComputerUsePage, rows: Object.values(computerUseRows) } as const]
    : []),
  // iOS Simulators and Android emulators for agents, and their installs.
  { id: "simulators", label: SIMULATOR_WORDS.title, icon: Phone, group: "Agents", component: SimulatorsPage, rows: [SIMULATOR_WORDS.helper, SIMULATOR_WORDS.xcode, SIMULATOR_WORDS.runtime, SIMULATOR_WORDS.androidSdk, SIMULATOR_WORDS.buildTools].map((label) => ({ label })) },
  { id: "browser", label: "Browser", icon: Globe, group: "Browser", component: BrowserPage, rows: Object.values(BROWSER_ROWS) },
  // Importing reads other browsers' profiles, each system's own way (crates/browser-data).
  { id: "browserImport", label: "Import Browser Data", icon: Download, group: "Browser", component: BrowserImportPage, rows: Object.values(BROWSER_IMPORT_ROWS) },
  // Logins and secrets agents fill by reference, never seeing them (crates/cli/src/browser/vault).
  { id: "vault", label: "Brigadier Vault", formerly: ["Passwords", "Credentials", "Apple Passwords"], icon: Key, group: "Browser", component: VaultPage, rows: Object.values(VAULT_ROWS) },
  { id: "storage", label: "Storage", icon: Storage, group: "end", component: StoragePage, rows: Object.values(STORAGE_ROWS) },
  { id: "archived", label: "Archived", icon: Archive, group: "end", component: ArchivedPage, rows: Object.values(ARCHIVED_ROWS) },
];

/** The page a route names (`providers/<agent>` is Providers). */
export function settingsPage(route: string): SettingsPageEntry {
  const id = route.split("/")[0];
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
