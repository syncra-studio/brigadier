// A checkout's files as both apps' Files show them [D1002]: the listing Rust sends (git's), and the tree it makes, a
// folder chat's repos each one folder however deep [D776]. Data and its rules only; each app draws its own.
import type { Frame } from "./client";
import type { Runner } from "./session/run";
import { store } from "./store";

/** How a changed file differs from git's last commit. */
export type FileStatus = "modified" | "added" | "deleted" | "renamed" | "copied" | "typeChanged" | "untracked" | "conflicted";

/** A checkout's files as git lists them, capped; what it ignores ("dist/" a folder) is listed apart. */
export type FileList = { files: string[]; truncated: boolean; ignored: string[]; /** A folder chat's repos, its top folders, each one's files under its name: only those asked for are read [D776]. */ repos?: string[] };

/** Change marks, worked out in Rust: each changed file's status, and each folder's most severe one. */
export type ChangeMarks = { files: Record<string, FileStatus>; folders: Record<string, FileStatus> };

/** One entry of an ignored folder, read from disk when it's opened. */
export type FolderEntry = { name: string; folder: boolean };

/** Files' own words, as the desktop's tree says them. */
export const FILES_WORDS = {
  filter: "Filter files…",
  none: "No files",
  noMatch: "No matching files",
  couldntList: (error: string) => `Couldn't list the files: ${error}`,
  truncated: (n: number) => `Only the first ${n.toLocaleString()} files are listed. Search to find the others.`,
};

/** The computer's own files, as the phone's Files names them: macOS's word unless it's another computer. */
export const thisMac = (mac = true) => (mac ? "This Mac" : "This computer");
/** The paired computer in the phone's sentences ("on your Mac"): macOS's word unless it's another computer. */
export const macWord = (mac = true) => (mac ? "Mac" : "computer");
/** The system's file manager by Node's `platform`, as "Reveal in …" names it. */
export const fileManager = (platform?: string) => (platform === "win32" ? "File Explorer" : platform === "linux" ? "file manager" : "Finder");

/** A Windows path: a drive letter and a slash either way, or a share's "\\" (a slash either way after the first). */
const windows = (path: string) => /^([A-Za-z]:[\\/]|\\[\\/])/.test(path);
/** An absolute path as the computer takes one: "/" first, or a Windows one. */
export const absolute = (path: string) => path.startsWith("/") || windows(path);

// A Windows path divides at "\\" too; elsewhere it's a name's own character.
const cut = (path: string) => (windows(path) ? Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) : path.lastIndexOf("/"));
export const baseName = (path: string) => path.slice(cut(path) + 1);
export const dirName = (path: string) => path.slice(0, Math.max(0, cut(path)));

/** A file the image viewer shows rather than the code view, by its name, as Rust's own `is_image`. */
export const IMAGE_FILE = /\.(png|jpe?g|gif|webp)$/i;
/** A picture a viewer draws in place of its bytes: an image, or an SVG. */
export const PICTURE = /\.(png|jpe?g|gif|webp|svg)$/i;
export const VIDEO_FILE = /\.(mp4|mov|webm)$/i;
export const SOUND_FILE = /\.(mp3|m4a|aac|wav|ogg|oga|opus|flac)$/i;
export const TABLE_FILE = /\.(csv|tsv)$/i;
export const PAGE_FILE = /\.html?$/i;

const KINDS: Record<string, string> = {
  doc: "Word document", docx: "Word document", xls: "Excel spreadsheet", xlsx: "Excel spreadsheet", ppt: "PowerPoint presentation", pptx: "PowerPoint presentation",
  pages: "Pages document", key: "Keynote presentation", numbers: "Numbers spreadsheet", rtf: "Rich text document", rtfd: "Rich text document",
  odt: "Text document", ods: "Spreadsheet", odp: "Presentation", pdf: "PDF", epub: "Book",
  zip: "Zip archive", gz: "Archive", tgz: "Archive", tar: "Archive", "7z": "Archive", rar: "Archive", dmg: "Disk image",
  ttf: "Font", otf: "Font", woff: "Font", woff2: "Font", sqlite: "Database", db: "Database",
};
/** What a file is, by its name, in plain words: "Word document", "MP3 sound", "PSD file". */
export function fileKind(name: string): string {
  const base = baseName(name);
  const ext = base.lastIndexOf(".") > 0 ? base.slice(base.lastIndexOf(".") + 1) : "";
  if (!ext) return "File";
  const known = Object.entries(KINDS).find(([each]) => each === ext.toLowerCase())?.[1];
  const sort = SOUND_FILE.test(name) ? "sound" : VIDEO_FILE.test(name) ? "video" : PICTURE.test(name) ? "picture" : "file";
  return known ?? `${ext.toUpperCase()} ${sort}`;
}

