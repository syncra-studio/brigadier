import { run } from "../onboarding/api";
import { ago } from "../panel/words";
import { closeSettings } from "../settings/shell";
import { openTab } from "../shell/tab-store";
import { allProfiles, type BrowserProfile, createProfile, deleteProfile, loadProfiles, nextHue, switchProfile } from "./profiles";

/*
 * Browser Data Import (Settings › Browser & Onboarding): cookies, site storage,
 * browsing history, bookmarks and saved passwords (decrypted directly into Brigadier's Keychain
 * store in Rust so secrets never enter the renderer).
 */

export type ImportState = "ready" | "running" | "needsFullDiskAccess" | "needsKeychainAccess" | "noKeychainKey" | "unavailable";
export type ImportFailure = "running" | "needsFullDiskAccess" | "needsKeychainAccess" | "noKeychainKey" | "gone" | "readFailed" | "cancelled";
export type ImportProgress =
  | { type: "reading"; profileName?: string; index?: number; count?: number }
  | { type: "cookies"; done: number; total: number; profileName?: string; index?: number; count?: number }
  | { type: "extras"; profileName?: string; index?: number; count?: number };

export type ImportedRecord = { atMs: number; profiles: string[] };

export type ListedSourceProfile = {
  id: string;
  name: string;
  cookies: number | null;
  isDefault: boolean;
  lastUsedMs?: number | null;
  hasCookies?: boolean;
  hasHistory?: boolean;
  hasBookmarks?: boolean;
  hasPasswords?: boolean;
};

export type ListedSource = {
  key: string;
  name: string;
  family: "chromium" | "safari" | "firefox";
  appPath: string;
  isDefault?: boolean;
  lastUsedMs?: number | null;
  supportsZip?: boolean;
  keychainService?: string | null;
  state: ImportState;
  profiles: ListedSourceProfile[];
  emptyProfiles: string[];
  signIns: boolean;
  record: ImportedRecord | null;
  imports: Partial<Record<string, { into: string; atMs: number }>>;
  firstImport: boolean;
};

type ImportOptions = {
  includeHistory?: boolean;
  includeBookmarks?: boolean;
  includePasswords?: boolean;
  signal?: AbortSignal;
};

const imports = (args: string[]) => run(["browser", "-", "imports", ...args]);
const shell = (op: string, args: Record<string, unknown> = {}) => window.brigadierShell.browserImport(op, args);

export const appIcon = (path: string): Promise<string | null> => shell("icon", { path }) as Promise<string | null>;
export const iconOf = (source: ListedSource): Promise<string | null> => appIcon(source.appPath);

type ListedSources = { sources: ListedSource[]; atMs: number };
let listed: ListedSources | null = null;

export async function importSources(): Promise<ListedSource[]> {
  const { sources } = (await imports(["sources"])) as { sources: ListedSource[] };
  listed = { sources, atMs: Date.now() };
  return sources;
}

export const lastImportSources = (): ListedSources | null => listed;

export function importOrigins(): Promise<Partial<Record<string, string>>> {
  return imports(["origins"]).then((reply) => reply.origins as Record<string, string>, () => ({}));
}

export type ImportedOutcome =
  | {
      type: "done";
      record: ImportedRecord;
      siteStorage?: "copied" | "nextStart" | null;
      cookieCount?: number;
      skippedBound?: number;
      /** Cookies the browser has that couldn't be decrypted; `walled`: macOS gave no access to their key. */
      unreadableCookies?: number;
      walled?: boolean;
      historyCount?: number;
      bookmarksCount?: number;
      passwordsCount?: number;
    }
  | { type: "failed"; reason: ImportFailure; message: string };

export type ImportChoice = { id: string; name: string; into: string };

export type ProfileImportResult = {
  choice: ImportChoice;
  profile: BrowserProfile;
  replaced: boolean;
  outcome: ImportedOutcome;
};

function importedName(browser: string, name: string, taken: readonly string[]): string {
  const has = (candidate: string) => taken.some((each) => each.toLowerCase() === candidate.toLowerCase());
  const base = !/^(default|default-release|person \d+)$/i.test(name) && !has(name) ? name : `${browser}: ${name}`;
  if (!has(base)) return base;
  for (let n = 2; n < 100; n += 1) {
    const candidate = `${base} ${n}`;
    if (!has(candidate)) return candidate;
  }
  return `${base} ${Date.now()}`;
}

const COOKIES_AT_ONCE = 50;

/**
 * Imports one profile's sign-ins, history, bookmarks and saved passwords.
 * Supports cancellation via `options.signal`.
 */
