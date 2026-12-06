// Why a page or one of Chromium's helpers ended, written to `app.log` in the data folder, since a packaged app's
// console goes nowhere; crash dumps stay on this Mac, in the data folder's `chromium/Crashpad`, never uploaded. A
// page that dies is reloaded: its window draws again and reconnects to the daemon, and it says so once (preload's `recovered`).
import { appendFile, statSync, truncateSync } from "node:fs";
import path from "node:path";

import { app, crashReporter, ipcMain, type WebContents } from "electron";

/** Cut once past this, as the daemon's log is. */
const LOG_MAX = 5 * 1024 * 1024;
/** A page that dies again this soon after its reload waits before the next one: 2 s, twice as long each time after. */
const SOON_MS = 30_000;
const WAIT_MAX_MS = 60_000;

let file: string | null = null;
function log(line: string): void {
  console.warn(line);
  if (file) appendFile(file, `${new Date().toISOString()} ${line}\n`, () => {});
}

/** Before ready, once `userData` is set, so the dumps go under it. */
export function watchCrashes(dataDir: string): void {
  file = path.join(dataDir, "app.log");
  try {
    if (statSync(file).size >= LOG_MAX) truncateSync(file);
  } catch {
    // None yet.
  }
  crashReporter.start({ uploadToServer: false });
  // A guest's page is the user's browsing: its kind is kept, not its address.
  app.on("render-process-gone", (_event, contents, { reason, exitCode }) => {
    const page = contents.getType() === "window" ? ` ${contents.getURL()}` : "";
    log(`${contents.getType()} renderer gone: ${reason}, exit code ${exitCode}${page}`);
  });
  app.on("child-process-gone", (_event, { type, serviceName, reason, exitCode }) => {
    log(`${serviceName ?? type} process gone: ${reason}, exit code ${exitCode}`);
  });
}

/** The pages reloaded after a crash that haven't asked yet. */
const recovered = new WeakSet<WebContents>();
ipcMain.handle("recovered", (event) => recovered.delete(event.sender));

export function reloadAfterCrash(contents: WebContents): void {
  let reloadedAt = -Infinity;
  let again = 0;
  let waiting: ReturnType<typeof setTimeout> | undefined;
  // Reloaded meanwhile (View › Reload), the page is back: no second reload over it.
  contents.on("did-start-loading", () => clearTimeout(waiting));
  contents.on("render-process-gone", () => {
    again = Date.now() - reloadedAt < SOON_MS ? again + 1 : 0;
    const wait = again === 0 ? 0 : Math.min(WAIT_MAX_MS, 1000 * 2 ** again);
    if (wait) log(`the page died again ${again} time(s) soon after its reload: reloading in ${wait / 1000} s`);
    waiting = setTimeout(() => {
      if (contents.isDestroyed()) return;
      reloadedAt = Date.now();
      recovered.add(contents);
      contents.reload();
    }, wait);
  });
}