export function formatBytes(bytes: number): string {
  const MB = 1024 * 1024;
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < MB) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * MB) return `${(bytes / MB).toFixed(1)} MB`;
  return `${(bytes / (1024 * MB)).toFixed(1)} GB`;
}

/** What an open file's view says when it has nothing of its own to show, in both apps. */
export const FILE_WORDS = {
  opening: "Opening file…",
  gone: "This file isn't there anymore",
  goneDetail: "It was moved, renamed or deleted.",
  failed: "This file couldn't be opened",
  empty: "This file is empty",
  noPreview: "No preview for this kind of file",
  cantPlay: "This file can't be played here",
  cantShow: "This picture can't be shown here",
  again: "Try again",
  ask: "Ask about this file",
};

/** The image a step read (Claude's Read, Codex's image_view): its path, drawn in its row, as its CLI gives the model only the picture [D140]. */
export const readImage = (kind: string | undefined, input: string) => (kind === "read" && IMAGE_FILE.test(input.trim()) ? input.trim() : undefined);

export type Folder = { folders: Map<string, Folder>; files: string[]; ignored: boolean };
export type Tree = { root: Folder; ignoredFiles: ReadonlySet<string>; /** A folder chat's: its repos top, in Rust's order. */ repos: boolean };

/** `path`'s folder; a folder chat's repo is one folder however deep, its whole name a top row [D776]. */
export function folderIn(root: Folder, path: string, repos: readonly string[] = []): Folder {
  let folder = root;
  const repo = repos.find((each) => path === each || path.startsWith(`${each}/`));
  const parts = repo ? [repo, ...path.slice(repo.length + 1).split("/").filter(Boolean)] : path.split("/");
  for (const part of parts) {
    let next = folder.folders.get(part);
    if (!next) folder.folders.set(part, (next = { folders: new Map(), files: [], ignored: false }));
    folder = next;
  }
  return folder;
}

/** The tree of the listed files, the ones deleted from the index too, and what the opened ignored folders hold. */
export function buildTree(list: FileList, marks: ChangeMarks, loaded: Readonly<Record<string, FolderEntry[]>>): Tree {
  const root: Folder = { folders: new Map(), files: [], ignored: false };
  const folderAt = (path: string) => folderIn(root, path, list.repos);
  const listed = new Set(list.files);
  const add = (path: string) => {
    const slash = path.lastIndexOf("/");
    (slash < 0 ? root : folderAt(path.slice(0, slash))).files.push(path);
  };
  for (const repo of list.repos ?? []) folderAt(repo);
  for (const path of list.files) add(path);
  for (const [path, status] of Object.entries(marks.files)) if (status === "deleted" && !listed.has(path)) add(path);
  const ignoredFiles = new Set<string>();
  for (const entry of list.ignored) {
    if (entry.endsWith("/")) folderAt(entry.slice(0, -1)).ignored = true;
    else {
      ignoredFiles.add(entry);
      add(entry);
    }
  }
  // In order, so a folder is there before what it holds. (`sort`: the iPhone's Hermes has no `toSorted`.)
  for (const [path, entries] of Object.entries(loaded).sort(([a], [b]) => a.length - b.length)) {
    const node = folderAt(path);
    for (const entry of entries) {
      const child = `${path}/${entry.name}`;
      if (entry.folder) folderAt(child).ignored = true;
      else if (!node.files.includes(child)) {
        ignoredFiles.add(child);
        node.files.push(child);
      }
    }
  }
  return { root, ignoredFiles, repos: Boolean(list.repos) };
}

/** A composer's file: stored by Rust under its session's folder, settled by its id, failed with why [D127, D487]. */
export type Attached = { id: string; name: string; mime: string; state: "uploading" | "ready" | "failed"; error?: string };
export type OwnerFiles<T extends Attached> = { all: ReadonlyMap<string, T>; tiles: string[] };

