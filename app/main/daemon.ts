// Starts the detached daemon; a same-build daemon that stays serving reports exit code 3, and one that can't start is
// told to the launch screen.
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
app.on("will-quit", () => {
  if (updating()) return;
  quitting = true;
  const quit = spawn(cliPath, ["quit"], { detached: true, stdio: "ignore", windowsHide: true });
  quit.once("error", (error) => console.error("Could not end the sessions' background commands:", error));
  quit.unref();
});

let warning = false;
let started: ChildProcess | undefined;
ipcMain.handle("daemon-warning", (_event, pid?: number) => {
  if (pid !== undefined && pid === started?.pid) warning = false;
  // The page has its daemon.
  if (pid !== undefined) failures = 0;
  return warning;
});

/** Starts in a row that failed. The link asks for another at once, so the first is only told once the next fails too. */
let failures = 0;
let failure = "";
ipcMain.handle("daemon-failed", () => (failures > 1 ? failure : null));
function failed(why: string): void {
  console.error("Could not start the daemon:", why);
  failure = `Its background service ${why}. Restart your computer. If that doesn’t help, install Brigadier again.`;
  if (++failures > 1) for (const window of BrowserWindow.getAllWindows()) window.webContents.send("daemon-failed", failure);
}

// The daemon decides whether to replace an older build; a same-build daemon keeps serving.
export function startDaemon(): void {
  // Socket retries during a slow start must not launch a duplicate of our own daemon, nor a Quit's stop start it again.
  if (started || quitting) return;
  const daemon = spawn(daemonPath, daemonArgs, { detached: true, stdio: "ignore", windowsHide: true });
  started = daemon;
  daemon.once("error", (error: NodeJS.ErrnoException) => {
    started = undefined;
    failed(`can’t be opened (${error.code ?? error.message})`);
  });
  daemon.once("exit", (code, signal) => {
    started = undefined;
    // Windows' own codes, a missing DLL's say, are looked up in hex.
    if (code !== 0 && code !== 3) failed(`stopped as it was starting (${code === null ? signal : `exit code ${code >>> 0 > 0xffff ? `0x${(code >>> 0).toString(16).toUpperCase()}` : code}`})`);
    else failures = 0;
    if (code !== 3 || app.isPackaged || warning) return;
    warning = true;
    for (const window of BrowserWindow.getAllWindows()) window.webContents.send("daemon-warning", true);
  });
  daemon.unref();
}
