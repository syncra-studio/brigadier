// Starts the detached daemon; a same-build daemon that stays serving reports exit code 3.
import { type ChildProcess, spawn } from "node:child_process";
import path from "node:path";

import { app, BrowserWindow, ipcMain } from "electron";

import { updating } from "./update";

// Packaged, the bundle's daemon installs its build outside the bundle and execs it there [D40].
const exe = process.platform === "win32" ? ".exe" : "";
const bin = app.isPackaged ? path.join(process.resourcesPath, "bin") : path.join(__dirname, "../../../target/debug");
/** The `brigadier` command this app came with. */
export const cliPath = path.join(bin, `brigadier${exe}`);
const [daemonPath, daemonArgs] = [path.join(bin, `brigadierd${exe}`), app.isPackaged ? ["--install"] : []];

// A real Quit stops everything Brigadier started, the daemon last (D90); a restart to update keeps it [D60].
let quitting = false;
// `pnpm dev-app` from another worktree replaces a source run as an update's restart does (scripts/electron).
let replaced = false;
if (!app.isPackaged) process.on("SIGUSR2", () => ((replaced = true), app.quit()));
app.on("will-quit", () => {
  if (updating() || replaced) return;
  quitting = true;
  const quit = spawn(cliPath, ["quit"], { detached: true, stdio: "ignore", windowsHide: true });
  quit.once("error", (error) => console.error("Could not end the sessions' background commands:", error));
  quit.unref();
});

let warning = false;
let started: ChildProcess | undefined;
ipcMain.handle("daemon-warning", (_event, pid?: number) => {
  if (pid !== undefined && pid === started?.pid) warning = false;
  return warning;
});

// The daemon decides whether to replace an older build; a same-build daemon keeps serving.
export function startDaemon(): void {
  // Socket retries during a slow start must not launch a duplicate of our own daemon, nor a Quit's stop start it again.
  if (started || quitting) return;
  const daemon = spawn(daemonPath, daemonArgs, { detached: true, stdio: "ignore", windowsHide: true });
  started = daemon;
  daemon.once("error", (error) => {
    started = undefined;
    console.error("Could not start the daemon:", error);
  });
  daemon.once("exit", (code) => {
    started = undefined;
    if (code !== 3 || app.isPackaged || warning) return;
    warning = true;
    for (const window of BrowserWindow.getAllWindows()) window.webContents.send("daemon-warning", true);
  });
  daemon.unref();
}
