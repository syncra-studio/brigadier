// Disk-backed LRU cache for thread & mockup images: writes raw bytes directly to Paths.cache/brigadier-images/
// (zero base64 re-encoding, zero multi-MB JS heap strings, instant hits across cold launches).
import { Directory, File, Paths } from "expo-file-system";
import type { Frame } from "../../../app/shared/client";
import { linkOf, macNow, ways, type Linked } from "../link";

const cacheDir = new Directory(Paths.cache, "brigadier-images");
const MAX_FILES = 250;

const inflight = new Map<string, Promise<string | null>>();
const resolved = new Map<string, string>();

const keyOf = (owner: string, attachment: string, rev = "", pk = macNow()) =>
  `${pk}\n${owner}\n${attachment}\n${rev}`;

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
          for (const [key, uri] of resolved) if (uri === old.uri) resolved.delete(key);
        } catch {}
      }
    } catch {}
  }, 4000);
}

function diskFile(key: string, mime: string): File {
  return new File(cacheDir, `${hashKey(key)}.${extOf(mime)}`);
}

/** Synchronously checks the memory and disk cache for a ready `file://` URI so cached images paint on frame 1 with zero spinner flash. */
export function peekImageUri(owner: string, attachment: string, mime = "image/png", rev = "", pk = macNow()): string | null {
  const key = keyOf(owner, attachment, rev, pk);
  const hit = resolved.get(key);
  if (hit) return hit;
  try {
    const f = diskFile(key, mime);
    if (f.exists && (f.size ?? 0) > 0) {
      resolved.set(key, f.uri);
      return f.uri;
    }
  } catch {}
  return null;
}

// A screenful of pictures must not queue a screenful of 256 KiB replies ahead of chat.
// Pass the slot on after each piece so a small drawing can pass a large file.
type Slots = { reading: number; queue: (() => void)[] };
const slots = new WeakMap<Linked, Slots>();
async function piece(link: Linked, owner: string, attachment: string, offset: number, stream: number): Promise<Frame> {
  const read = () => link.ask({ op: "attachment", owner, attachment, offset }).catch(() => ({ error: "closed" }));
  if (ways.get()[link.pk]?.via !== "relay") return read();
  const held: Slots = slots.get(link) ?? { reading: 0, queue: [] };
  slots.set(link, held);
  if (held.reading < 2) held.reading++;
  else await new Promise<void>((wake) => held.queue.push(wake));
  try {
    if (link.streamNow() !== stream) return { error: "closed" };
    return await read();
  } finally {
    const next = held.queue.shift();
    if (next) next();
    else held.reading--;
  }
}

let serial = 0;
/** Writes each piece natively. Only a complete file can become a cache hit. */
export function imageUri(owner: string, attachment: string, mime = "image/png", rev = "", pk = macNow()): Promise<string | null> {
  const key = keyOf(owner, attachment, rev, pk);
  const hit = peekImageUri(owner, attachment, mime, rev, pk);
  if (hit) return Promise.resolve(hit);
  const going = inflight.get(key);
  if (going) return going;

  const link = linkOf(pk);
  const temp = new File(Paths.cache, `brigadier-${hashKey(key)}.${++serial}.part`);
  const task: Promise<string | null> = Promise.resolve().then(async () => {
    let offset = 0;
    let size: number | undefined;
    let stream = -1;
    let length = 0;
    let ahead: { offset: number; reply: Promise<Frame> } | undefined;
    for (;;) {
      if (!(await link.ready(30_000)) || inflight.get(key) !== task) return null;
      if (stream !== link.streamNow()) {
        ahead = undefined;
        length = 0;
      }
      // A viewed file may have been replaced under its path while disconnected.
      if (stream !== link.streamNow() && (/^v[0-9a-f]{16}$/.test(attachment) || attachment.includes(".images/"))) {
        offset = 0;
        size = undefined;
      }
      stream = link.streamNow();
      const current: Promise<Frame> = ahead?.offset === offset ? ahead.reply : piece(link, owner, attachment, offset, stream);
      // Learn the piece size from this Mac before overlapping one round trip.
      const after: number = offset + length;
      ahead = length && size && after < size && ways.get()[pk]?.via === "relay"
        ? { offset: after, reply: piece(link, owner, attachment, after, stream) }
        : undefined;
      const reply = await current;
      if (reply.error === "closed" && stream !== link.streamNow()) continue;
      if (reply.error === "busy") {
        length = 0;
        await new Promise((wake) => setTimeout(wake, 1500));
        continue;
      }
      if (!reply.ok || reply.offset !== offset || typeof reply.data !== "string") return null;
      size ??= reply.size;
      if (size !== reply.size || !Number.isSafeInteger(size)) return null;
      ensureDir();
      await temp.write(reply.data, { encoding: "base64", append: offset > 0 });
      const next = temp.size;
      if (reply.done) {
        if (next !== size || inflight.get(key) !== task) return null;
        temp.moveSync(diskFile(key, mime), { overwrite: true });
        resolved.set(key, temp.uri);
        sweepSoon();
        return temp.uri;
      }
      if (next <= offset || !size || next >= size) return null;
      length = next - offset;
      offset = next;
    }
  }).catch(() => null).finally(() => {
    if (inflight.get(key) === task) inflight.delete(key);
    try { if (temp.uri !== resolved.get(key) && temp.exists) temp.delete(); } catch {}
  });

  inflight.set(key, task);
  return task;
}

/** Evicts an image from memory and disk so the next read fetches fresh bytes. */
export function forgetImage(owner: string, attachment: string, rev = "", pk = macNow()) {
  const key = keyOf(owner, attachment, rev, pk);
  resolved.delete(key);
  inflight.delete(key);
  // By its name on disk, whatever its ending: after a restart only the disk knows it.
  const name = `${hashKey(key)}.`;
  try {
    if (!cacheDir.exists) return;
    for (const item of cacheDir.list()) if (item instanceof File && item.name.startsWith(name)) item.delete();
  } catch {}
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