export async function importProfile(
  source: Pick<ListedSource, "key" | "name">,
  choice: ImportChoice,
  onProgress: (progress: ImportProgress) => void,
  options: ImportOptions = {},
  meta?: { index: number; count: number },
): Promise<ProfileImportResult> {
  const replaced = choice.into !== "new";
  await loadProfiles();
  const profiles = allProfiles();
  const existing = profiles.find((profile) => profile.id === choice.into);
  const cancelled = (): ProfileImportResult => ({
    choice,
    profile: existing ?? { id: "", name: choice.name, hue: nextHue(profiles) },
    replaced,
    outcome: { type: "failed", reason: "cancelled", message: "Import cancelled." },
  });
  if (options.signal?.aborted) return cancelled();

  onProgress({ type: "reading", profileName: choice.name, ...meta });
  const read = (await imports(["read", source.key, choice.id])) as
    | { type: "ready"; cookies: unknown[]; skippedBound?: number; unreadableCookies?: number; walled?: boolean; record: ImportedRecord }
    | Extract<ImportedOutcome, { type: "failed" }>;
  if (options.signal?.aborted) return cancelled();
  if (read.type === "failed") {
    const profile = existing ?? { id: "", name: choice.name, hue: nextHue(profiles) };
    return { choice, profile, replaced, outcome: read };
  }

  const name = importedName(source.name, choice.name, profiles.map((profile) => profile.name));
  const createdNew = !existing;
  const target = existing?.id ?? (await createProfile(name, nextHue(profiles)));
  try {
    const opened = (await shell("opened", { profile: target })) === true;
    const placeFlags = [
      ...(opened ? ["--open"] : []),
      ...(options.includeHistory === false ? ["--no-history"] : []),
      ...(options.includeBookmarks === false ? ["--no-bookmarks"] : []),
      ...(options.includePasswords === false ? ["--no-passwords"] : []),
    ];

    onProgress({ type: "extras", profileName: choice.name, ...meta });
    const placed = (await run([
      "browser",
      "-",
      "imports",
      "place",
      source.key,
      choice.id,
      JSON.stringify(read.record),
      ...placeFlags,
      "--profile",
      target,
    ])) as Extract<ImportedOutcome, { type: "done" }>;
    if (options.signal?.aborted) {
      if (createdNew) void deleteProfile(target).catch(() => {});
      return cancelled();
    }

    if (replaced) await shell("clear", { profile: target, storageCopied: placed.siteStorage === "copied" });
    const total = read.cookies.length;
    let setTotal = 0;
    onProgress({ type: "cookies", done: 0, total, profileName: choice.name, ...meta });
    for (let at = 0; at < total; at += COOKIES_AT_ONCE) {
      if (options.signal?.aborted) return cancelled();
      const batch = read.cookies.slice(at, at + COOKIES_AT_ONCE);
      const reply = (await shell("cookies", { profile: target, cookies: batch })) as { set?: number } | undefined;
      setTotal += typeof reply?.set === "number" ? reply.set : batch.length;
      onProgress({ type: "cookies", done: Math.min(at + COOKIES_AT_ONCE, total), total, profileName: choice.name, ...meta });
    }
    await shell("settled", { profile: target, replaced });
    const profile = allProfiles().find((each) => each.id === target) ?? { id: target, name, hue: nextHue(profiles) };
    return { choice, profile, replaced, outcome: { ...placed, cookieCount: setTotal, skippedBound: read.skippedBound ?? 0, unreadableCookies: read.unreadableCookies, walled: read.walled } };
  } catch (error) {
    if (createdNew) void deleteProfile(target).catch(() => {});
    throw error;
  }
}

/** Opens a native file picker for a Safari `Export Browsing Data to File…` ZIP archive. */
export const pickSafariZip = (): Promise<string | null> => shell("pickZip") as Promise<string | null>;

/** Imports history, bookmarks and saved passwords from a Safari export ZIP without Full Disk Access. */
export async function importSafariZip(
  zipPath: string,
  options: { includeHistory?: boolean; includeBookmarks?: boolean; includePasswords?: boolean; existingProfileId?: string } = {},
): Promise<ProfileImportResult> {
  await loadProfiles();
  const profiles = allProfiles();
  const existing =
    (options.existingProfileId ? profiles.find((p) => p.id === options.existingProfileId) : undefined) ??
    profiles.find((p) => p.name === "Safari" || p.name === "Safari Export");
  const createdNew = !existing;
  const target = existing?.id ?? (await createProfile(importedName("Safari", "Safari", profiles.map((p) => p.name)), nextHue(profiles)));
  try {
    const reply = (await run([
      "browser",
      "-",
      "imports",
      "safari-zip",
      zipPath,
      ...(options.includeHistory === false ? ["--no-history"] : []),
      ...(options.includeBookmarks === false ? ["--no-bookmarks"] : []),
      ...(options.includePasswords === false ? ["--no-passwords"] : []),
      "--profile",
      target,
    ])) as Extract<ImportedOutcome, { type: "done" }>;
    const profile = allProfiles().find((each) => each.id === target) ?? { id: target, name: "Safari", hue: nextHue(profiles) };
    return {
      choice: { id: "safari/zip", name: "Safari Export", into: existing ? existing.id : "new" },
      profile,
      replaced: Boolean(existing),
      outcome: reply,
    };
  } catch (error) {
    if (createdNew) void deleteProfile(target).catch(() => {});
    throw error;
  }
}

