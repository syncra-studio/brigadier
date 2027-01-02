import { execFile } from "node:child_process";
import { constants, createReadStream, existsSync, statSync } from "node:fs";
import { copyFile, mkdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { pathToFileURL } from "node:url";

import { PLAIN } from "./assets";
import { handleFromApp } from "./browser/appPage";
import { openLink } from "./default-browser";
import { app, BrowserWindow, clipboard, ClipboardItem, dialog, Menu, type MenuItemConstructorOptions, nativeImage, ShareMenu, shell } from "electron";

/*
 * A device's screenshots and recordings, as its Saved banner uses them (app/ui/src/device/capture.tsx).
 * Rust names them as Device Hub does, "<Screenshot|Screen Recording> <device> <dd-MM-yyyy> at <HH.mm.ss>[ <n>].<png|mp4|webm>",
 * in a chat's `simulator` folder or the captures cache (crates/cli/src/sim/control/record/folder.rs), and the banner's Save
 * copies one to the Desktop. The page names one by `/capture/<session id>/<name>`, `/capture/@cache/<name>` or, on the
 * Desktop, `/capture/<name>`; nothing else in those folders can be read, dragged or trashed this way.
 */
const NAME = /^[^./\\\0][^/\\\0]* ((?:\d{4}-\d\d-\d\d|\d\d-\d\d-\d{4}) at \d\d\.\d\d\.\d\d|\d+)( \d+)?\.(png|mp4|mov|webm)$/;

const MIME: Record<string, string> = {
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".svg": "image/svg+xml",
  ".mp4": "video/mp4", ".mov": "video/quicktime", ".webm": "video/webm", ".pdf": "application/pdf",
  ".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".aac": "audio/aac", ".wav": "audio/wav", ".ogg": "audio/ogg", ".oga": "audio/ogg", ".opus": "audio/ogg", ".flac": "audio/flac",
};

/** Serves a capture file with byte-range support so `<video src="...#t=0.1">` seeks and decodes its first frame. */
export function captureResponse(file: string, request: Request): Response {
  void openers(file);
  return ranged(file, request);
}

/** A file served in byte ranges, as `<video>` asks for one: a capture, or a recording a reply plays. */
export function ranged(file: string, request: Request): Response {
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

/** Brigadier's data folder, the captures' folders' home (`serveCaptures`). */
let data = "";
// Rust's home Desktop, not app.getPath("desktop"), so both name the same folder.
const desktop = () => path.join(homedir(), "Desktop");

/** The capture's file, by its `/capture/...` path, if it's still there. */
export function captureFile(pathname: string): string | null {
  const [, kind, ...rest] = pathname.split("/");
  const [where, escaped = ""] = rest.length === 1 ? ["", rest[0]] : rest;
  if (kind !== "capture" || rest.length > 2) return null;
  let name: string;
  try {
    name = decodeURIComponent(escaped);
  } catch {
    return null;
  }
  if (!NAME.test(name)) return null;
  const folder =
    where === ""
      ? desktop()
      : where === "@cache"
        ? data && path.join(data, "sim-records", "captures")
        : data && PLAIN.test(where) && !/^(setup|term)-/.test(where) && path.join(data, "sessions", where, "simulator");
  if (!folder) return null;
  const file = path.join(folder, name);
  return existsSync(file) ? file : null;
}

/** `file` copied onto the Desktop at a free name, as Rust names captures; its `/capture/<name>`. */
async function saveToDesktop(file: string): Promise<string> {
  await mkdir(desktop(), { recursive: true });
  const ext = path.extname(file);
  const base = path.basename(file, ext).replace(/( at \d\d\.\d\d\.\d\d) \d+$/, "$1");
  for (let n = 1; ; n++) {
    const name = n === 1 ? `${base}${ext}` : `${base} ${n}${ext}`;
    try {
      await copyFile(file, path.join(desktop(), name), constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
      return `/capture/${encodeURIComponent(name)}`;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
}

export function serveCaptures(dataDir: string): void {
  data = dataDir;
  handleFromApp("feedback-copy", async (_event, item: { text: string } | { png: string }, url?: string) => {
    if (url && !/^https:\/\/github\.com\/syncra-studio\/brigadier\/issues\//.test(url)) throw new Error("Invalid feedback link.");
    if ("text" in item) clipboard.writeText(item.text);
    else {
      const bytes = Uint8Array.from(Buffer.from(item.png, "base64"));
      await clipboard.write([new ClipboardItem({ "image/png": new Blob([bytes], { type: "image/png" }) })]);
    }
    if (url) await openLink(url);
  });
  handleFromApp("feedback-screenshot", async (event) => {
    const image = await event.sender.capturePage();
    if (image.isEmpty()) throw new Error("The window screenshot was empty.");
    return image.toDataURL();
  });
  handleFromApp("capture", async (event, what: "drag" | "reveal" | "menu" | "copy" | "save" | "failed", at: string, extra?: boolean | string) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    if (what === "failed") return alert(window, "Unable to Save Screen Capture", String(extra ?? SAVE_FAILED));
    const file = captureFile(at);
    if (!file) return alert(window, what === "reveal" ? `Unable to ${SHOW_IN}` : "Unable to Open Screen Capture", "The file is no longer there.").then(() => "close" as const);
    if (what === "reveal") return (shell.showItemInFolder(file), "close" as const);
    if (what === "copy") return copy(file).then(() => "done" as const, () => alert(window, "Unable to Copy Screen Capture", "The screen capture could not be put on the clipboard."));
    if (what === "save") return saveToDesktop(file).then((saved) => ({ saved }), () => alert(window, "Unable to Save Screen Capture", SAVE_FAILED));
    if (what === "menu") return window ? captureMenu(window, file, extra === true) : undefined;
    // Dragged out to Finder, Mail or a chat, with the picture itself, or the system's icon for a video, under the pointer.
    const picture = file.endsWith(".png") ? nativeImage.createFromPath(file) : null;
    const icon = picture && !picture.isEmpty() ? picture.resize({ height: 96 }) : await app.getFileIcon(file);
    event.sender.startDrag({ file, icon });
  });
}

const SAVE_FAILED = "The screen capture could not be saved.";
const MAC = process.platform === "darwin";
const SHOW_IN = `Show in ${MAC ? "Finder" : process.platform === "win32" ? "File Explorer" : "file manager"}`;

/** A Mac alert, as a sheet on the window it's about, with Device Hub's words for what went wrong. */
async function alert(window: BrowserWindow | null, title: string, detail: string): Promise<void> {
  const options = { message: title, detail, buttons: ["OK"] };
  await (window ? dialog.showMessageBox(window, options) : dialog.showMessageBox(options));
}

/** What the banner does after its menu: Send to Chat attaches the file at `send` by its path, and a revealed or trashed capture's banner goes.
 *  Its own Copy and Save are "done" and `saved` (the Desktop copy's `/capture/<name>`), or undefined after the alert. */
type Outcome = { send: string } | "close" | undefined;

/**
 * The banner's right-click menu, the OS's own, with Device Hub's items, order and symbols; Send to Chat beside Copy,
 * Save As… and Share… when the banner is in a chat's Simulators tab. It settles when the menu closes, or once the picked item
 * is done, so the banner stays up until then.
 */
async function captureMenu(window: BrowserWindow, file: string, send: boolean): Promise<Outcome> {
  const apps = await openers(file);
  return new Promise<Outcome>((done) => {
    let picked = false;
    const pick = (act: () => Promise<Outcome> | Outcome) => () => {
      picked = true;
      done(Promise.resolve().then(act));
    };
    const symbol = (name: string) => (MAC ? nativeImage.createMenuSymbol(name) : undefined);
    const failing = (title: string, detail: string, act: () => Promise<unknown> | unknown, after?: Outcome) => async (): Promise<Outcome> => {
      try {
        await act();
        return after;
      } catch {
        await alert(window, title, detail);
      }
    };
    const cannotOpen = (act: () => Promise<unknown>) => failing("Unable to Open Screen Capture", "The screen capture could not be opened.", act);
    const opened = async (failed: Promise<string>) => {
      if (await failed) throw new Error("not opened");
    };
    const [first, ...rest] = apps;
    const withApp = (each: Opener) => ({
      label: each.name,
      icon: each.icon,
      click: pick(cannotOpen(() => new Promise<void>((ok, no) => execFile("/usr/bin/open", ["-a", each.path, file], (error) => (error ? no(error) : ok()))))),
    });
    const items: MenuItemConstructorOptions[] = [
      { label: SHOW_IN, icon: symbol("finder"), click: pick(() => (shell.showItemInFolder(file), "close")) },
      { type: "separator" },
      { label: "Open", icon: symbol("arrow.up.forward.app"), click: pick(cannotOpen(() => opened(shell.openPath(file)))) },
      ...(first
        ? [{ label: "Open With", submenu: [{ ...withApp(first), label: `${first.name} (default)` }, ...(rest.length ? [{ type: "separator" as const }, ...rest.map(withApp)] : [])] }]
        : []),
      { type: "separator" },
      ...(MAC || file.endsWith(".png")
        ? [{ label: "Copy", icon: symbol("doc.on.doc"), click: pick(failing("Unable to Copy Screen Capture", "The screen capture could not be put on the clipboard.", () => copy(file))) }]
        : []),
      ...(send ? [{ label: "Send to Chat", icon: symbol("bubble.left"), click: pick(() => ({ send: file })) }] : []),
      { label: "Save As…", icon: symbol("square.and.arrow.down"), click: pick(failing("Unable to Save Screen Capture", SAVE_FAILED, () => saveAs(window, file))) },
      ...(MAC ? [{ label: "Share…", icon: symbol("square.and.arrow.up"), click: pick(() => share(window, file)) }] : []),
      { type: "separator" },
      { label: MAC ? "Move to Trash" : "Delete", icon: symbol("trash"), click: pick(failing("Unable to Move to Trash", "The screen capture could not be moved to the Trash.", () => shell.trashItem(file), "close")) },
    ];
    Menu.buildFromTemplate(items).popup({ window, callback: () => setTimeout(() => picked || done(undefined), 50) });
  });
}

/** A screenshot goes on the clipboard as the picture; a recording, on the Mac only, as the file. */
async function copy(file: string): Promise<void> {
  if (file.endsWith(".png")) await clipboard.write([new ClipboardItem({ "image/png": new Blob([await readFile(file)], { type: "image/png" }) })]);
  else if (existsSync(file)) await clipboard.write([new ClipboardItem({ 'electron application/osclipboard;format="public.file-url"': new Blob([pathToFileURL(file).href]) })]);
  else throw new Error("gone");
}

export async function saveAs(window: BrowserWindow, file: string): Promise<void> {
  const picked = await dialog.showSaveDialog(window, { defaultPath: path.basename(file) });
  if (!picked.canceled && picked.filePath) await copyFile(file, picked.filePath);
}

/** The Mac's share menu for the file, after the right-click menu has gone. */
function share(window: BrowserWindow, file: string): Promise<Outcome> {
  return new Promise((done) => setTimeout(() => new ShareMenu({ filePaths: [file] }).popup({ window, callback: () => done(undefined) }), 0));
}

type Opener = { name: string; path: string; icon?: Electron.NativeImage };
/** The apps that open a capture's kind, the default first, as Finder's Open With lists them; kept per extension. */
const known = new Map<string, Promise<Opener[]>>();
const LIST_OPENERS = `ObjC.import("AppKit");
function run(argv) {
  const ws = $.NSWorkspace.sharedWorkspace, url = $.NSURL.fileURLWithPath(argv[0]);
  const first = ws.URLForApplicationToOpenURL(url), all = ws.URLsForApplicationsToOpenURL(url), paths = [];
  if (!first.isNil()) paths.push(first.path.js);
  for (let i = 0; i < all.count; i++) paths.push(all.objectAtIndex(i).path.js);
  return JSON.stringify(paths);
}`;

/** Asked for as soon as a capture's thumbnail loads, so its first right-click doesn't wait. */
export function openers(file: string): Promise<Opener[]> {
  const kind = path.extname(file).toLowerCase();
  if (!MAC) return Promise.resolve([]);
  let found = known.get(kind);
  if (!found) {
    found = new Promise<string[]>((ok) =>
      execFile("/usr/bin/osascript", ["-l", "JavaScript", "-e", LIST_OPENERS, file], { timeout: 5000 }, (error, out) => {
        try {
          ok(error ? [] : (JSON.parse(out) as string[]));
        } catch {
          ok([]);
        }
      }),
    ).then(async (paths) => {
      const named = new Map<string, string>();
      for (const each of paths) {
        const name = path.basename(each).replace(/\.app$/, "");
        if (!named.has(name)) named.set(name, each);
      }
      const [first, ...rest] = [...named].map(([name, at]) => ({ name, path: at }));
      const sorted = first ? [first, ...rest.sort((a, b) => a.name.localeCompare(b.name))] : [];
      return Promise.all(sorted.map(async (each) => ({ ...each, icon: await nativeImage.createThumbnailFromPath(each.path, { width: 16, height: 16 }).catch(() => undefined) })));
    });
    known.set(kind, found);
  }
  return found;
}