// What the phone keeps of each computer on the device, so screens paint at once and the live reply then replaces
// it whole [D98, D108]: one file per computer and kind under Paths.cache (iOS may purge it; the computer holds the
// truth), under the shared PROTO, so a build that changed the shape starts clean. In memory after the first read.
import { AppState } from "react-native";
import { Directory, File, Paths } from "expo-file-system";
import { PROTO } from "../../app/shared/proto";
import type { Session } from "../../app/shared/thread";
import { macNow } from "./link";

const top = new Directory(Paths.cache, "brigadier");
const root = new Directory(top, String(PROTO));
const dirOf = (pk: string) => new Directory(root, encodeURIComponent(pk));
const fileOf = (pk: string, key: string) => new File(dirOf(pk), `${encodeURIComponent(key)}.json`);
const idOf = (pk: string, key: string) => `${pk}\n${key}`;

const memory = new Map<string, unknown>();
const missing = new Set<string>();
const reads = new Map<string, Promise<unknown>>();
const dirty = new Map<string, [pk: string, key: string]>();
let timer: ReturnType<typeof setTimeout> | undefined;
let idle: number | undefined;

/** Whether computer `pk`'s `key` is kept on device (in memory or on disk) without synchronously parsing JSON. */
export function hasCached(pk: string, key: string): boolean {
  const id = idOf(pk, key);
  if (memory.has(id)) return memory.get(id) !== null;
  if (missing.has(id)) return false;
  try {
    const ok = fileOf(pk, key).exists;
    if (!ok) missing.add(id);
    return ok;
  } catch {
    return false;
  }
}

/** A large entry is read off the UI thread. A newer write, eviction or unpair always wins. */
export function restore<T>(pk: string, key: string): T | null | Promise<T | null> {
  const id = idOf(pk, key);
  if (memory.has(id)) return memory.get(id) as T | null;
  if (!hasCached(pk, key)) return null;
  const pending = reads.get(id);
  if (pending) return pending as Promise<T | null>;
  const read = fileOf(pk, key).text().then((text) => {
    if (memory.has(id)) return memory.get(id) as T | null;
    if (reads.get(id) !== read) return null;
    const value = JSON.parse(text) as T;
    memory.set(id, value);
    return value;
  }).catch(() => null).finally(() => {
    if (reads.get(id) === read) reads.delete(id);
  });
  reads.set(id, read);
  return read;
}

/** Computer `pk`'s last kept `key`, or null: a sync read, from memory after the first. */
export function cached<T>(pk: string, key: string): T | null {
  const id = idOf(pk, key);
  if (!memory.has(id)) {
    let value: unknown = null;
    try {
      const file = fileOf(pk, key);
      if (file.exists) value = JSON.parse(file.textSync());
    } catch (e) {
      console.warn("cache read:", e);
    }
    memory.set(id, value);
  }
  return memory.get(id) as T | null;
}

/** Keeps `value` as computer `pk`'s `key`: in memory at once, on file asynchronously after `delay` ms or sync when leaving. */
export function keep(pk: string, key: string, value: unknown, delay = 500) {
  if (!pk) return;
  const id = idOf(pk, key);
  missing.delete(id);
  memory.set(id, value);
  dirty.set(id, [pk, key]);
  if (key.startsWith(THREAD)) opened(pk, key);
  clearTimeout(timer);
  if (idle !== undefined) cancelIdleCallback(idle);
  timer = setTimeout(() => { idle = requestIdleCallback(() => flush(false), { timeout: 1500 }); }, delay);
}

/** What else keeps a computer's things on the device (lists/logos.ts), told when it is forgotten. */
export const onForget = new Set<(pk: string) => void>();

/** Computer `pk` forgotten or refusing this phone: nothing of it stays on the device. */
export function forgetCache(pk: string) {
  for (const forget of onForget) forget(pk);
  const prefix = idOf(pk, "");
  for (const id of reads.keys()) if (id.startsWith(prefix)) reads.delete(id);
  for (const id of [...memory.keys()]) if (id.startsWith(prefix)) (memory.delete(id), dirty.delete(id));
  for (const id of [...missing]) if (id.startsWith(prefix)) missing.delete(id);
  try {
    if (dirOf(pk).exists) dirOf(pk).delete();
  } catch (e) {
    console.warn("cache forget:", e);
  }
}

