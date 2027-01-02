// The composer's state, one per paired Mac [D58], from the shared session logic wired as the desktop's
// app/ui/src/session/{draft,uncertain,sent}.ts and panel/chips.ts wire it.
import * as Clipboard from "expo-clipboard";
import { File, Paths } from "expo-file-system";
import { uuid } from "expo-modules-core";
import { chipState, type CommentRange } from "../../../app/shared/chips";
import { type Attached, attachState } from "../../../app/shared/files";
import { type Draft, isEmpty, swapWords } from "../../../app/shared/draft";
import { draftState, HOME_DRAFT, MAX_ATTACH_BYTES, PASTE_CHIP_CHARS, TOO_LARGE } from "../../../app/shared/session/draft";
import { modelState } from "../../../app/shared/session/model";
import { inThread, type Pulled as Held } from "../../../app/shared/session/queued";
import type { Runner } from "../../../app/shared/session/run";
import { sendState } from "../../../app/shared/session/sent";
import { sentRows } from "../../../app/shared/session/sent-row";
import { sideState } from "../../../app/shared/session/side";
import { pickState } from "../../../app/shared/session/picks";
import { type Going, uncertainState } from "../../../app/shared/session/uncertain";
import { store } from "../../../app/shared/store";
import type { Session } from "../../../app/shared/thread";
import { cached } from "../cache";
import { runOn } from "../act/act";
import { linkOf, macNow } from "../link";
import { say } from "../lists/actions";
import { computers, thread } from "../mac/mac";
import { prepareImage } from "./image-prep";
import { keepImage } from "../thread/Image";
import { NOT_CONNECTED } from "../powers/powers";

// What the shared logic takes from a browser: an id maker (its store, src/kv.ts).
const g = globalThis as any;
g.crypto ??= {};
g.crypto.randomUUID ??= () => uuid.v4();

export const newId = (): string => crypto.randomUUID();

export function sayProblem(words: string | null | undefined) {
  if (words && words !== NOT_CONNECTED) say(words);
}

/**
 * A message to a worker whose reply was lost (`queued`: through this session's queue, else a steer), with why; or one
 * the Mac refused (`refused`: its words and files, for Edit). `busy`: a Try again or Discard of it under way.
 */
export type ToLost = { cid: string; target: { id: string; name: string }; args: string[]; text: string; queued: boolean; error: string; refused?: { parts: Draft["parts"]; tiles: string[] }; busy?: boolean };
const NO_LOST: readonly ToLost[] = [];

/** The sample screens' replies, set by mac/sample.ts: no Mac there. */
export const canned: { reply?: (args: string[]) => Record<string, any> | undefined } = {};
/** Words a card puts in a session's composer, or takes back out of it (the morning's Change to this). */
export const wordsInto = store<{ id: string; put?: string; take?: string } | null>(null);
/** The field once a card's words are put above what's typed, or taken out where they still are; null when nothing changes. */
export const withWords = (typed: Draft["parts"], given: { put?: string; take?: string }): Draft["parts"] | null =>
  given.take ? swapWords(typed, given.take, "") : given.put ? (isEmpty({ parts: typed, attachmentIds: [] }) ? [given.put] : [given.put, "\n\n", ...typed]) : null;
/** A chip picked elsewhere (the Mac browser) for session `id`'s composer, which puts it in where the caret was. */
export const chipInto = store<{ id: string; chip: Extract<Draft["parts"][number], { kind: "mention" }> } | null>(null);

/**
 * What waits above a session's composer for the agent (the diff comments, a Fix or Resolve with agent), as the
 * desktop's panel/chips.ts; the comment box open on a session's Review tab is kept here while the app runs: Rust's own
 * slot is the Mac's.
 */
function chipsOf(uncertain: ReturnType<typeof uncertainState>, run: Runner) {
  const state = chipState(uncertain.heldChips, run, false);
  uncertain.onChipsBack(state.back);
  return { ...state, writing: new Map<string, { path: string; range: CommentRange; text: string }>() };
}