export const restartApp = (): void => void shell("restart");

export const latestSession = (rows: readonly { id: string; updated: number; archived?: number | null }[] | undefined): string | null =>
  (rows ?? []).filter((row) => !row.archived).toSorted((a, b) => b.updated - a.updated)[0]?.id ?? null;

export function openProfile(session: string, profile: string): void {
  closeSettings();
  openTab(session, "new");
  void switchProfile(session, profile);
  window.location.hash = `#thread/${encodeURIComponent(session)}`;
}

export const openFullDiskAccess = (): void => void shell("access");

const number = new Intl.NumberFormat();
export const counted = (n: number, one: string, many: string): string => `${number.format(n)} ${n === 1 ? one : many}`;

export type RowTone = "ready" | "attention" | "idle";
type RowAction = "import" | "recheck" | "grant" | "none";
type RowView = { status: string; tone: RowTone; details: string[]; action: RowAction; label: string | null };

function totalCookies(source: ListedSource): number | null {
  let total = 0;
  for (const profile of source.profiles) {
    if (profile.cookies === null) return null;
    total += profile.cookies;
  }
  return total;
}

export function rowView(source: ListedSource): RowView {
  switch (source.state) {
    case "running":
      return { status: `Running · quit ${source.name} to import`, tone: "attention", details: [], action: "recheck", label: "Recheck" };
    case "needsFullDiskAccess":
      if (source.supportsZip) {
        return { status: "Ready via Safari's export file", tone: "ready", details: [], action: "import", label: "Import…" };
      }
      return { status: "Needs Full Disk Access", tone: "attention", details: [], action: "grant", label: "Grant access…" };
    case "noKeychainKey":
      return { status: "No encryption key in Keychain", tone: "idle", details: [], action: "recheck", label: "Recheck" };
    case "unavailable":
      return { status: "Unavailable", tone: "idle", details: [], action: "none", label: null };
    case "needsKeychainAccess":
      return { status: "Needs Keychain access", tone: "attention", details: [], action: "import", label: "Import…" };
    case "ready":
      break;
  }
  const profiles = source.profiles.length;
  const total = totalCookies(source);
  const profileCount = counted(profiles, "profile", "profiles");
  if (profiles === 0 && !source.supportsZip) return { status: "Nothing to bring", tone: "idle", details: [], action: "none", label: "Import…" };
  const details = source.record
    ? [`${source.record.profiles.join(", ")} imported`]
    : [profileCount, ...(total !== null && total > 0 ? [counted(total, "cookie", "cookies")] : [])];
  return { status: "Ready", tone: "ready", details, action: "import", label: "Import…" };
}

export const importedBadge = (record: ImportedRecord, nowMs: number): string => `Imported ${ago(record.atMs, nowMs)}`;

export const opensDialog = (reason: ImportFailure): boolean =>
  reason === "running" || reason === "needsFullDiskAccess" || reason === "needsKeychainAccess" || reason === "noKeychainKey";

export const retryable = (reason: ImportFailure): boolean => reason !== "gone" && reason !== "cancelled";

export function reasonText(reason: ImportFailure, name: string): string {
  switch (reason) {
    case "running":
      return `Quit ${name} first, so its data can be read.`;
    case "needsFullDiskAccess":
      return `macOS keeps ${name}'s data from other apps. Give Brigadier Full Disk Access in System Settings › Privacy & Security.`;
    case "needsKeychainAccess":
      return `Brigadier needs Keychain access to read ${name}'s encryption key. Choose Allow when macOS asks, then try again.`;
    case "noKeychainKey":
      return `No matching encryption key was found in your Keychain. Open ${name} and sign in to a site, then try again.`;
    case "cancelled":
      return "The import was cancelled.";
    case "gone":
      return "That browser or profile is no longer here.";
    case "readFailed":
      return `${name}'s data couldn't be read.`;
  }
}

export function progressText(progress: ImportProgress | null): string {
  const prefix =
    progress?.profileName && progress.count && progress.count > 1
      ? `${progress.profileName} (${(progress.index ?? 0) + 1} of ${progress.count}) · `
      : progress?.profileName
        ? `${progress.profileName} · `
        : "";
  if (!progress || progress.type === "reading") return `${prefix}Reading and decrypting browser data…`;
  if (progress.type === "extras") return `${prefix}Importing passwords, history and bookmarks…`;
  return `${prefix}Adding cookies… ${number.format(progress.done)} of ${number.format(progress.total)}`;
}
