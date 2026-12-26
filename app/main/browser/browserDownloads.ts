// A profile's downloads save straight to the Downloads folder, with no list or prompt [D725, D732]. The app's page hears
// of each (its browser/downloads.ts), for the agent whose tab it came from and the profile's record.
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { app, type DownloadItem, type Session } from "electron";

import { handleFromApp } from "./appPage";
import { shownUrl } from "./browserShownUrl";
import { openerTab } from "./guestPopups";

/** Addresses "Save Image As…" asked for: those ask where to save. */
const askFor = new Set<string>();
export function askWhereToSave(url: string): void {
  askFor.add(url);
}

/** `name` in `dir`, numbered when one is there already: a download never replaces a file. */
function freePath(dir: string, name: string): string {
  const { name: stem, ext } = path.parse(name);
  let target = path.join(dir, name);
  for (let count = 1; fs.existsSync(target); count += 1) target = path.join(dir, `${stem} (${count})${ext}`);
  return target;
}

/**
 * Marks a finished file as from the web, as a browser must on a Mac: Electron doesn't, so without this Gatekeeper
 * never checks an app or script someone downloaded. Failing leaves it unmarked, which the log says.
 */
function quarantine(target: string): void {
  if (process.platform !== "darwin") return;
  const stamp = Math.floor(Date.now() / 1000).toString(16);
  execFile("/usr/bin/xattr", ["-w", "com.apple.quarantine", `0081;${stamp};Brigadier;`, target], (error) => {
    if (error) console.warn("A download couldn't be quarantined:", target, String(error));
  });
}

let count = 0;
/** The downloads still running, by the id the app's page knows them by. */
const running = new Map<number, DownloadItem>();
handleFromApp("brigadier:download-cancel", (_event, id: number) => running.get(id)?.cancel());

export function watchDownloads(session: Session): void {
  session.on("will-download", (_event, item, contents) => {
    const target = freePath(app.getPath("downloads"), path.basename(item.getFilename()) || "download");
    const chain = item.getURLChain();
    const matched = chain.find((u) => askFor.delete(u)) ?? (askFor.delete(item.getURL()) ? item.getURL() : null);
    if (matched) item.setSaveDialogOptions({ defaultPath: target });
    else item.setSavePath(target);
    const id = ++count;
    running.set(id, item);
    // The page it came from may be gone by the end: a window that only opened to download closes.
    const tab = contents && (openerTab(contents) ?? contents);
    const from = tab?.id, host = tab?.hostWebContents;
    const url = item.getURL().startsWith("data:") ? "data:" : shownUrl(item.getURL());
    // A new tab whose first address is a download never gets a page, so the app would wait for one and drop the tab: it
    // gets a blank one, and the app hears of the download once it knows the tab.
    let told: Promise<unknown> = contents && contents === tab && host && !contents.getURL() ? contents.loadURL("about:blank").catch(() => {}) : Promise.resolve();
    const tell = (state: string, size: number) => {
      const seen = { id, from, url, path: item.getSavePath(), size, received: item.getReceivedBytes(), state };
      told = told.then(() => { if (host && !host.isDestroyed()) host.send("brigadier:guest-download", seen); });
    };
    tell("downloading", item.getTotalBytes());
    // Electron holds an interrupted item open to resume, and "done" never comes; nothing resumes one, so it ends.
    let broke = false;
    item.on("updated", (_updated, state) => {
      if (state !== "interrupted") return tell("downloading", item.getTotalBytes());
      broke = true;
      item.cancel();
    });
    item.once("done", (_done, state) => {
      running.delete(id);
      if (state === "completed") quarantine(item.getSavePath());
      tell(broke ? "interrupted" : state, item.getReceivedBytes());
    });
  });
}