export type Attachment = Attached;
/** A file picked on this phone, as a copy in the app's cache. */
export type Picked = { uri: string; name: string; mime?: string | null; size?: number | null };
export { PASTE_CHIP_CHARS };
/** What iOS's paste control gives: an image as a data URL's base64, or text. */
export type Pasted = { type: "image"; data: string } | { type: "text"; text: string };

/**
 * Each session's files, by the shared `attachState`: here, this phone's own copies, stored one at a time, and what
 * Rust's folder has. Kept while the app runs, so leaving the thread keeps them.
 */
function fileState(run: Runner, pk: string) {
  const files = attachState<Attachment>();
  const { owners, of, set } = files;
  const listed = new Set<string>();
  // Moves on at each list asked and each file attached: a list answers only for files attached before it was asked.
  let tick = 0;
  const began = new Map<string, number>();
  /**
   * After a restart, a draft's files' names come back from Rust's folder, by their ids; `again` reads it again (a new
   * connection). A tile Rust's folder hasn't (one that was still uploading, or failed) shows failed, to be removed.
   */
  function load(owner: string, again = false) {
    if (listed.has(owner) && !again) return;
    listed.add(owner);
    const at = ++tick;
    void run(["attach", owner, "list"]).then((reply) => {
      if (!reply.ok) return void listed.delete(owner);
      const there = new Map<string, { id: string; name: string; mime: string }>((reply.files ?? []).map((each: { id: string; name: string; mime: string }) => [each.id, each]));
      for (const each of there.values()) if (!of(owner).all.has(each.id)) set(owner, { ...each, state: "ready" });
      // Each settled tile as Rust's folder has it: listed is ready (an add whose reply was lost), missing is failed.
      for (const id of of(owner).tiles) {
        const now = of(owner).all.get(id);
        if ((began.get(id) ?? 0) > at || now?.state === "uploading") continue;
        const listed = there.get(id);
        if (listed) set(owner, { id, name: now?.name ?? listed.name, mime: now?.mime ?? listed.mime, state: "ready" });
        // One that failed here keeps its own why (too large, refused).
        else if (now?.state !== "failed") set(owner, { id, name: now?.name ?? "File", mime: now?.mime ?? "application/octet-stream", state: "failed", error: `This file is no longer on your computer` });
      }
    });
  }
  // One store at a time, so a phone's link carries one file's bytes.
  let storing: Promise<void> = Promise.resolve();
  /**
   * Resolves true once a file has waited 30 s with its computer away for the last 10, false once its store is `over`.
   * Counted in ticks, so time asleep in the background isn't waiting; one still moving on a signed-in link never ends here.
   */
  const waited = (over: () => boolean) =>
    new Promise<boolean>((resolve) => {
      let ticks = 0;
      let away = 0;
      const timer = setInterval(() => {
        const link = linkOf(pk);
        away = link.streamNow() >= 0 && link.shownNow() === link.streamNow() ? 0 : away + 1;
        if (!over() && (++ticks < 30 || away < 10)) return;
        clearInterval(timer);
        resolve(!over());
      }, 1000);
    });
  /** Shows `picked` at once and hands it to Rust; its copy in the cache goes once it has been read and sent. `draft`: whose tile it is (a question card's). */
  function attach(owner: string, picked: Picked, backend: string | undefined, draft = owner) {
    const id = newId();
    // Rust keeps it by a name with no folder in it, not hidden, never read as a flag.
    const name = picked.name.replace(/\//g, "_").replace(/^[.-]+/, "") || "File";
    const mime = picked.mime || "application/octet-stream";
    const fail = (error: string) => {
      set(owner, { id, name, mime, state: "failed", error });
      if (of(draft).tiles.includes(id)) sayProblem(error);
    };
    const isImg = mime.startsWith("image/") || /\.(heic|heif|jpe?g|png|webp)$/i.test(name);
    if (isImg) keepImage(owner, id, picked.uri);
    began.set(id, ++tick);
    set(owner, { id, name, mime, state: "uploading" });
    files.add(draft, [id]);
    const origFile = new File(picked.uri);
    let over = false;
    let gaveUp = false;
    const job = storing.then(async () => {
      let uploadFile = origFile;
      try {
        // Taken out, or shown failed, before its turn: not stored.
        if (gaveUp || !of(draft).tiles.includes(id)) return;
        const prepped = isImg ? await prepareImage(picked, picked.size ?? origFile.size ?? 0) : picked;
        uploadFile = prepped.uri === picked.uri ? origFile : new File(prepped.uri);
        const upName = prepped.name.replace(/\//g, "_").replace(/^[.-]+/, "") || name;
        const upMime = prepped.mime || mime;
        if (isImg && prepped.uri !== picked.uri) keepImage(owner, id, prepped.uri);
        if ((prepped.size ?? uploadFile.size) > MAX_ATTACH_BYTES) return fail(TOO_LARGE);
        const data = await uploadFile.base64();
        // Taken out while it was read.
        if (!of(draft).tiles.includes(id)) return;
        const reply = await files.admit(run, owner, id, (others) => run(["attach", owner, "add", id, upName, ...(backend ? ["--backend", backend] : []), ...(others.length > 0 ? ["--in", others.join(",")] : []), "--data", data]), { draft });
        if (!reply) return;
        if (!reply.ok) return fail(String(reply.message ?? reply.error ?? "Couldn't attach this file"));
        if (upMime.startsWith("image/")) keepImage(owner, id, `data:${upMime};base64,${data}`);
        // A list asked before this add went through can't speak for it.
        began.set(id, ++tick);
        set(owner, { id, name: upName, mime: upMime, state: "ready" });
      } catch {
        fail("Couldn't read this file");
      } finally {
        over = true;
        for (const f of uploadFile === origFile ? [origFile] : [origFile, uploadFile]) {
          try {
            if (f.uri.startsWith(Paths.cache.uri) && f.exists) f.delete();
          } catch {}
        }
      }
    });
    files.track(id, job);
    // The next file's turn comes then too. A store already asked for goes on: its late answer still settles the tile.
    storing = Promise.race([job, waited(() => over).then((away) => {
      if (!away) return;
      gaveUp = true;
      if (of(draft).tiles.includes(id)) fail(NOT_CONNECTED);
    })]);
  }
  /**
   * A paste, as the desktop's clipboard.ts: an image goes as "Pasted image", text of PASTE_CHIP_CHARS or more as
   * "Pasted text.txt", each through the cache as a picked file; shorter text is the field's to put in (false).
   */
  function paste(owner: string, pasted: Pasted, backend: string | undefined): boolean {
    if (pasted.type === "text" && pasted.text.length < PASTE_CHIP_CHARS) return false;
    const image = pasted.type === "image" ? /^data:(image\/[\w.+-]+);base64,(.*)$/s.exec(pasted.data) : null;
    const mime = image ? image[1]! : pasted.type === "image" ? "image/png" : "text/plain";
    const name = pasted.type === "image" ? `Pasted image.${mime === "image/jpeg" ? "jpg" : mime.slice(6)}` : "Pasted text.txt";
    const file = new File(Paths.cache, `${newId()}${name.slice(name.lastIndexOf("."))}`);
    try {
      if (pasted.type === "text") file.write(pasted.text);
      else if (image) file.write(image[2]!, { encoding: "base64" });
      else throw new Error("not an image");
    } catch {
      say("Couldn't read what was pasted");
      const id = newId();
      set(owner, { id, name, mime, state: "failed", error: "Couldn't read what was pasted" });
      files.add(owner, [id]);
      return true;
    }
    attach(owner, { uri: file.uri, name, mime, size: file.size }, backend);
    return true;
  }
  const remove = (owner: string, id: string, draft = owner) => files.remove(run, owner, id, draft);
  /** The shared `restore`; ones not listed yet are read. */
  const restore = (owner: string, tiles: readonly string[], draft = owner) => {
    if (tiles.length === 0) return;
    files.restore(draft, tiles);
    if (tiles.some((id) => !of(owner).all.has(id))) {
      listed.delete(owner);
      load(owner);
    }
  };
  /** The tiles leave with a message (`ids`: only those it took): its files are the session's now. */
  const sent = (owner: string, ids?: readonly string[]) => files.drop(owner, ids ?? of(owner).tiles);
  /** Once its tiles' stores are in, none failed: saved before Rust takes a refused new chat back [C80]. */
  const flush = (owner: string) => files.flush(owner, of(owner).tiles);
  return { owners, of, load, attach, paste, remove, restore, sent, flush };
}

/** A long clip takes the computer longer than a command's usual wait. */
const CLIP_MS = 120_000;
/** A big file on a slow line takes minutes to leave the phone; a dead link still ends the wait at once. */
const UPLOAD_MS = 10 * 60_000;

const lostToKey = (pk: string) => `brigadier.lostTo.${pk}`;
const askedKey = (pk: string, what: "shells" | "sides") => `brigadier.asked.${what}.${pk}`;
/** Commands the Mac hasn't answered, each under what was typed: kept past a relaunch. */
function asked<T>(at: string) {
  const all = new Map<string, T>(JSON.parse(localStorage.getItem(at) ?? "[]"));
  const save = () => (all.size > 0 ? localStorage.setItem(at, JSON.stringify([...all])) : localStorage.removeItem(at));
  return { all: () => [...all], get: (key: string) => all.get(key), set: (key: string, value: T) => (all.set(key, value), save()), delete: (key: string) => (all.delete(key), save()) };
}

function macState(pk: string) {
  /** The sessions whose draft couldn't be saved or read here: their composer does it again once this Mac is connected. */
  const unsaved = new Set<string>();
  /** This computer's commands, over its own link, never another's, whichever computer is in front [phone-polish D25]. */
  const run: Runner = async (args) => {
    const reply = canned.reply?.(args) ?? await runOn(pk, args, false, args[0] === "voice" && args[1] === "transcribe" ? CLIP_MS : args[0] === "attach" && args[2] === "add" ? UPLOAD_MS : undefined);
    if (args[0] === "draft" && reply.error === "closed") unsaved.add(args[1]);
    return reply.error === "closed" && !reply.message ? { ...reply, message: NOT_CONNECTED } : reply;
  };
  const prefix = `brigadier.uncertain.${pk}.`;
  const uncertain = uncertainState(prefix);
  // A relaunch can leave a start pending after its turn arrived. Only the same Mac, chat and command count.
  for (const storageKey of Object.keys(localStorage)) {
    if (!storageKey.startsWith(prefix + HOME_DRAFT)) continue;
    const key = storageKey.slice(prefix.length);
    for (const entry of uncertain.goingOf(key)) {
      if (entry.kind !== "start" || entry.left || entry.removing) continue;
      const session = cached<Session>(pk, `thread:${entry.op[1]}`);
      if (inThread(session).has(entry.cid)) uncertain.forget(key, entry.cid);
    }
  }
  const drafts = draftState(uncertain);
  const moving = sentRows(uncertain.goingOf);
  const connection = () => linkOf(pk).streamNow();
  const offline = () => !canned.reply && connection() < 0 ? NOT_CONNECTED : undefined;
  const sends = sendState(uncertain, drafts, { connection, offline, sendFailed: (cid, queued) => queued || moving.dropped(cid), told: say });
  /** The queued message this phone pulled back to edit, by session: Rust's one `editing` may be another device's. */
  const edits = new Map<string, Held>();
  /** Each `!` command not answered yet, by session and line: confirmed again, it keeps its id till the Mac takes it, so it runs once. */
  const shells = asked<string>(askedKey(pk, "shells"));
  /** Each /new not answered yet, by session and message: confirmed again, it's the same signed command, so one session is made. */
  const sides = asked<string[]>(askedKey(pk, "sides"));
  /** Each session's messages to its workers whose reply was lost, by command id, till each is settled or let go. */
  const toWorkers = store<ReadonlyMap<string, readonly ToLost[]>>(new Map(JSON.parse(localStorage.getItem(lostToKey(pk)) ?? "[]")));
  const lostTo = {
    store: toWorkers,
    of: (id: string) => toWorkers.get().get(id) ?? NO_LOST,
    /** `entry` kept in place of the one under `cid`; null, it goes. */
    put: (id: string, cid: string, entry: ToLost | null) => {
      const rest = lostTo.of(id).filter((each) => each.cid !== cid);
      toWorkers.set(new Map(toWorkers.get()).set(id, entry ? [...rest, entry] : rest));
      // Kept past a relaunch, with nothing under way then.
      const kept = [...toWorkers.get()].flatMap(([at, lost]) => (lost.length ? [[at, lost.map((each) => ({ ...each, busy: undefined }))]] : []));
      if (kept.length) localStorage.setItem(lostToKey(pk), JSON.stringify(kept));
      else localStorage.removeItem(lostToKey(pk));
    },
  };
  return { pk, run, unsaved, uncertain, drafts, sends, moving, chips: chipsOf(uncertain, run), files: fileState(run, pk), models: modelState(), edits, shells, sides, lostTo };
}

const macs = new Map<string, ReturnType<typeof macState>>();
/** Computer `pk`'s composer state, by default the focused computer's. */
export function forMac(pk = macNow()) {
  if (!macs.has(pk)) macs.set(pk, macState(pk));
  return macs.get(pk)!;
}

/** Computer `pk` forgotten or refusing this phone: its messages on their way go too, so pairing it again sends none of them. */
export function forgetMac(pk: string) {
  const prefix = `brigadier.uncertain.${pk}.`;
  for (const at of Object.keys(localStorage)) if (at.startsWith(prefix)) localStorage.removeItem(at);
  for (const at of [lostToKey(pk), askedKey(pk, "shells"), askedKey(pk, "sides")]) localStorage.removeItem(at);
  macs.delete(pk);
}

/** Home's new chats sent with no connection, each signed and landed as start/Start.tsx does: set by it. */
export const startDelivery: { start: (pk: string, key: string, entry: Going) => Promise<void> } = { start: async () => {} };
// Each computer back: what was sent to it with no connection goes, in the order it was typed [D98].
const live = new Map<string, number>();
const deliver = (pk: string) => {
  const { sends, run } = forMac(pk);
  void sends.deliver(run, (key, entry) => startDelivery.start(pk, key, entry));
};
computers.subscribe(() => {
  const all = computers.get();
  for (const pk of live.keys()) if (!all[pk]?.ready) live.delete(pk);
  // A quiet reconnect changes streams without ever taking the list offline.
  for (const [pk, list] of Object.entries(all)) {
    if (!list.ready) continue;
    const stream = linkOf(pk).shownNow();
    if (stream < 0 || live.get(pk) === stream) continue;
    live.set(pk, stream);
    deliver(pk);
  }
});
/**
 * The + menu's Paste: the clipboard's image, else its text, as a paste into session `owner`'s composer (`paste` above).
 * Resolves with text short enough for the field to put in itself, else null; iOS asks to allow the paste first.
 */
export async function pasteClipboard(owner: string, backend: string | undefined): Promise<string | null> {
  const { files } = forMac();
  try {
    const image = (await Clipboard.hasImageAsync()) ? await Clipboard.getImageAsync({ format: "png" }) : null;
    if (image) {
      files.paste(owner, { type: "image", data: image.data }, backend);
      return null;
    }
    const text = await Clipboard.getStringAsync();
    return text && !files.paste(owner, { type: "text", text }, backend) ? text : null;
  } catch {
    // Not allowed, or nothing iOS could read: nothing pasted.
    return null;
  }
}

/** Sends as new and model picks on their way: each a line under its thread till Rust's row takes its place, as the desktop's [D76, D204]. */
export const sides = sideState();
export const modelPicks = pickState(() => ({ subscribe: thread.subscribe, get: () => thread.get()?.session }));
