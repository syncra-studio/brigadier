import { statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { app } from "electron";

import { frontMain } from "./windows";

/*
 * Folders opened with the app: Finder's Open With, the Dock and `open -a` on macOS, the command line elsewhere, where a
 * second launch hands its own to the first. The page takes them as ⇧⌘O's [D165, D2004], the front window's.
 */

/** The folder an argument names: a file manager gives a file:// address, a shell a path. */
function folderOf(arg: string): string | undefined {
  try {
    const at = arg.startsWith("file://") ? fileURLToPath(arg) : path.resolve(arg);
    // `electron .` names the app's own folder.
    return statSync(at).isDirectory() && at !== app.getAppPath() ? at : undefined;
  } catch {
    return undefined;
  }
}
/** The folders this launch was given off macOS. */
export const given = process.platform === "darwin" ? [] : process.argv.flatMap((arg) => folderOf(arg) ?? []);
// A restart, an update's too, repeats this launch's arguments: without its folders, or one removed since is added again.
if (given.length > 0) {
  const relaunch = app.relaunch.bind(app);
  const args = process.argv.slice(1).filter((arg) => !folderOf(arg));
  app.relaunch = (options) => relaunch({ args, ...options });
}

/** Waiting for a page: one that launches the app comes before its window. */
const waiting = [...given];
export const openWaiting = (page: Electron.WebContents) => waiting.length > 0 && page.send("menu", "open-folders", waiting.splice(0));
function open(folders: readonly string[]): void {
  waiting.push(...folders);
  const page = frontMain()?.webContents;
  if (page && !page.isLoading()) openWaiting(page);
}

app.on("open-file", (event, file) => {
  event.preventDefault();
  open([file]);
});
app.on("second-instance", (_event, _argv, _cwd, theirs) => open((theirs as { given?: string[] } | null)?.given ?? []));
