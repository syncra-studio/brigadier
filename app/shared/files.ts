// A checkout's files as both apps' Files show them [D1002]: the listing Rust sends (git's), and the tree it makes, a
// folder chat's repos each one folder however deep [D776]. Data and its rules only; each app draws its own.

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