/**
 * Each composer's files, for both apps: every one of its `owner`'s (`all`), and a draft's tiles, which go with its next
 * message. A draft is the owner itself unless named. Each app reads the bytes and draws; how a file settles is here.
 */
export function attachState<T extends Attached>() {
  const owners = store<ReadonlyMap<string, OwnerFiles<T>>>(new Map());
  const none: OwnerFiles<T> = { all: new Map(), tiles: [] };
  const of = (owner: string) => owners.get().get(owner) ?? none;
  const change = (owner: string, next: (files: OwnerFiles<T>) => OwnerFiles<T>) => owners.set(new Map(owners.get()).set(owner, next(of(owner))));
  const set = (owner: string, file: T) => change(owner, (files) => ({ ...files, all: new Map(files.all).set(file.id, file) }));
  const add = (draft: string, ids: readonly string[]) => change(draft, (files) => ({ ...files, tiles: [...new Set([...files.tiles, ...ids])] }));
  const drop = (draft: string, ids: readonly string[]) => change(draft, (files) => ({ ...files, tiles: files.tiles.filter((each) => !ids.includes(each)) }));
  /** Tiles back (a draft read, a message given back), anything added meanwhile kept after them. */
  const restore = (draft: string, ids: readonly string[]) => change(draft, (files) => ({ ...files, tiles: [...new Set([...ids, ...files.tiles])] }));
  // Each file's store till its tile says how it went, and each owner's files in the order they were attached.
  const storing = new Map<string, Promise<unknown>>();
  const admitted = new Map<string, string[]>();
  const settled = async (ids: readonly string[]) => void (await Promise.allSettled(ids.map((id) => storing.get(id))));
  const track = (id: string, job: Promise<unknown>) => {
    storing.set(id, job);
    const done = () => void storing.delete(id);
    job.then(done, done);
  };
  /**
   * Stores file `id` through `put` (Rust's `attach add`, told the message's other files, so it holds it to 20 [D2022,
   * D487]): Rust's answer, or null once it was taken out. `inText`: a chip among the words, not a tile; `inField`: those there now.
   */
  async function admit(run: Runner, owner: string, id: string, put: (others: string[]) => Promise<Frame>, { draft = owner, inText = false, inField = () => [] }: { draft?: string; inText?: boolean; inField?: () => string[] } = {}): Promise<Frame | null> {
    const order = (admitted.get(owner) ?? []).concat(id);
    admitted.set(owner, order);
    // Those taken in, or on their way and attached before this one: a wait is only ever on earlier files.
    const earlier = (each: string) => order.indexOf(each) > -1 && order.indexOf(each) < order.indexOf(id);
    const state = (each: string) => of(owner).all.get(each)?.state;
    const counted = () => [...new Set([...of(draft).tiles, ...inField()])].filter((each) => each !== id && (state(each) === "ready" || (state(each) === "uploading" && earlier(each))));
    try {
      let others = counted();
      let reply = await put(others);
      // Refused for room: once the files it counted have settled it counts again and asks again if that changed, so one
      // that failed or was taken out, even before the reply came, doesn't keep its place; a tile taken out isn't stored.
      while (reply.full) {
        await settled(others);
        if (!inText && !of(draft).tiles.includes(id)) return null;
        const now = counted();
        if (now.length === others.length && now.every((each) => others.includes(each))) break;
        others = now;
        reply = await put(others);
      }
      if (reply.ok || reply.offline || !["closed", "timeout", "disconnected"].includes(reply.error)) return reply;
      // Sent, and the answer was lost: Rust's folder says whether it's there.
      const { files } = await run(["attach", owner, "list"]);
      return files?.some((each: { id: string }) => each.id === id) ? { ok: true } : reply;
    } catch {
      return { ok: false, error: "Couldn't read this file" };
    }
  }
  /** Taken out at once; Rust lets it go once its store is in, so an add never lands after the remove. */
  const remove = (run: Runner, owner: string, id: string, draft = owner) => {
    drop(draft, [id]);
    void settled([id]).then(() => run(["attach", owner, "remove", id]));
  };
  /** Once these files' stores are in: whether none failed. */
  const flush = async (owner: string, ids: readonly string[]) => {
    await settled(ids);
    return ids.every((id) => of(owner).all.get(id)?.state !== "failed");
  };
  return { owners, of, change, set, add, drop, restore, track, admit, remove, flush };
}
