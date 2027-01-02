// The app's own updates, from GitHub releases [D2003]: electron-updater checks in the background, the sidebar's pill
// downloads one on the user's click and then offers "Restart to update" [D1]. The restart replaces only the app: the daemon and the hosts outlive it, and
// the new app's `brigadierd --install` hands its build over to them (crates/daemon/src/install.rs) [D60].
import { execFile } from "node:child_process";
import { appendFile, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

import { app, autoUpdater as native, BrowserWindow, ipcMain } from "electron";
import { autoUpdater, CancellationToken, type UpdateInfo } from "electron-updater";

import { allowQuit } from "./tray";

/** Soon after launch, then hourly as VS Code and Zed do: a release reaches an app left open the same hour, not up to six later. */
const FIRST_CHECK_MS = 10_000;
const CHECK_EVERY_MS = 60 * 60_000;

/**
 * The version offered, downloading or ready, and whether its restart waits for computer use to end; its download's size,
 * bytes so far and speed, and its release notes' points, for the pill's menu.
 */
type AppUpdate = {
  current: string;
  version: string;
  waiting: boolean;
  state: "available" | "downloading" | "ready";
  percent?: number;
  transferred?: number;
  total?: number;
  speed?: number;
  size?: number;
  notes: string[];
  error?: string;
} | null;

/** Settings › Updates' line: why it's off, or the last check's progress (app/ui/src/settings/general.tsx). */
type UpdateStatus =
  | { state: "off"; why: string }
  | { state: "idle" | "checking" | "latest" }
  | { state: "available"; version: string; size?: number; error?: string }
  | { state: "downloading"; version: string; percent: number; transferred?: number; total?: number; speed?: number }
  | { state: "ready"; version: string; error?: string }
  | { state: "error"; message: string };

const LOG_MAX_BYTES = 512 * 1024;
const LOG_KEEP_BYTES = 256 * 1024;

let ready: string | null = null;
/** The downloaded version a plain quit installs: still the last one while a newer one is offered or downloads. */
let staged: string | null = null;
/** Why the last restart to update failed, until the next try. */
let restartError: string | undefined;
/** A newer version found, until it's ready: downloading once the user asked. */
let offer: { version: string; downloading: boolean; percent?: number; transferred?: number; total?: number; speed?: number; error?: string } | null = null;
let downloadToken: CancellationToken | null = null;
/** The offered version's download size and release notes' points, kept once it's ready. */
let about: { size?: number; notes: string[] } = { notes: [] };
let computer = false;
let restarting = false;
let beta = false;
/** Whether this quit is the restart to update, which keeps the sessions' work as the hosts do [D60]. */
export const updating = (): boolean => restarting;
let status: UpdateStatus = { state: "off", why: "A dev run doesn't update" };

const isPrerelease = (version: string) => version.split("+")[0].includes("-");

function readBetaSetting(dataDir: string): boolean {
  try {
    const saved = JSON.parse(readFileSync(path.join(dataDir, "settings.json"), "utf8")) as Record<string, unknown>;
    return saved.beta_updates === "true";
  } catch {
    return false;
  }
}

function applyChannel(on: boolean): void {
  beta = on;
  autoUpdater.allowPrerelease = on;
  // Override any channel baked into app-update.yml by a beta build so turning Beta updates off
  // reads `latest*.yml` when the next stable lands; setting `channel` turns `allowDowngrade` on
  // inside electron-updater, so turn it back off right after.
  autoUpdater.channel = on ? "beta" : "latest";
  autoUpdater.allowDowngrade = false;
}

const state = (): AppUpdate =>
  ready
    ? { current: app.getVersion(), version: ready, waiting: computer, state: "ready", error: restartError, ...about }
    : offer && {
        current: app.getVersion(),
        version: offer.version,
        waiting: computer,
        state: offer.downloading ? "downloading" : "available",
        percent: offer.percent,
        transferred: offer.transferred,
        total: offer.total,
        speed: offer.speed,
        error: offer.error,
        ...about,
      };
const tell = () => {
  for (const window of BrowserWindow.getAllWindows()) window.webContents.send("app-update", state());
};
const updateStatus = () => ({ status, channel: beta ? "Beta" : "Stable", waiting: computer, appVersion: app.getVersion() });
const setStatus = (next: UpdateStatus = status) => {
  status = next;
  for (const window of BrowserWindow.getAllWindows()) window.webContents.send("update-status", updateStatus());
};

/** Only a Mac bundle signed with a Team ID updates: Squirrel.Mac refuses an update to an ad hoc one anyway. */
function updatable(): Promise<boolean> {
  if (process.platform !== "darwin") return Promise.resolve(true);
  const bundle = path.resolve(process.execPath, "../../..");
  return new Promise((done) =>
    execFile("/usr/bin/codesign", ["-dv", bundle], (_error, _out, err) => done(/^TeamIdentifier=(?!not set)\S+/m.test(String(err)))),
  );
}

const firstLine = (error: Error) => error.message.split("\n")[0];

/** The release's notes as plain points: its list items, else its paragraphs (GitHub sends them as HTML). */
function notePoints(notes: UpdateInfo["releaseNotes"]): string[] {
  const html = typeof notes === "string" ? notes : (notes ?? []).map((each) => each.note ?? "").join("\n");
  const text = (part: string) =>
    part
      .replace(/<[^>]+>/g, "")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&amp;/g, "&")
      .replace(/\s+/g, " ")
      .trim();
  const items = [...html.matchAll(/<li[^>]*>([\s\S]*?)<\/li>/g)].map((match) => text(match[1]));
  const points = items.length ? items : html.split(/<\/p>|<br\s*\/?>|\n{2,}/).map(text);
  return points.filter(Boolean);
}
/**
 * What the platform's updater fetches: on macOS the zip Squirrel.Mac takes, for this Mac's architecture as MacUpdater
 * picks it (an Apple silicon Mac, under Rosetta too, takes the arm64 one where there is one; an Intel Mac never does);
 * on Linux the kind of package this copy was installed from, as electron-updater reads it.
 */
