import { createReadStream, existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";

import { handleFromApp } from "./browser/appPage";
import { app, clipboard, ClipboardItem, nativeImage, shell } from "electron";

/*
 * A device's screenshots and recordings, as its capture thumbnail uses them (app/ui/src/device/capture.tsx, D131).
 * Rust names them "<Screenshot|Screen Recording> <device> <date> at <time>[ <n>].<png|mp4|webm>" on the Desktop;
 * the page names one by `/capture/<name>`, and nothing else on the Desktop can be read, dragged or trashed this way.
 */
const NAME = /^[^./\\\0][^/\\\0]* (\d{4}-\d\d-\d\d at \d\d\.\d\d\.\d\d|\d+)( \d+)?\.(png|mp4|mov|webm)$/;

const MIME: Record<string, string> = { ".png": "image/png", ".mp4": "video/mp4", ".mov": "video/quicktime", ".webm": "video/webm" };

/** Serves a capture file with byte-range support so `<video src="...#t=0.1">` seeks and decodes its first frame. */
export function captureResponse(file: string, request: Request): Response {
  const size = statSync(file).size;
  const type = MIME[path.extname(file).toLowerCase()] ?? "application/octet-stream";
  const range = request.headers.get("range");
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    if (match && (match[1] || match[2])) {
      const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
      const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
      if (start < size && start <= end) {
        const body = Readable.toWeb(createReadStream(file, { start, end })) as ReadableStream;
        return new Response(body, {
          status: 206,
          headers: { "Content-Type": type, "Accept-Ranges": "bytes", "Content-Range": `bytes ${start}-${end}/${size}`, "Content-Length": String(end - start + 1) },
        });
      }
      return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${size}` } });
    }
  }
  const body = Readable.toWeb(createReadStream(file)) as ReadableStream;
  return new Response(body, { status: 200, headers: { "Content-Type": type, "Accept-Ranges": "bytes", "Content-Length": String(size) } });
}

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
