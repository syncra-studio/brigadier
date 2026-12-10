// Safe, cached asset path resolvers for the `app://` protocol handler and Save As dialog.
import { readFileSync, realpathSync, statSync } from "node:fs";
import { access, readdir, realpath } from "node:fs/promises";
import path from "node:path";

/** A plain name: a session's or an attachment's id, so a path can't climb out of its folder. */
export const PLAIN = /^[A-Za-z0-9_][A-Za-z0-9_-]{0,127}$/;

/**
 * An attachment's file, by `/attachment/<home|session id>/<attachment id>`: only from Home's draft folder or that
 * session's own `attachments/`, `draft-attachments/`, `viewed/` and `peeked/` [D127, D290].
 */
export async function attachmentFile(dataDir: string, pathname: string): Promise<string | null> {
  const [, kind, owner, id] = pathname.split("/");
  if (kind !== "attachment" || !PLAIN.test(owner ?? "") || !PLAIN.test(id ?? "")) return null;
  const folders =
    owner === "home"
      ? [path.join(dataDir, "home-draft-attachments")]
      : ["attachments", "draft-attachments", "viewed", "peeked"].map((name) => path.join(dataDir, "sessions", owner, name));
  for (const folder of folders) {
    try {
      const [name] = await readdir(path.join(folder, id));
      if (name) return path.join(folder, id, name);
    } catch {
      // Not in this one.
    }
  }
  return null;
}

/** A generated widget may display only a raster file already sent in its session. */
export async function sentRaster(dataDir: string, pathname: string): Promise<string | null> {
  const [, kind, owner = "", id = "", extra] = pathname.split("/");
  if (kind !== "a2ui-image" || extra !== undefined || !PLAIN.test(owner) || !PLAIN.test(id)) return null;
  try {
    const folder = path.join(await realpath(dataDir), "sessions", owner, "attachments", id);
    const [entry] = await readdir(folder, { withFileTypes: true });
    if (!entry?.isFile() || !/\.(png|jpe?g|gif|webp)$/i.test(entry.name)) return null;
    const file = path.join(folder, entry.name);
    return (await realpath(file)) === file ? file : null;
  } catch {
    return null;
  }
}

const MAX_NOTE_IMAGE_FOLDERS = 500;
const noteImageFolders = new Map<string, string>();
function cacheNoteImageFolder(note: string, folder: string): void {
  noteImageFolders.delete(note);
  noteImageFolders.set(note, folder);
  while (noteImageFolders.size > MAX_NOTE_IMAGE_FOLDERS) {
    const oldest = noteImageFolders.keys().next().value;
    if (oldest !== undefined) noteImageFolders.delete(oldest);
  }
}
/**
 * A note's image, by `/note-image/<note>/<name>`: only from that note's own `<note>.images/`, in whichever notes folder
 * holds it, as Rust finds a note; never through a link.
 */
export async function noteImage(dataDir: string, pathname: string): Promise<string | null> {
  const [, kind, note = "", escaped = ""] = pathname.split("/");
  if (kind !== "note-image" || !PLAIN.test(note)) return null;
  let name: string;
  try {
    name = decodeURIComponent(escaped);
  } catch {
    return null;
  }
  if (name.startsWith(".") || /[/\\\0]/.test(name) || !/\.(png|jpe?g|gif|webp)$/i.test(name)) return null;
  const check = async (notes: string): Promise<string | null> => {
    const file = path.join(notes, `${note}.images`, name);
    try {
      await access(file);
      const [realFile, realNotes] = await Promise.all([realpath(file), realpath(notes)]);
      return realFile === path.join(realNotes, `${note}.images`, name) ? file : null;
    } catch {
      return null;
    }
  };
  const cached = noteImageFolders.get(note);
  if (cached) {
    const hit = await check(cached);
    if (hit) {
      cacheNoteImageFolder(note, cached);
      return hit;
    }
    noteImageFolders.delete(note);
  }
  const under = async (parent: string) => {
    try {
      return (await readdir(path.join(dataDir, parent))).map((id) => path.join(dataDir, parent, id, "notes"));
    } catch {
      return [];
    }
  };
  const roots = [...(await under("projects")), path.join(dataDir, "notes"), path.join(dataDir, "home-notes"), ...(await under("sessions"))];
  for (const notes of roots) {
    const hit = await check(notes);
    if (hit) {
      cacheNoteImageFolder(note, notes);
      return hit;
    }
  }
  return null;
}

let projectsCache: { file: string; mtime: number; folders: Map<string, string> } = { file: "", mtime: -1, folders: new Map() };
/**
 * A project's logo as Rust found it (projects/icon.rs), by `/project-icon/<project id>?at=<its path from the folder>`:
 * the folder from projects.json, never from the page, and only an image inside it.
 */
export function projectLogo(dataDir: string, url: URL): string | null {
  const id = url.pathname.split("/")[2] ?? "";
  const at = url.searchParams.get("at") ?? "";
  if (!PLAIN.test(id) || !/\.(png|webp|ico|svg)$/i.test(at)) return null;
  try {
    const filePath = path.join(dataDir, "projects.json");
    const mtime = statSync(filePath).mtimeMs;
    if (filePath !== projectsCache.file || mtime !== projectsCache.mtime) {
      const projects: { id: string; folder: string }[] = JSON.parse(readFileSync(filePath, "utf8")).projects ?? [];
      const folders = new Map<string, string>();
      for (const project of projects) {
        try {
          folders.set(project.id, realpathSync(project.folder));
        } catch {}
      }
      projectsCache = { file: filePath, mtime, folders };
    }
    const folder = projectsCache.folders.get(id);
    if (!folder) return null;
    const file = realpathSync(path.resolve(folder, at));
    return file.startsWith(folder + path.sep) && /\.(png|webp|ico|svg)$/i.test(file) ? file : null;
  } catch {
    return null;
  }
}