function sizeOf({ files }: UpdateInfo) {
  if (process.platform === "linux") {
    let kind = "AppImage";
    try {
      kind = readFileSync(path.join(process.resourcesPath, "package-type"), "utf8").trim();
    } catch {}
    return files.find((file) => file.url.endsWith(`.${kind}`))?.size;
  }
  if (process.platform !== "darwin") return files[0]?.size;
  const arm = process.arch === "arm64" || app.runningUnderARM64Translation;
  const armFile = (url: string) => url.includes("arm64");
  const fitting = arm && files.some((file) => armFile(file.url)) ? files.filter((file) => armFile(file.url)) : files.filter((file) => !armFile(file.url));
  return fitting.find((file) => file.url.endsWith(".zip"))?.size;
}
/** A download that failed, or that Squirrel.Mac refused, can be tried again from the pill or Settings. */
function downloadFailed(error: Error) {
  const cancelled = downloadToken?.cancelled ?? false;
  downloadToken = null;
  if (!offer?.downloading) return;
  offer = { version: offer.version, downloading: false, ...(cancelled ? {} : { error: firstLine(error) }) };
  tell();
  setStatus({ state: "available", version: offer.version, size: about.size, error: offer.error });
}
/** Trim `update.log` on launch so hourly checks never grow it without bound. */
function trimLog(file: string): void {
  try {
    const { size } = statSync(file);
    if (size <= LOG_MAX_BYTES) return;
    const raw = readFileSync(file);
    const tail = raw.subarray(raw.length - LOG_KEEP_BYTES);
    const cut = tail.indexOf(0x0a);
    writeFileSync(file, cut >= 0 ? tail.subarray(cut + 1) : tail);
  } catch {}
}
/**
 * A plain quit no longer installs the downloaded version; the next one downloaded does again (`isReady`). On Windows and
 * Linux electron-updater asks its flag as the app quits. On macOS Squirrel's helper already waits for that quit, can't be
 * called off, and ends without installing when the app it unpacked is gone; a later update gives it a new one.
 */
