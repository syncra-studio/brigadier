// The app's own updates, from GitHub releases [D2003]: electron-updater checks in the background, the sidebar's pill
// downloads one on the user's click and then offers "Restart to update" [D1]. The restart replaces only the app: the daemon and the hosts outlive it, and
// the new app's `brigadierd --install` hands its build over to them (crates/daemon/src/install.rs) [D60].
import { execFile } from "node:child_process";
import path from "node:path";

import { app, autoUpdater as native, BrowserWindow, ipcMain } from "electron";
import { autoUpdater } from "electron-updater";

import { allowQuit } from "./tray";

/** As the agents' check (app/ui/src/sidebar/updates.tsx): a minute after launch, then this often. */
const FIRST_CHECK_MS = 60_000;
const CHECK_EVERY_MS = 6 * 60 * 60_000;

/** The version offered, downloading or ready, and whether its restart waits for computer use to end. */
type AppUpdate = { current: string; version: string; waiting: boolean; state: "available" | "downloading" | "ready"; error?: string } | null;

/** Settings › Updates' line: why it's off, or the last check's progress (app/ui/src/settings/general.tsx). */
type UpdateStatus =
  | { state: "off"; why: string }
  | { state: "idle" | "checking" | "latest" }
  | { state: "available"; version: string; error?: string }
  | { state: "downloading"; version: string; percent: number }
  | { state: "ready"; version: string; error?: string }
  | { state: "error"; message: string };

let ready: string | null = null;
/** A newer version found, until it's ready: downloading once the user asked. */
let offer: { version: string; downloading: boolean; error?: string } | null = null;
let computer = false;
let restarting = false;
let status: UpdateStatus = { state: "off", why: "A dev run doesn't update" };

const state = (): AppUpdate =>
  ready
    ? { current: app.getVersion(), version: ready, waiting: computer, state: "ready" }
    : offer && { current: app.getVersion(), version: offer.version, waiting: computer, state: offer.downloading ? "downloading" : "available", error: offer.error };
const tell = () => {
  for (const window of BrowserWindow.getAllWindows()) window.webContents.send("app-update", state());
};
const updateStatus = () => ({ status, channel: autoUpdater.allowPrerelease ? "Pre-release" : "Stable", waiting: computer });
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

export function serveUpdates(): void {
  ipcMain.handle("app-update", state);
  ipcMain.handle("update-status", updateStatus);
  // Settings' Check now; a check already running is the same check (electron-updater keeps one).
  ipcMain.on("check-for-updates", () => {
    if (status.state !== "off" && status.state !== "downloading" && status.state !== "ready") void autoUpdater.checkForUpdates().catch(() => {});
  });
  // The pill's and Settings' Download: nothing downloads without it [D1].
  ipcMain.on("download-update", () => {
    if (!offer || offer.downloading || ready) return;
    offer = { version: offer.version, downloading: true };
    tell();
    setStatus({ state: "downloading", version: offer.version, percent: 0 });
    void autoUpdater.downloadUpdate().catch(() => {});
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
    // Checks only: the user's Download fetches it [D1]. Downloaded, it goes to Squirrel.Mac at once (electron-updater's
    // autoInstallOnAppQuit, on by default), so Restart quits at once and a plain Quit installs it too [D9].
    autoUpdater.autoDownload = false;
    // A later check doesn't hide an offered or downloaded update.
    const unlessOffered = (next: UpdateStatus) =>
      setStatus(ready ? { state: "ready", version: ready } : offer ? (offer.downloading ? status : { state: "available", version: offer.version, error: offer.error }) : next);
    autoUpdater.on("checking-for-update", () => unlessOffered({ state: "checking" }));
    autoUpdater.on("update-not-available", () => unlessOffered({ state: "latest" }));
    autoUpdater.on("update-available", ({ version }) => {
      if (ready || offer?.downloading) return;
      offer = { version, downloading: false };
      tell();
      setStatus({ state: "available", version });
    });
    autoUpdater.on("download-progress", ({ percent }) => status.state === "downloading" && setStatus({ ...status, percent }));
    const isReady = (version: string) => {
      ready = version;
      offer = null;
      tell();
      setStatus({ state: "ready", version });
    };
    // electron-updater says downloaded before Squirrel.Mac has fetched, unpacked and checked it from its local server
    // (MacUpdater.js): on macOS only Squirrel's own event makes Restart quick [D9].
    if (process.platform === "darwin") native.on("update-downloaded", () => offer && isReady(offer.version));
    else autoUpdater.on("update-downloaded", ({ version }) => isReady(version));
    // Quiet: a log line, the pill's row and Settings' row, no dialog; a failed download or refused install can be tried again.
    autoUpdater.on("error", (error) => {
      console.warn("updates:", error.message);
      restarting = false;
      const message = error.message.split("\n")[0];
      if (offer?.downloading) offer = { version: offer.version, downloading: false, error: message };
      tell();
      setStatus(ready ? { state: "ready", version: ready, error: message } : offer ? { state: "available", version: offer.version, error: message } : { state: "error", message });
    });
    const check = () => void autoUpdater.checkForUpdates().catch(() => {});
    setTimeout(() => {
      check();
      setInterval(check, CHECK_EVERY_MS);
    }, FIRST_CHECK_MS);
  });
}
