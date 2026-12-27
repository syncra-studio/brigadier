import { ago } from "../../../shared/workers";
import { run, store } from "../onboarding/api";
import { closeSettings } from "../settings/shell";
import { openTab } from "../shell/tab-store";
import { allProfiles, type BrowserProfile, createProfile, deleteProfile, loadProfiles, nextHue, switchProfile } from "./profiles";
import { searchEnginesImported } from "./search-engines";
import { sitePermissionsImported } from "./site-permissions";

/*
 * Browser Data Import (Settings › Browser & Onboarding): cookies, site storage,
 * browsing history, bookmarks and saved passwords (decrypted directly into Brigadier's Keychain
 * store in Rust so secrets never enter the renderer).
 */

export type ImportState = "ready" | "running" | "needsFullDiskAccess" | "needsKeychainAccess" | "noKeychainKey" | "unavailable";
export type ImportFailure = "running" | "needsFullDiskAccess" | "needsKeychainAccess" | "noKeychainKey" | "gone" | "readFailed" | "cancelled";
export type ImportKind = "cookies" | "siteData" | "history" | "bookmarks" | "tabs" | "permissions" | "searchEngines" | "passwords" | "addresses" | "cards";
/** What one kind of data came to: found = added + already + every `left`. A kind the user left out isn't listed. */
export type ImportedKind = {
  kind: ImportKind;
  found: number;
  added: number;
  already: number;
  left: { why: string; count: number }[];
  /** Why the whole kind failed; null when it didn't. */
  error: string | null;
};
/** Sent as each kind starts; cookies count up. */
export type ImportProgress = { type: "reading" | ImportKind; done?: number; total?: number; profileName?: string; index?: number; count?: number };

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
  /** Has the file its addresses and payment cards are kept in. */
  hasWallet?: boolean;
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
  /** Running now, so its newest sign-ins may not be on disk yet: quitting it first brings them. Never blocks. */
  open?: boolean;
  profiles: ListedSourceProfile[];
  emptyProfiles: string[];
  signIns: boolean;
  record: ImportedRecord | null;
  imports: Partial<Record<string, { into: string; atMs: number }>>;
  firstImport: boolean;
};