function unstage(): void {
  staged = null;
  if (process.platform !== "darwin") {
    autoUpdater.autoInstallOnAppQuit = false;
    return;
  }
  try {
    const plist = readFileSync(path.resolve(process.execPath, "../../Info.plist"), "utf8");
    const id = /<key>CFBundleIdentifier<\/key>\s*<string>([\w.-]+)</.exec(plist)?.[1];
    const dir = path.join(app.getPath("home"), "Library/Caches", `${id}.ShipIt`);
    for (const name of readdirSync(dir)) if (name.startsWith("update.")) rmSync(path.join(dir, name), { recursive: true, force: true });
  } catch (error) {
    autoUpdater.logger?.error(`could not drop the downloaded update: ${String(error)}`);
  }
}
function syncChannel(next: boolean): void {
  if (next === beta) return;
  applyChannel(next);
  if (!next) {
    // Drop any offered, downloading or staged pre-release once the user opts out of beta.
    if (staged && isPrerelease(staged)) unstage();
    if (offer && isPrerelease(offer.version)) {
      if (offer.downloading) {
        downloadToken?.cancel();
        downloadToken = null;
      }
      offer = null;
      about = { notes: [] };
      tell();
      if (status.state !== "off") setStatus({ state: "idle" });
      return;
    }
    if (ready && isPrerelease(ready)) {
      ready = null;
      restartError = undefined;
      about = { notes: [] };
      tell();
      if (status.state !== "off") setStatus({ state: "idle" });
      return;
    }
  }
  setStatus();
}

