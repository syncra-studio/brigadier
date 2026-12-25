import { execFile } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { app, BrowserWindow, ipcMain, shell } from "electron";

import { handleFromApp } from "./browser/appPage";
import { bringForward, frontMain, isMain } from "./windows";

/*
 * Brigadier as the Mac's default web browser. macOS lists it because its Info.plist says it opens http and https
 * (scripts/package); only the user's press in Settings › Browser asks macOS to make it the default, and macOS asks them
 * again. A link clicked in any app then comes here, and opens as a tab (app/ui/src/browser/links.ts).
 */

const MAC = process.platform === "darwin";
const WEB = /^https?:\/\//i;

/** Links waiting for a page that can open them: the app is starting, or its page is loading. */
const waiting: string[] = [];
/** The main windows' pages that can open a tab now. */
const taking = new WeakSet<Electron.WebContents>();
let openWindow: (() => void) | undefined;

// At load: a link that launches the app comes before it is ready.
app.on("open-url", (event, url) => {
  event.preventDefault();
  if (!WEB.test(url)) return;
  const main = frontMain();
  if (main && taking.has(main.webContents)) {
    bringForward(main);
    return main.webContents.send("menu", "open-links", [url]);
  }
  waiting.push(url);
  if (!main) openWindow?.();
});

let keptFile = "";

/** Whether Brigadier opens `protocol`'s links now. Another browser that does is kept, for when Brigadier is the default. */
async function isOurs(protocol: string): Promise<boolean> {
  const now = await app.getApplicationInfoForProtocol(`${protocol}//`).then((info) => info.path, () => "");
  // Another copy of Brigadier is no outside browser either.
  const ours = now !== "" && (path.basename(now) === "Brigadier.app" || app.getPath("exe").startsWith(now + path.sep));
  if (now && !ours) {
    try {
      writeFileSync(keptFile, now);
    } catch {
      // Not kept: Safari stands in.
    }
  }
  return ours;
}

/** The browser that was the default before Brigadier, else Safari, which every Mac has. */
function outsideBrowser(): string {
  try {
    const kept = readFileSync(keptFile, "utf8");
    if (existsSync(kept)) return kept;
  } catch {
    // None kept.
  }
  return "Safari";
}

/** Opens a web link outside Brigadier: in the default browser, or the one before it while Brigadier is the default, so it never comes back here. */
export async function openLink(url: string): Promise<void> {
  if (!/^https?:/i.test(url)) return;
  if (!MAC || !(await isOurs(new URL(url).protocol))) return shell.openExternal(url);
  await new Promise<void>((resolve, reject) => execFile("/usr/bin/open", ["-a", outsideBrowser(), url], (error) => (error ? reject(error) : resolve())));
}

/** Once the app is ready, before its first window; `open` makes a main window. */
export function serveDefaultBrowser(dataDir: string, open: () => void): void {
  openWindow = open;
  keptFile = path.join(dataDir, "outside-browser");
  if (MAC) void isOurs("https:");
  ipcMain.on("takes-links", ({ sender }) => {
    if (!isMain(BrowserWindow.fromWebContents(sender))) return;
    taking.add(sender);
    sender.once("did-navigate", () => taking.delete(sender));
    if (waiting.length > 0) sender.send("menu", "open-links", waiting.splice(0));
  });
  const isDefault = () => app.isDefaultProtocolClient("http") && app.isDefaultProtocolClient("https");
  handleFromApp("default-browser", isDefault);
  // http stands for https too: macOS keeps the two as one choice, and asks once.
  handleFromApp("make-default-browser", async () => {
    await isOurs("https:");
    return app.setAsDefaultProtocolClient("http");
  });
}
