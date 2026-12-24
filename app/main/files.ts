import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, realpath, rm, stat } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import type { ReadableStream } from "node:stream/web";

import { handleFromApp } from "./browser/appPage";
import { openers, ranged, saveAs } from "./captures";
import { BrowserWindow, nativeImage, shell } from "electron";

/*
 * What an open file's tab asks of the system (app/ui/src/files/system.ts): its sound, video, PDF or picture to play, a
 * picture the system makes of a document, the apps that open it, and an HTML file as a page. Rust says where the file is
 * (`at`); the page only ever names one by what it was given here.
 */

/** A name nobody can guess for each file or folder asked for, and back. */
function names() {
  const byName = new Map<string, string>();
  const byPath = new Map<string, string>();
  return {
    of(at: string): string {
      let name = byPath.get(at);
      if (!name) {
        name = randomBytes(16).toString("hex");
        byPath.set(at, name);
        byName.set(name, at);
      }
      return name;
    },
    at: (name: string) => byName.get(name),
  };
}

const files = names();
const folders = names();

/** An opened file, by its `/file/<name>/…` path, while it's still there. */
export function openedFile(pathname: string): string | null {
  const at = files.at(pathname.split("/")[2] ?? "");
  return at && existsSync(at) ? at : null;
}

/** A picture's longer side, in pixels. */
const LONG = 1024;
/**
 * The picture the system makes of a file: Quick Look's on a Mac, the shell's thumbnail on Windows; none on Linux. A file it
 * can't read gives its app's icon instead, which has clear corners where a page or a slide has none.
 */
async function picture(at: string): Promise<string | null> {
  if (process.platform === "linux") return null;
  const drawn = (width: number, height: number) => nativeImage.createThumbnailFromPath(at, { width, height }).catch(() => null);
  const made = await drawn(LONG, LONG);
  if (!made || made.isEmpty() || made.toBitmap()[3] === 0) return null;
  if (process.platform !== "darwin") return made.toDataURL();
  // On a Mac it's stretched to the size asked for, so it's drawn again in its own shape.
  const { width, height } = await shape(at);
  if (!width || !height) return null;
  const long = LONG / Math.max(width, height);
  return (await drawn(Math.round(width * long), Math.round(height * long)))?.toDataURL() ?? null;
}

/** How wide and tall Quick Look draws a file; only for one it has a picture of, as it hangs on others. */
async function shape(at: string): Promise<{ width: number; height: number }> {
  const dir = await mkdtemp(path.join(tmpdir(), "brigadier-look-"));
  try {
    await new Promise<void>((done) => execFile("/usr/bin/qlmanage", ["-t", "-s", "512", "-o", dir, at], { timeout: 10_000 }, () => done()));
    return nativeImage.createFromPath(path.join(dir, `${path.basename(at)}.png`)).getSize();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".csv": "text/csv; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/plain; charset=utf-8",
  ".xml": "application/xml",
  ".wasm": "application/wasm",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
};

/** The file a page's address names: inside the folder it was opened from, links followed, nothing hidden. */
async function within(folder: string, pathname: string): Promise<string | null> {
  const rel = decodeURIComponent(pathname).slice(1);
  if (rel.includes("\0") || rel.split(/[\\/]/).some((part) => part.startsWith("."))) return null;
  const root = await realpath(folder);
  let file = await realpath(path.join(root, rel));
  if ((await stat(file)).isDirectory()) file = await realpath(path.join(file, "index.html"));
  // Checked again once links are followed: one could lead out, or to a hidden file.
  const from = path.relative(root, file);
  return from.split(path.sep).some((part) => part.startsWith(".")) || path.isAbsolute(from) ? null : file;
}

let pages: Promise<Server> | undefined;
/**
 * Serves each opened HTML file's folder to this computer alone, each at a host of its own nobody can guess, so a page's
 * scripts, styles and pictures load, and no page reads another's folder or the app.
 * shortcut: what a page loads from above its own folder ("../") isn't served, and its address lasts till the app quits; keep
 * the folders and a fixed port if pages must outlive a restart.
 */
function servePages(): Promise<Server> {
  return (pages ??= new Promise((ready, failed) => {
    const server = createServer(async (request, response) => {
      const [, name = ""] = /^([0-9a-f]{32})\.localhost(?::\d+)?$/.exec(request.headers.host ?? "") ?? [];
      const folder = folders.at(name);
      const plain = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" };
      const refuse = (status: number) => response.writeHead(status, plain).end();
      if (!folder) return refuse(403);
      if (request.method !== "GET" && request.method !== "HEAD") return refuse(405);
      try {
        const url = new URL(request.url ?? "/", "http://page.localhost");
        const file = await within(folder, url.pathname);
        if (!file) return refuse(404);
        const { range } = request.headers;
        const served = ranged(file, new Request(url, { headers: range ? { range } : {} }));
        const type = TYPES[path.extname(file).toLowerCase()];
        response.writeHead(served.status, { ...Object.fromEntries(served.headers), ...(type && { "content-type": type }), ...plain });
        const body = served.body && Readable.fromWeb(served.body as ReadableStream);
        if (!body || request.method === "HEAD") {
          body?.destroy();
          return response.end();
        }
        body.on("error", () => response.destroy());
        response.on("close", () => body.destroy());
        body.pipe(response);
      } catch {
        refuse(404);
      }
    });
    server.once("error", (error) => {
      pages = undefined;
      failed(error);
    });
    server.listen(0, "127.0.0.1", () => ready(server));
  }));
}

export function serveFiles(): void {
  handleFromApp("file", async (event, what: "address" | "picture" | "apps" | "open" | "reveal" | "look" | "save" | "page", at: string, app?: string) => {
    if (typeof at !== "string" || !path.isAbsolute(at)) throw new Error("Not a file's path.");
    if (!existsSync(at)) return null;
    if (what === "address") return `/file/${files.of(at)}/${encodeURIComponent(path.basename(at))}`;
    if (what === "picture") return picture(at);
    if (what === "apps") return (await openers(at)).map(({ name, icon }) => ({ name, icon: icon && !icon.isEmpty() ? icon.toDataURL({ scaleFactor: 2 }) : null }));
    if (what === "reveal") return (shell.showItemInFolder(at), true);
    if (what === "save") {
      const window = BrowserWindow.fromWebContents(event.sender);
      return window !== null && saveAs(window, at).then(() => true, () => false);
    }
    if (what === "look") return (BrowserWindow.fromWebContents(event.sender)?.previewFile(at), true);
    if (what === "open") {
      if (app === undefined) return (await shell.openPath(at)) === "";
      const picked = (await openers(at)).find((each) => each.name === app);
      return picked ? new Promise((done) => execFile("/usr/bin/open", ["-a", picked.path, at], (error) => done(!error))) : false;
    }
    const { port } = (await servePages()).address() as AddressInfo;
    return `http://${folders.of(path.dirname(at))}.localhost:${port}/${encodeURIComponent(path.basename(at))}`;
  });
}
