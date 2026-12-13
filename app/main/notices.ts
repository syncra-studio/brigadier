// macOS notices and the Dock badge for the page [D200, D2012]: what only a main process can do. The page decides
// what to send (from Rust's row marks); this shows it, with the sound picked unless silent [D2020], says what
// macOS did with it, which is all Electron can tell of the permission [D2024], and opens the session on a click.
import { execFile } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

import { app, BrowserWindow, dialog, ipcMain, nativeImage, Notification, shell } from "electron";

import { bringForward, frontMain, isMain, showChat } from "./windows";

// A notice plays a sound by name, from macOS's own or ~/Library/Sounds: the file the user picks is copied there, so it
// plays by Focus's rules as macOS's do. None ships in the app.
const OWN_SOUND = "Brigadier notice.caf";
const ownSound = () => path.join(app.getPath("home"), "Library/Sounds", OWN_SOUND);
// One of macOS's by its plain name (Rust keeps the list), so no path climbs out of its folder.
const soundFile = (name: unknown) => (name === "file" ? ownSound() : typeof name === "string" && /^[A-Za-z]+$/.test(name) ? `/System/Library/Sounds/${name}.aiff` : null);

// Kept until they close, or a click on one that was collected goes nowhere.
const shown = new Set<Notification>();

export function serveNotices(panel: () => { notifications?: () => string | null } | undefined): void {
  ipcMain.handle("notify", (event, { title, body, silent, sound, session }: { title: string; body: string; silent: boolean; sound?: string; session?: string }) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    // Every main window's page hears the same rows: only the front one's notice shows, so each event shows once.
    if (isMain(window) && window !== frontMain()) return "skipped";
    const named = process.platform === "darwin" && !silent && soundFile(sound) ? (sound === "file" ? OWN_SOUND : sound) : undefined;
    const notice = new Notification({ title, body, silent, sound: named });
    shown.add(notice);
    // Its chat opens in the window that has it, else the front one.
    notice.on("click", () => {
      shown.delete(notice);
      const main = isMain(window) ? window : frontMain();
      if (session) showChat(session, () => undefined);
      else if (main) bringForward(main);
    });
    notice.on("close", () => shown.delete(notice));
    return new Promise<"shown" | "blocked" | "failed">((resolve) => {
      // Electron's show is macOS taking the request, blocked or not, so macOS's own word settles it.
      notice.once("show", () => resolve(panel()?.notifications?.() === "blocked" ? "blocked" : "shown"));
      notice.once("failed", (_event, error: string) => {
        shown.delete(notice);
        // UNErrorCodeNotificationsNotAllowed's words: Brigadier is off in System Settings › Notifications.
        resolve(/not allowed/i.test(error) ? "blocked" : "failed");
      });
      notice.show();
    });
  });
  // The Dock's count on macOS; Windows has a dot over the taskbar button, its count said to screen readers; Linux's
  // launcher shows the count where it supports one, for the desktop file package.json's desktopName names.
  const dot = process.platform === "win32" ? nativeImage.createFromPath(path.join(__dirname, "../icons/badge.png")) : null;
  ipcMain.on("badge", (event, count: number) => {
    if (dot) BrowserWindow.fromWebContents(event.sender)?.setOverlayIcon(count > 0 ? dot : null, count > 0 ? `${count} need you` : "");
    else if (process.platform === "linux") app.setBadgeCount(count);
    else app.dock?.setBadge(count > 0 ? String(count) : "");
  });
  // Settings' Sound row: a pick plays once; Choose a file… copies one in, as Core Audio's PCM, which a notice can play.
  ipcMain.on("play-notice-sound", (_event, name: unknown) => {
    const file = process.platform === "darwin" && soundFile(name);
    if (file) execFile("afplay", [file], (error) => error && console.warn("afplay", error.message));
  });
  ipcMain.handle("choose-notice-sound", async (event) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    const options = { properties: ["openFile" as const], filters: [{ name: "Sounds", extensions: ["aiff", "aif", "wav", "caf", "mp3", "m4a", "aac"] }] };
    const picked = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options);
    if (picked.canceled || !picked.filePaths[0]) return false;
    // A notice plays macOS's default sound in place of one over 30 seconds.
    const { stdout } = await promisify(execFile)("afinfo", [picked.filePaths[0]]);
    if (Number(/estimated duration: ([\d.]+)/.exec(stdout)?.[1] ?? 0) > 30) return "long";
    mkdirSync(path.dirname(ownSound()), { recursive: true });
    await promisify(execFile)("afconvert", ["-f", "caff", "-d", "LEI16", picked.filePaths[0], ownSound()]);
    return true;
  });
  // What macOS lets notices do now, asked of it each time [D611].
  ipcMain.handle("notification-state", () => panel()?.notifications?.() ?? null);
  // Windows' Settings opens at its page too; Linux's desktops have no one address, so the page shows no button there.
  const noticeSettings = process.platform === "darwin" ? "x-apple.systempreferences:com.apple.Notifications-Settings.extension" : process.platform === "win32" ? "ms-settings:notifications" : null;
  ipcMain.on("open-notification-settings", () => void (noticeSettings && shell.openExternal(noticeSettings)));
  // Settings › Computer use's two panes, the old app's URLs; nothing else is opened.
  ipcMain.on("open-privacy-settings", (_event, pane: unknown) => {
    const name = pane === "accessibility" ? "Privacy_Accessibility" : pane === "screenRecording" ? "Privacy_ScreenCapture" : null;
    if (name) void shell.openExternal(`x-apple.systempreferences:com.apple.preference.security?${name}`);
  });
  // Its Test screen access captures the window it was clicked in: macOS's id is in the media source's "window:<id>:0" [C91].
  ipcMain.handle("own-window", (event) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    const id = Number(window?.getMediaSourceId().split(":")[1]);
    return window && id > 0 ? { pid: process.pid, window: id } : null;
  });
}