let cleaned = false;
function writeEntry(pk: string, key: string, sync: boolean) {
  if (!cleaned && top.exists) for (const each of top.list()) each.name !== String(PROTO) && each.delete();
  cleaned = true;
  if (!dirOf(pk).exists) dirOf(pk).create({ intermediates: true });
  const value = memory.get(idOf(pk, key));
  const text = JSON.stringify(key.startsWith(THREAD) && value ? threadTail(value as Session) : value ?? null);
  const file = fileOf(pk, key);
  if (sync) file.writeSync(text);
  else void Promise.resolve().then(() => file.write(text)).catch((e) => console.warn("cache write:", e));
  return text.length;
}
function flush(sync: boolean) {
  clearTimeout(timer);
  if (idle !== undefined) cancelIdleCallback(idle);
  idle = undefined;
  const now = [...dirty.values()];
  dirty.clear();
  for (const [pk, key] of now) {
    try {
      const bytes = writeEntry(pk, key, sync);
      if (key.startsWith(THREAD)) sized(pk, key, bytes);
    } catch (e) {
      console.warn("cache write:", e);
    }
  }
  // `sized()` above marks `threads` dirty; persist updated LRU sizes/evictions in the same pass.
  if (dirty.size > 0) {
    const indexes = [...dirty.values()];
    dirty.clear();
    for (const [pk, key] of indexes) {
      try {
        writeEntry(pk, key, sync);
      } catch (e) {
        console.warn("cache write:", e);
      }
    }
  }
}
AppState.addEventListener("change", (state) => state === "background" && flush(true));

// Threads, the newest 10 per computer and 20 MB at most, the least recently kept going first; their index, threads.json.
const THREAD = "thread:";
const TRIM = 200;

/** Release old pages only on leaving. A streamed word costs no scan of the thread. */
export function trimThread(pk: string, session: string) {
  const id = idOf(pk, THREAD + session);
  const value = memory.get(id) as Session | undefined;
  if (value && value.items.length > TRIM) memory.set(id, threadTail(value));
}

/** A reader's place may need older pages in memory. Disk only needs a tail and its matching turns. */
function threadTail(session: Session) {
  if (session.items.length <= TRIM) return { ...session, subagents: undefined };
  const items = session.items.slice(-TRIM);
  const ids = new Set(items.map((item) => item.turnId));
  const first = session.turns.findIndex((turn) => ids.has(turn.id));
  const turns = session.turns.slice(first < 0 ? -1 : first);
  const kept = new Set(turns.map((turn) => turn.id));
  // The trimmed rows are no longer the watch's snapshot. Refresh just the newest page when reopened.
  return { ...session, cursor: undefined, items, turns, work: session.work?.filter((w) => kept.has(w.turnId)),
    before: items[0]!.n ?? session.before, subagents: undefined };
}
const MAX_THREADS = 10;
const MAX_BYTES = 20 * 1024 * 1024;
type Index = { key: string; bytes: number }[];
const indexOf = (pk: string) => cached<Index>(pk, "threads") ?? [];
function opened(pk: string, key: string) {
  const was = indexOf(pk);
  if (was[0]?.key === key) return;
  trim(pk, [was.find((each) => each.key === key) ?? { key, bytes: 0 }, ...was.filter((each) => each.key !== key)]);
}
function sized(pk: string, key: string, bytes: number) {
  trim(pk, indexOf(pk).map((each) => (each.key === key ? { key, bytes } : each)));
}
function trim(pk: string, index: Index) {
  let total = 0;
  const left = index.filter((each, i) => ((total += each.bytes) <= MAX_BYTES && i < MAX_THREADS) || i === 0);
  for (const gone of index.filter((each) => !left.includes(each))) {
    reads.delete(idOf(pk, gone.key));
    memory.delete(idOf(pk, gone.key));
    dirty.delete(idOf(pk, gone.key));
    try {
      fileOf(pk, gone.key).exists && fileOf(pk, gone.key).delete();
    } catch {}
  }
  // The index is itself a kept key, written with the threads.
  memory.set(idOf(pk, "threads"), left);
  dirty.set(idOf(pk, "threads"), [pk, "threads"]);
}

// Freshness [B5, D98]: each read or change of a computer's `key` takes a number as it is asked, so an older reply landing
// after a newer one (or after a change) never replaces it, and none asked under another computer is shown.
let asked = 0;
const shown = new Map<string, number>();
/** Stamp when asking; the check, called with the reply, says whether it may be shown and kept. */
export function readOrder(pk: string, key: string, focusedOnly = true) {
  const n = ++asked;
  const id = idOf(pk, key);
  return () => {
    if ((focusedOnly && macNow() !== pk) || n < (shown.get(id) ?? 0)) return false;
    shown.set(id, n);
    return true;
  };
}