export function serveUpdates(dataDir: string): void {
  applyChannel(readBetaSetting(dataDir));
  /**
   * A failed check hides nothing already offered or downloaded; one already running is the same check (electron-updater keeps one).
   * A release without its update files is still being put up, so it's no update yet.
   */
  const check = () => {
    syncChannel(readBetaSetting(dataDir));
    void autoUpdater.checkForUpdates().catch(
      (error: Error & { code?: string }) =>
        ready || offer || setStatus(error.code === "ERR_UPDATER_CHANNEL_FILE_NOT_FOUND" ? { state: "latest" } : { state: "error", message: firstLine(error) }),
    );
  };
  ipcMain.handle("app-update", state);
  ipcMain.handle("update-status", updateStatus);
  // Settings' Check now.
  ipcMain.on("check-for-updates", () => {
    if (status.state !== "off" && status.state !== "downloading") check();
  });
  // Settings' Beta updates switch: switch channels immediately and check right away.
  ipcMain.on("set-beta-updates", (_event, on: unknown) => {
    const next = Boolean(on);
    if (next === beta) return;
    syncChannel(next);
    if (status.state !== "off" && status.state !== "downloading") check();
  });
  // The pill's and Settings' Download: nothing downloads without it [D1].
  ipcMain.on("download-update", () => {
    if (!offer || offer.downloading || ready) return;
    downloadToken = new CancellationToken();
    offer = { version: offer.version, downloading: true };
    tell();
    setStatus({ state: "downloading", version: offer.version, percent: 0 });
    // Its own failure, not the "error" event's: that also carries a check's, which must not fail a download still going.
    void autoUpdater.downloadUpdate(downloadToken).catch(downloadFailed);
  });
  ipcMain.on("cancel-update-download", () => {
    if (!offer?.downloading) return;
    downloadToken?.cancel();
    downloadToken = null;
    offer = { version: offer.version, downloading: false };
    tell();
    setStatus({ state: "available", version: offer.version, size: about.size });
  });
  // Computer use's helper runs from inside the bundle and ends with the daemon it serves, which the new app replaces:
  // the restart waits until no agent uses the computer or waits in line for it (proposed).
  ipcMain.on("using-computer", (_event, users: unknown) => {
    computer = Array.isArray(users) && users.length > 0;
    if (!ready && !offer) return;
    tell();
    setStatus();
  });
  ipcMain.on("restart-to-update", () => {
    if (!ready || computer || restarting) return;
    // Once: on macOS Squirrel takes the download first, and a second click would install twice.
    restarting = true;
    restartError = undefined;
    autoUpdater.quitAndInstall(true, true);
  });
  // Before the windows close: closing otherwise only hides them (tray.ts), and the quit stops.
  native.on("before-quit-for-update", allowQuit);
  // A dev run never checks, and an unsigned Mac build doesn't either [D131].
  if (!app.isPackaged) return;
  void updatable().then((yes) => {
    if (!yes) {
      setStatus({ state: "off", why: "This build isn't signed, so it doesn't update" });
      return console.warn("updates: off, this build isn't signed with a Team ID");
    }
    setStatus({ state: "idle" });
    // A packaged app's console goes nowhere, so its updater writes here (~/Library/Logs/Brigadier on macOS).
    const logs = app.getPath("logs");
    // Without it the log's writes fail quietly; updates still run.
    try {
      mkdirSync(logs, { recursive: true });
    } catch {}
    const logFile = path.join(logs, "update.log");
    trimLog(logFile);
    const write = (level: string) => (message?: unknown) => appendFile(logFile, `${new Date().toISOString()} ${level} ${String(message)}\n`, () => {});
    autoUpdater.logger = { info: write("info"), warn: write("warn"), error: write("error") };
    // Checks only: the user's Download fetches it [D1]. Downloaded, it goes to Squirrel.Mac at once (electron-updater's
    // autoInstallOnAppQuit, on by default), so Restart quits at once and a plain Quit installs it too [D9].
    autoUpdater.autoDownload = false;
    // A later check doesn't hide an offered or downloaded update.
    const unlessOffered = (next: UpdateStatus) =>
      setStatus(ready ? { state: "ready", version: ready, error: restartError } : offer ? (offer.downloading ? status : { state: "available", version: offer.version, size: about.size, error: offer.error }) : next);
    autoUpdater.on("checking-for-update", () => unlessOffered({ state: "checking" }));
    autoUpdater.on("update-not-available", () => unlessOffered({ state: "latest" }));
    autoUpdater.on("update-available", (info) => {
      const { version } = info;
      if (!beta && isPrerelease(version)) return unlessOffered({ state: "latest" });
      if (offer?.downloading || ready === version) return;
      // A newer release supersedes an older downloaded one waiting for restart.
      if (ready && ready !== version) {
        ready = null;
        restartError = undefined;
      }
      offer = { version, downloading: false };
      about = { size: sizeOf(info), notes: notePoints(info.releaseNotes) };
      tell();
      setStatus({ state: "available", version, size: about.size });
    });
    autoUpdater.on("download-progress", ({ percent, transferred, total, bytesPerSecond }) => {
      if (!offer?.downloading) return;
      Object.assign(offer, { percent, transferred, total, speed: bytesPerSecond });
      tell();
      setStatus({ state: "downloading", version: offer.version, percent, transferred, total, speed: bytesPerSecond });
    });
    const isReady = (version: string) => {
      downloadToken = null;
      ready = staged = version;
      autoUpdater.autoInstallOnAppQuit = true;
      offer = null;
      tell();
      setStatus({ state: "ready", version });
    };
    // electron-updater says downloaded before Squirrel.Mac has fetched, unpacked and checked it from its local server
    // (MacUpdater.js): on macOS only Squirrel's own event makes Restart quick [D9]. One cancelled or dropped too late to
    // stop its download isn't installed.
    if (process.platform === "darwin") {
      native.on("update-downloaded", () => (offer?.downloading ? isReady(offer.version) : unstage()));
      // Squirrel.Mac unpacks and checks the signature after it has fetched, past the download's own promise.
      native.on("error", downloadFailed);
    } else autoUpdater.on("update-downloaded", ({ version }) => (offer?.downloading ? isReady(version) : unstage()));
    // Quiet: the log, the pill's row and Settings' row, no dialog; a failed restart can be tried again. Checks and downloads
    // take their own failures, so this one only ends a restart.
    autoUpdater.on("error", (error) => {
      write("error")(error.stack ?? error.message);
      if (!restarting || !ready) return;
      restarting = false;
      // On Linux pkexec asks for the password, and ends with 126 when its box is closed.
      restartError = /^Command pkexec exited with code 126$/.test(error.message)
        ? "The update needs your password to install. Try again when you're ready"
        : firstLine(error);
      tell();
      setStatus({ state: "ready", version: ready, error: restartError });
    });
    setTimeout(() => {
      check();
      setInterval(check, CHECK_EVERY_MS);
    }, FIRST_CHECK_MS);
  });
}
