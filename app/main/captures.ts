import { existsSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

import { handleFromApp } from "./browser/appPage";
import { app, clipboard, ClipboardItem, nativeImage, shell } from "electron";

/*
 * A device's screenshots and recordings, as its capture thumbnail uses them (app/ui/src/device/capture.tsx, D131).
 * Rust names them "<Screenshot|Screen Recording> <device> <date> at <time>[ <n>].<png|mp4|webm>" on the Desktop (crates/cli/src/sim/control.rs `desktop`);
 * the page names one by `/capture/<name>`, and nothing else on the Desktop can be read, dragged or trashed this way.
 */
const NAME = /^[^./\\\0][^/\\\0]* (\d{4}-\d\d-\d\d at \d\d\.\d\d\.\d\d|\d+)( \d+)?\.(png|mp4|webm)$/;

/** The capture's file, by `/capture/<name>`, if it's still there. */
export function captureFile(pathname: string): string | null {
  const [, kind, escaped = "", ...more] = pathname.split("/");
  if (kind !== "capture" || more.length) return null;
  let name: string;
  try {
    name = decodeURIComponent(escaped);
  } catch {
    return null;
  }
  if (!NAME.test(name)) return null;
  // Rust's home Desktop, not app.getPath("desktop"), so both name the same folder.
  const file = path.join(homedir(), "Desktop", name);
  return existsSync(file) ? file : null;
}

export function serveCaptures(): void {
  handleFromApp("feedback-copy", async (_event, item: { text: string } | { png: string }, url?: string) => {
    if (url && !/^https:\/\/github\.com\/syncra-studio\/brigadier\/issues\//.test(url)) throw new Error("Invalid feedback link.");
    if ("text" in item) clipboard.writeText(item.text);
    else {
      const bytes = Uint8Array.from(Buffer.from(item.png, "base64"));
      await clipboard.write([new ClipboardItem({ "image/png": new Blob([bytes], { type: "image/png" }) })]);
    }
    if (url) await shell.openExternal(url);
  });
  handleFromApp("feedback-screenshot", async (event) => {
    const image = await event.sender.capturePage();
    if (image.isEmpty()) throw new Error("The window screenshot was empty.");
    return image.toDataURL();
  });
  handleFromApp("capture", async (event, what: "drag" | "reveal" | "open" | "trash", at: string) => {
    const file = captureFile(at);
    if (!file) throw new Error("This file is no longer here");
    if (what === "reveal") return shell.showItemInFolder(file);
    if (what === "trash") return shell.trashItem(file);
    if (what === "open") {
      const failed = await shell.openPath(file);
      if (failed) throw new Error(failed);
      return;
    }
    // Dragged out to Finder, Mail or a chat, with the picture itself, or the system's icon for a video, under the pointer.
    const picture = file.endsWith(".png") ? nativeImage.createFromPath(file) : null;
    const icon = picture && !picture.isEmpty() ? picture.resize({ height: 96 }) : await app.getFileIcon(file);
    event.sender.startDrag({ file, icon });
  });
}