type ImportOptions = {
  /** Sign-ins: cookies and site data. Without them a replaced profile keeps its own. */
  includeCookies?: boolean;
  includeHistory?: boolean;
  includeBookmarks?: boolean;
  includeTabs?: boolean;
  includePermissions?: boolean;
  includeSearchEngines?: boolean;
  includePasswords?: boolean;
  includeAddresses?: boolean;
  includeCards?: boolean;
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

/** Goes up with each import kept: `importOrigins` is read again. */
export const importsKept = store(0);
export function importOrigins(): Promise<Partial<Record<string, string[]>>> {
  return imports(["origins"]).then((reply) => reply.origins as Record<string, string[]>, () => ({}));
}

export type ImportedOutcome =
  | {
      type: "done";
      record: ImportedRecord;
      kinds: ImportedKind[];
      siteStorage?: "copied" | "nextStart" | null;
      cookieCount?: number;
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

type Left = ImportedKind["left"];
type Done = Extract<ImportedOutcome, { type: "done" }>;

const sum = (left: Left) => left.reduce((total, { count }) => total + count, 0);

function cameTo(kind: ImportKind, added: number, left: Left, error: string | null): ImportedKind {
  const merged = left.filter(({ why }, at) => left.findIndex((each) => each.why === why) === at).map(({ why }) => ({ why, count: sum(left.filter((each) => each.why === why)) }));
  return { kind, found: added + sum(merged), added, already: 0, left: merged, error };
}

/** Reasons a kind failed that the user can put right, as the failure whose step says how. */
const FAILURES: Partial<Record<string, ImportFailure>> = {
  needs_keychain_access: "needsKeychainAccess",
  no_keychain_key: "noKeychainKey",
  needs_full_disk_access: "needsFullDiskAccess",
  browser_running: "running",
};

/** What `kinds` came to as a whole: a failure once none of them brought a thing and each says why. */
function outcomeOf(kinds: ImportedKind[], browser: string, rest: Pick<Done, "record" | "siteStorage" | "walled">): ImportedOutcome {
  if (kinds.length > 0 && kinds.every((each) => each.error !== null && each.added + each.already === 0)) {
    const reason = kinds.map((each) => FAILURES[each.error ?? ""]).find((each) => each !== undefined) ?? "readFailed";
    return { type: "failed", reason, message: reasonText(reason, browser) };
  }
  const count = (kind: ImportKind) => kinds.find((each) => each.kind === kind)?.added;
  const cookiesLeft = (why: string) => sum(kinds.find((each) => each.kind === "cookies")?.left.filter((each) => each.why === why) ?? []);
  return {
    type: "done",
    kinds,
    ...rest,
    cookieCount: count("cookies"),
    unreadableCookies: cookiesLeft("unreadable"),
    historyCount: count("history"),
    bookmarksCount: count("bookmarks"),
    passwordsCount: count("passwords"),
  };
}

/** Keeps the record of an import that is over. What landed stays landed when it can't be kept. */
const finish = (key: string, id: string, record: ImportedRecord, target: string): Promise<ImportedRecord> =>
  imports(["finished", key, id, JSON.stringify(record), "--profile", target]).then(
    (reply) => {
      importsKept.set(importsKept.get() + 1);
      return reply.record as ImportedRecord;
    },
    (error: unknown) => {
      console.warn("Could not keep an import's record:", error);
      return { ...record, atMs: Date.now() };
    },
  );

/** Deletes the profile an import made for itself, which came to nothing. */
const deleteMade = (target: string) => deleteProfile(target).catch((error: unknown) => console.warn("Could not delete an import's profile:", error));

/** Sets `cookies` in the profile, a batch at a time; stops where `stopped`. */
async function setCookies(profile: string, cookies: unknown[], stopped: () => boolean, onDone: (done: number) => void): Promise<{ set: number; left: Left }> {
  let set = 0;
  const left: Left = [];
  for (let at = 0; at < cookies.length && !stopped(); at += COOKIES_AT_ONCE) {
    const batch = cookies.slice(at, at + COOKIES_AT_ONCE);
    try {
      const reply = (await shell("cookies", { profile, cookies: batch })) as { set: number; left: Left } | undefined;
      set += reply?.set ?? batch.length;
      left.push(...(reply?.left ?? []));
    } catch (error) {
      console.warn("Could not set imported cookies:", error);
      left.push({ why: "refused", count: batch.length });
    }
    onDone(Math.min(at + COOKIES_AT_ONCE, cookies.length));
  }
  return { set, left };
}

/**
 * Imports one profile's sign-ins, history, bookmarks and saved passwords, each on its own: one that fails says so and
 * the others go on. `options.signal` cancels it, and a profile made for it goes again. A replaced one can be left only
 * until its own sign-ins go: past that the import finishes, so it never ends up empty.
 */
export async function importProfile(
  source: Pick<ListedSource, "key" | "name">,
  choice: ImportChoice,
  onProgress: (progress: ImportProgress) => void,
  options: ImportOptions = {},
  meta?: { index: number; count: number },
): Promise<ProfileImportResult> {
  await loadProfiles();
  const profiles = allProfiles();
  const existing = profiles.find((profile) => profile.id === choice.into);
  const replaced = existing !== undefined;
  const failed = (outcome: Extract<ImportedOutcome, { type: "failed" }>): ProfileImportResult => ({
    choice,
    profile: existing ?? { id: "", name: choice.name, hue: nextHue(profiles) },
    replaced,
    outcome,
  });
  const cancelled = () => failed({ type: "failed", reason: "cancelled", message: "Import cancelled." });
  const aborted = () => options.signal?.aborted === true;
  const tell = (progress: ImportProgress) => onProgress({ ...progress, profileName: choice.name, ...meta });
  if (aborted()) return cancelled();

  tell({ type: "reading" });
  const signIns = options.includeCookies !== false;
  // The browser's key is asked for once, for all of its profiles.
  const flags = [...(signIns ? [] : ["--no-cookies"]), ...((meta?.index ?? 0) > 0 ? ["--same-import"] : [])];
  const read = (await imports(["read", source.key, choice.id, ...flags])) as
    | { type: "ready"; cookies: unknown[]; left?: Left; error?: string | null; walled?: boolean; record: ImportedRecord }
    | Extract<ImportedOutcome, { type: "failed" }>;
  if (aborted()) return cancelled();
  if (read.type === "failed") return failed(read);

  const name = importedName(source.name, choice.name, profiles.map((profile) => profile.name));
  const target = existing?.id ?? (await createProfile(name, nextHue(profiles)));
  const undo = async () => {
    if (!replaced) await deleteMade(target);
  };
  const place = async (kind: ImportKind): Promise<ImportedKind> => {
    tell({ type: kind });
    try {
      return (await imports(["place", source.key, choice.id, kind, "--profile", target])) as ImportedKind;
    } catch (error) {
      console.warn("Could not import a kind of browser data:", kind, error);
      return cameTo(kind, 0, [], "failed");
    }
  };

  const kinds: ImportedKind[] = [];
  let siteStorage: Done["siteStorage"] = null;
  let mustFinish = false;
  const stopped = () => aborted() && !mustFinish;
  try {
    if (options.includeHistory !== false) kinds.push(await place("history"));
    if (options.includeBookmarks !== false && !stopped()) kinds.push(await place("bookmarks"));
    if (options.includeTabs !== false && !stopped()) kinds.push(await place("tabs"));
    if (options.includePermissions !== false && !stopped()) {
      kinds.push(await place("permissions"));
      void sitePermissionsImported(target);
    }
    if (options.includeSearchEngines !== false && !stopped()) {
      kinds.push(await place("searchEngines"));
      void searchEnginesImported(target);
    }
    if (signIns && !stopped()) {
      let error = read.error ?? null;
      const alone = read.cookies.length === 0;
      // A replaced profile keeps its own when the sign-ins couldn't be read, or there is nothing to bring.
      const unread = alone && (error !== null || (read.left ?? []).some(({ why }) => why === "unreadable"));
      let siteData = replaced && unread ? cameTo("siteData", 0, [], "sign_ins_kept") : await place("siteData");
      if (stopped() || (replaced && alone && siteData.added === 0)) await shell("dropSiteData", { profile: target });
      else {
        mustFinish = replaced;
        try {
          const placed = (await shell("siteData", { profile: target, replaced, alone })) as { siteStorage: Done["siteStorage"]; failed: boolean } | undefined;
          siteStorage = placed?.siteStorage ?? null;
          if (placed?.failed) siteData = cameTo("siteData", 0, [], "failed");
        } catch (cause) {
          // Its own sign-ins may still be there: the new ones would mix with them.
          console.warn("Could not clear a replaced profile:", cause);
          siteData = cameTo("siteData", 0, [], "failed");
          if (!alone) error = "failed";
        }
      }
      const total = error === "failed" ? 0 : read.cookies.length;
      tell({ type: "cookies", done: 0, total });
      const { set, left } = await setCookies(target, read.cookies.slice(0, total), stopped, (done) => tell({ type: "cookies", done, total }));
      if (total > 0 || siteStorage !== null) await shell("settled", { profile: target, replaced }).catch((cause) => console.warn("Could not settle imported cookies:", cause));
      kinds.push(siteData, cameTo("cookies", set, [...(read.left ?? []), ...left], error));
    }
    // Last, as they go to the vault, which isn't the profile's to take away again.
    if (options.includePasswords !== false && !aborted()) kinds.push(await place("passwords"));
    if (options.includeAddresses !== false && !aborted()) kinds.push(await place("addresses"));
    if (options.includeCards !== false && !aborted()) kinds.push(await place("cards"));
    if (stopped()) {
      await undo();
      return cancelled();
    }
    const outcome = outcomeOf(kinds, source.name, { record: read.record, siteStorage, walled: read.walled });
    if (outcome.type === "failed") {
      await undo();
      return failed(outcome);
    }
    const record = await finish(source.key, choice.id, read.record, target);
    const profile = allProfiles().find((each) => each.id === target) ?? { id: target, name, hue: nextHue(profiles) };
    return { choice, profile, replaced, outcome: { ...outcome, record } };
  } catch (error) {
    await undo();
    throw error;
  }
}

/** Opens a native file picker for a Safari `Export Browsing Data to File…` ZIP archive. */
export const pickSafariZip = (): Promise<string | null> => shell("pickZip") as Promise<string | null>;

/** Imports history, bookmarks and saved passwords from a Safari export ZIP without Full Disk Access. */
export async function importSafariZip(
  zipPath: string,
  options: ImportOptions & { existingProfileId?: string; onProgress?: (progress: ImportProgress) => void } = {},
): Promise<ProfileImportResult> {
  await loadProfiles();
  const profiles = allProfiles();
  const existing =
    (options.existingProfileId ? profiles.find((p) => p.id === options.existingProfileId) : undefined) ??
    profiles.find((p) => p.name === "Safari" || p.name === "Safari Export");
  const choice: ImportChoice = { id: "safari/zip", name: "Safari Export", into: existing?.id ?? "new" };
  const name = importedName("Safari", "Safari", profiles.map((p) => p.name));
  const failed = (outcome: Extract<ImportedOutcome, { type: "failed" }>): ProfileImportResult => ({
    choice,
    profile: existing ?? { id: "", name, hue: nextHue(profiles) },
    replaced: existing !== undefined,
    outcome,
  });
  const cancelled = () => failed({ type: "failed", reason: "cancelled", message: "Import cancelled." });
  if (options.signal?.aborted) return cancelled();
  options.onProgress?.({ type: "reading", profileName: choice.name });
  const target = existing?.id ?? (await createProfile(name, nextHue(profiles)));
  const undo = async () => {
    if (!existing) await deleteMade(target);
  };
  try {
    const reply = (await imports([
      "safari-zip",
      zipPath,
      ...(options.includeHistory === false ? ["--no-history"] : []),
      ...(options.includeBookmarks === false ? ["--no-bookmarks"] : []),
      ...(options.includePasswords === false ? ["--no-passwords"] : []),
      ...(options.includeCards === false ? ["--no-cards"] : []),
      "--profile",
      target,
    ])) as { kinds: ImportedKind[]; record: ImportedRecord };
    // Added to a profile that was there, it is done by now, and says so.
    if (options.signal?.aborted && !existing) {
      await undo();
      return cancelled();
    }
    const outcome = outcomeOf(reply.kinds, "Safari", { record: reply.record });
    if (outcome.type === "failed") {
      await undo();
      return failed(outcome);
    }
    const record = await finish("safari", choice.id, reply.record, target);
    const profile = allProfiles().find((each) => each.id === target) ?? { id: target, name, hue: nextHue(profiles) };
    return { choice, profile, replaced: existing !== undefined, outcome: { ...outcome, record } };
  } catch (error) {
    await undo();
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
      // Only sign-ins and passwords are locked by that key.
      if (source.profiles.length > 0) return { status: "No key for sign-ins and passwords", tone: "attention", details: [], action: "import", label: "Import…" };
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
