// Disk-backed LRU cache for thread & mockup images: writes raw bytes directly to Paths.cache/brigadier-images/
// (zero base64 re-encoding, zero multi-MB JS heap strings, instant hits across cold launches).
import { Directory, File, Paths } from "expo-file-system";
import { ask, fromBase64, macNow } from "../link";

const cacheDir = new Directory(Paths.cache, "brigadier-images");
const MAX_FILES = 250;

const inflight = new Map<string, Promise<string | null>>();
const resolved = new Map<string, string>();

const keyOf = (owner: string, attachment: string, rev = "", sentRaster = false) =>
  `${macNow()}\n${owner}\n${attachment}\n${rev}\n${sentRaster}`;

function hashKey(key: string): string {
  // FNV-1a 64-bit split into two 32-bit hex halves for collision-free flat filenames.
  let h1 = 2166136261;
  let h2 = 16777619;
  for (let i = 0; i < key.length; i++) {
    const c = key.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 16777619) >>> 0;
    h2 = Math.imul(h2 ^ (c + i), 2246822507) >>> 0;
  }
  return `${h1.toString(16).padStart(8, "0")}${h2.toString(16).padStart(8, "0")}`;
}

function extOf(mime: string): string {
  const raw = mime.split("/")[1]?.split(";")[0]?.toLowerCase() ?? "png";
  return raw === "jpeg" ? "jpg" : raw.replace(/[^a-z0-9]/g, "") || "png";
}

function ensureDir() {
  if (!cacheDir.exists) cacheDir.create({ intermediates: true });
}

let sweeping = false;
function sweepSoon() {
  if (sweeping) return;
  sweeping = true;
  setTimeout(() => {
    sweeping = false;
    try {
      if (!cacheDir.exists) return;
      const entries = cacheDir.list().filter((item): item is File => item instanceof File);
      if (entries.length <= MAX_FILES) return;
      entries.sort((a, b) => (a.modificationTime ?? 0) - (b.modificationTime ?? 0));
      for (const old of entries.slice(0, entries.length - MAX_FILES)) {
        try {
          old.delete();
        } catch {}
      }
    } catch {}
  }, 4000);
}

function diskFile(key: string, mime: string): File {
  return new File(cacheDir, `${hashKey(key)}.${extOf(mime)}`);
}

/** Synchronously checks the memory and disk cache for a ready `file://` URI so cached images paint on frame 1 with zero spinner flash. */
export function peekImageUri(owner: string, attachment: string, mime = "image/png", rev = "", sentRaster = false): string | null {
  const key = keyOf(owner, attachment, rev, sentRaster);
  const hit = resolved.get(key);
  if (hit) return hit;
  if (!sentRaster) {
    try {
      const f = diskFile(key, mime);
      if (f.exists && (f.size ?? 0) > 0) {
        resolved.set(key, f.uri);
        return f.uri;
      }
    } catch {}
  }
  return null;
}

/** Fetches and caches an image on disk, returning a native `file://` URI (or null on failure). */
export function imageUri(owner: string, attachment: string, mime = "image/png", rev = "", sentRaster = false): Promise<string | null> {
  const key = keyOf(owner, attachment, rev, sentRaster);
  const hit = resolved.get(key);
  if (hit) return Promise.resolve(hit);
  const going = inflight.get(key);
  if (going) return going;

  // Check disk cache synchronously before hitting the network.
  if (!sentRaster) {
    try {
      const f = diskFile(key, mime);
      if (f.exists && (f.size ?? 0) > 0) {
        resolved.set(key, f.uri);
        return Promise.resolve(f.uri);
      }
    } catch {}
  }

  const task = (async (): Promise<string | null> => {
    const pieces: Uint8Array[] = [];
    let offset = 0;
    let mediaType = mime;
    for (;;) {
      const reply = await ask({ op: "attachment", owner, attachment, offset, ...(sentRaster ? { sentRaster } : {}) });
      if (reply.error === "busy") {
        await new Promise((wake) => setTimeout(wake, 1500));
        continue;
      }
      if (!reply.ok) return null;
      if (sentRaster && offset === 0) {
        const ext = /\.(png|jpe?g|gif|webp)$/i.exec(reply.name)?.[1]?.toLowerCase();
        if (!ext) return null;
        mediaType = `image/${ext === "jpg" ? "jpeg" : ext}`;
      }
      const piece = fromBase64(reply.data);
      pieces.push(piece);
      offset += piece.length;
      if (reply.done || piece.length === 0) break;
    }
    const all = new Uint8Array(offset);
    let at = 0;
    for (const piece of pieces) {
      all.set(piece, at);
      at += piece.length;
    }
    ensureDir();
    const out = diskFile(key, mediaType);
    out.create({ overwrite: true });
    await out.write(all);
    resolved.set(key, out.uri);
    sweepSoon();
    return out.uri;
  })()
    .catch(() => null)
    .finally(() => {
      inflight.delete(key);
    });

  inflight.set(key, task);
  return task;
}

/** Evicts an image from memory and disk so the next read fetches fresh bytes. */
export function forgetImage(owner: string, attachment: string, rev = "", sentRaster = false) {
  const key = keyOf(owner, attachment, rev, sentRaster);
  const uri = resolved.get(key);
  resolved.delete(key);
  inflight.delete(key);
  if (uri?.startsWith(cacheDir.uri)) {
    try {
      const f = new File(uri);
      if (f.exists) f.delete();
    } catch {}
  }
}

/** Registers a local image URI (e.g. a picked photo) immediately so thumbnails paint before upload finishes. */
export function keepImage(owner: string, attachment: string, uri: string) {
  const key = keyOf(owner, attachment);
  resolved.set(key, uri);
}

/** Runs `use` with a `File` for `uri`: passes existing `file://` URIs straight through, or writes a temporary copy for `data:` URIs. */
export async function asFile(uri: string, use: (file: File) => Promise<unknown>, name?: string) {
  if (uri.startsWith("file://")) {
    const existing = new File(uri);
    if (!name) {
      await use(existing);
      return;
    }
    const copy = new File(Paths.cache, name);
    try {
      existing.copy(copy);
      await use(copy);
    } finally {
      try {
        if (copy.exists) copy.delete();
      } catch {}
    }
    return;
  }
  const ext = /^data:image\/([a-z0-9.+-]+);/i.exec(uri)?.[1]?.replace("jpeg", "jpg").replace(/[^a-z0-9]/gi, "") || "png";
  const file = new File(Paths.cache, name ?? `image-${Date.now()}.${ext}`);
  try {
    file.create({ overwrite: true });
    await file.write(uri.slice(uri.indexOf(",") + 1), { encoding: "base64" });
    await use(file);
  } finally {
    try {
      if (file.exists) file.delete();
    } catch {}
  }
}

/** Reads a cached `file://` or `data:` image URI as raw base64 (for iOS Clipboard.setImageAsync). */
export async function imageBase64(uri: string): Promise<string> {
  if (uri.startsWith("data:")) return uri.slice(uri.indexOf(",") + 1);
  return new File(uri).base64();
}
