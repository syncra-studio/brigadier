// The composer's state, one per paired Mac [D58], from the shared session logic wired as the desktop's
// app/ui/src/session/{draft,uncertain,sent}.ts and panel/chips.ts wire it.
import * as Clipboard from "expo-clipboard";
import { File, Paths } from "expo-file-system";
import { uuid } from "expo-modules-core";
import { chipsBack, chipWrites, type CommentRange, type Chip as PanelChip } from "../../../app/shared/chips";
import { type Draft, isEmpty, swapWords } from "../../../app/shared/draft";
import { draftState, HOME_DRAFT } from "../../../app/shared/session/draft";
import { modelState } from "../../../app/shared/session/model";
import { inThread } from "../../../app/shared/session/queued";
import type { Runner } from "../../../app/shared/session/run";
import { sendState } from "../../../app/shared/session/sent";
import { sentRows } from "../../../app/shared/session/sent-row";
import { type Going, uncertainState } from "../../../app/shared/session/uncertain";
import { store } from "../../../app/shared/store";
import type { Session } from "../../../app/shared/thread";
import { cached } from "../cache";
import { linkOf, macNow, onClosed, streamNow } from "../link";
import { computers } from "../mac/mac";
import { prepareImage } from "./image-prep";
import { keepImage } from "../thread/Image";
import { NOT_CONNECTED } from "../powers/powers";

// What the shared logic takes from a browser: an id maker (its store, src/kv.ts).
const g = globalThis as any;
g.crypto ??= {};
g.crypto.randomUUID ??= () => uuid.v4();

export const newId = (): string => crypto.randomUUID();

/**
 * A message to a worker whose reply was lost (`queued`: through this session's queue, else a steer), with why; or one
 * the Mac refused (`refused`: its words and files, for Edit). `busy`: a Try again or Discard of it under way.
 */
export type ToLost = { cid: string; target: { id: string; name: string }; args: string[]; text: string; queued: boolean; error: string; refused?: { parts: Draft["parts"]; tiles: string[] }; busy?: boolean };
const NO_LOST: readonly ToLost[] = [];

/** A `brigadier` command on the connected Mac, answered with its reply, a refusal included; with no stream, refused with why. */
/** The sample screens' replies, set by mac/sample.ts: no Mac there. */
export const canned: { reply?: (args: string[]) => Record<string, any> | undefined } = {};
/** Words a card puts in a session's composer, or takes back out of it (the morning's Change to this). */
export const wordsInto = store<{ id: string; put?: string; take?: string } | null>(null);
/** The field once a card's words are put above what's typed, or taken out where they still are; null when nothing changes. */
export const withWords = (typed: Draft["parts"], given: { put?: string; take?: string }): Draft["parts"] | null =>
  given.take ? swapWords(typed, given.take, "") : given.put ? (isEmpty({ parts: typed, attachmentIds: [] }) ? [given.put] : [given.put, "\n\n", ...typed]) : null;
/** A chip picked elsewhere (the Mac browser) for session `id`'s composer, which puts it in where the caret was. */
export const chipInto = store<{ id: string; chip: Extract<Draft["parts"][number], { kind: "mention" }> } | null>(null);

/** Runs a command on computer `pk`, over its own link. */
const askOn = (pk: string): Runner => (args) =>
  new Promise((done) => {
    const sample = canned.reply?.(args);
    if (sample) return done(sample);
    const closed = { ok: false, error: "closed", message: NOT_CONNECTED };
    try {
      linkOf(pk).request({ op: "run", args }, (reply) => done(reply.error === "closed" && !reply.message ? closed : reply));
    } catch {
      // Not connected: no host was asked, so a message waits to be delivered [D98].
      done({ ...closed, offline: true });
    }
  });

const NONE: readonly PanelChip[] = [];

/**
 * What waits above a session's composer for the agent (the diff comments, a Fix or Resolve with agent), as Rust keeps
 * it (`chips <id>`), as the desktop's panel/chips.ts: a comment made on the Review tab added, one dropped by hand, all
 * sent with the next message, which goes after the writes so far (`written`). The comment being written stays here.
 */
function chipState(uncertain: ReturnType<typeof uncertainState>, run: Runner) {
  const chips = store<ReadonlyMap<string, readonly PanelChip[]>>(new Map());
  const { tell, written } = chipWrites(run);
  // Taken by a message here or dropped by hand: a read doesn't bring them back.
  const gone = new Set<string>();
  // Of those, the ones dropped by hand: a read that still finds one tells Rust again, as the desktop's.
  const dropped = new Set<string>();
  // Added here, Rust's answer still to come: a read asked before it doesn't take it away.
  const adding = new Set<string>();
  // Rust's chips a read held back for a message kept here: they wait again if Rust gave it back.
  const withheld = new Map<string, readonly PanelChip[]>();
  const of = (id: string) => chips.get().get(id) ?? NONE;
  const put = (id: string, list: readonly PanelChip[]) => chips.set(new Map(chips.get()).set(id, list));
  function load(id: string) {
    void tell(id, []).then((reply) => {
      if (!reply.ok) return;
      // A tool pill saved before tools were chips in the text goes, as the desktop's.
      const theirs = (reply.chips as { kind: string }[]).filter((chip): chip is PanelChip => chip.kind !== "tool");
      const held = uncertain.heldChips(id);
      withheld.set(id, theirs.filter((chip) => held.has(chip.id)));
      const mine = of(id).filter((chip) => adding.has(chip.id) && !theirs.some((each) => each.id === chip.id));
      put(id, [...theirs.filter((chip) => !gone.has(chip.id) && !held.has(chip.id)), ...mine]);
      const stale = theirs.filter((chip) => dropped.has(chip.id)).map((chip) => chip.id);
      if (stale.length > 0) void tell(id, ["drop", ...stale]);
    });
  }
  const leave = (id: string, sent: readonly PanelChip[]) => {
    for (const chip of sent) gone.add(chip.id);
    put(id, of(id).filter((chip) => !sent.some((each) => each.id === chip.id)));
  };
  /** Shows `chip` at once; a refusal takes it away again, its reply for the box to say why. */
  const add = (id: string, chip: PanelChip) => {
    adding.add(chip.id);
    put(id, [...of(id), chip]);
    return tell(id, ["add", JSON.stringify(chip)]).then((reply) => {
      adding.delete(chip.id);
      if (!reply.ok) put(id, of(id).filter((each) => each.id !== chip.id));
      return reply;
    });
  };
  const drop = (id: string, ids: readonly string[]) => {
    for (const each of ids) {
      gone.add(each);
      dropped.add(each);
    }
    put(id, of(id).filter((chip) => !ids.includes(chip.id)));
    void tell(id, ["drop", ...ids]);
  };
  uncertain.onChipsBack((id, given, ids = []) => {
    const back = chipsBack(given, withheld.get(id) ?? NONE, ids);
    if (back.length === 0) return;
    for (const chip of back) gone.delete(chip.id);
    put(id, [...back, ...of(id).filter((chip) => !back.some((each) => each.id === chip.id))]);
  });
  /** The comment box open on a session's Review tab, kept while the app runs: Rust's own slot is the Mac's. */
  const writing = new Map<string, { path: string; range: CommentRange; text: string }>();
  return { chips, of, load, leave, add, drop, written, writing };
}

/** A file of the composer's: stored by Rust under its session's folder, settled by its id, failed with why [D127, D487]. */
export type Attachment = { id: string; name: string; mime: string; state: "uploading" | "ready" | "failed"; error?: string };
type Files = { all: ReadonlyMap<string, Attachment>; tiles: readonly string[] };
const NO_FILES: Files = { all: new Map(), tiles: [] };
/** A file picked on this phone, as a copy in the app's cache. */
export type Picked = { uri: string; name: string; mime?: string | null; size?: number | null };
/** Rust's `MAX_BYTES` (crates/core/src/message.rs), in the CLI's words when a file is over it. */
const MAX_BYTES = 10 * 1024 * 1024;
const TOO_LARGE = "File is too large to upload (maximum 10 MB)";
/** The desktop's PASTE_CHIP_CHARS (components/composer/clipboard.ts): pasted text this long goes as a file, not into the field. */
export const PASTE_CHIP_CHARS = 800;
/** What iOS's paste control gives: an image as a data URL's base64, or text. */
export type Pasted = { type: "image"; data: string } | { type: "text"; text: string };

/**
 * Each session's files, as the desktop's session/files.tsx keeps them: every one there (`all`) and the tiles over the
 * field, which go with the next message as its `attachmentIds`. Kept while the app runs, so leaving the thread keeps them.
 */
function fileState(run: Runner) {
  const owners = store<ReadonlyMap<string, Files>>(new Map());
  const of = (owner: string) => owners.get().get(owner) ?? NO_FILES;
  const change = (owner: string, next: (files: Files) => Files) => owners.set(new Map(owners.get()).set(owner, next(of(owner))));
  const set = (owner: string, file: Attachment) => change(owner, (files) => ({ ...files, all: new Map(files.all).set(file.id, file) }));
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
  // One store at a time, so each counts the files before it (`--in`), as Rust holds a message to 20.
  let storing: Promise<void> = Promise.resolve();
  // Each file's store, which a remove of it waits for, so its add never lands after the remove.
  const stores = new Map<string, Promise<void>>();
  /** Shows `picked` at once and hands it to Rust; its copy in the cache goes once it has been read and sent. */
  function attach(owner: string, picked: Picked, backend: string | undefined) {
    const id = newId();
    // Rust keeps it by a name with no folder in it, not hidden, never read as a flag.
    const name = picked.name.replace(/\//g, "_").replace(/^[.-]+/, "") || "File";
    const mime = picked.mime || "application/octet-stream";
    const fail = (error: string) => set(owner, { id, name, mime, state: "failed", error });
    const isImg = mime.startsWith("image/") || /\.(heic|heif|jpe?g|png|webp)$/i.test(name);
    if (isImg) keepImage(owner, id, picked.uri);
    began.set(id, ++tick);
    set(owner, { id, name, mime, state: "uploading" });
    change(owner, (files) => ({ ...files, tiles: [...files.tiles, id] }));
    const origFile = new File(picked.uri);
    const job = (storing = storing.then(async () => {
      let uploadFile = origFile;
      try {
        // Taken out before its turn: not stored.
        if (!of(owner).tiles.includes(id)) return;
        const prepped = isImg ? await prepareImage(picked, picked.size ?? origFile.size ?? 0) : picked;
        uploadFile = prepped.uri === picked.uri ? origFile : new File(prepped.uri);
        const upName = prepped.name.replace(/\//g, "_").replace(/^[.-]+/, "") || name;
        const upMime = prepped.mime || mime;
        if (isImg && prepped.uri !== picked.uri) keepImage(owner, id, prepped.uri);
        if ((prepped.size ?? uploadFile.size) > MAX_BYTES) return fail(TOO_LARGE);
        const data = await uploadFile.base64();
        // Taken out while it was read.
        if (!of(owner).tiles.includes(id)) return;
        const others = of(owner).tiles.filter((each) => each !== id && of(owner).all.get(each)?.state === "ready");
        const reply = await run(["attach", owner, "add", id, upName, ...(backend ? ["--backend", backend] : []), ...(others.length > 0 ? ["--in", others.join(",")] : []), "--data", data]);
        if (!reply.ok) return fail(String(reply.message ?? reply.error ?? "Couldn't attach this file"));
        if (upMime.startsWith("image/")) keepImage(owner, id, `data:${upMime};base64,${data}`);
        // A list asked before this add went through can't speak for it.
        began.set(id, ++tick);
        set(owner, { id, name: upName, mime: upMime, state: "ready" });
      } catch {
        fail("Couldn't read this file");
      } finally {
        for (const f of uploadFile === origFile ? [origFile] : [origFile, uploadFile]) {
          try {
            if (f.uri.startsWith(Paths.cache.uri) && f.exists) f.delete();
          } catch {}
        }
      }
    }));
    stores.set(id, job);
    void job.then(() => stores.delete(id));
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
      // A tile that says so, to be removed, as a file that couldn't be read.
      const id = newId();
      set(owner, { id, name, mime, state: "failed", error: "Couldn't read what was pasted" });
      change(owner, (files) => ({ ...files, tiles: [...files.tiles, id] }));
      return true;
    }
    attach(owner, { uri: file.uri, name, mime, size: file.size }, backend);
    return true;
  }
  const remove = (owner: string, id: string) => {
    change(owner, (files) => ({ ...files, tiles: files.tiles.filter((each) => each !== id) }));
    void (stores.get(id) ?? Promise.resolve()).then(() => run(["attach", owner, "remove", id]));
  };
  /** Tiles back (a draft read, a message given back), anything added meanwhile kept; ones not listed yet are read. */
  const restore = (owner: string, tiles: readonly string[]) => {
    if (tiles.length === 0) return;
    change(owner, (files) => ({ ...files, tiles: [...new Set([...tiles, ...files.tiles])] }));
    if (tiles.some((id) => !of(owner).all.has(id))) {
      listed.delete(owner);
      load(owner);
    }
  };
  /** The tiles leave with a message (`ids`: only those it took): its files are the session's now. */
  const sent = (owner: string, ids?: readonly string[]) => change(owner, (files) => ({ ...files, tiles: ids ? files.tiles.filter((each) => !ids.includes(each)) : [] }));
  return { owners, of, load, attach, paste, remove, restore, sent };
}

function macState(pk: string) {
  /** The sessions whose draft couldn't be saved or read here: their composer does it again once this Mac is connected. */
  const unsaved = new Set<string>();
  /** This computer's commands, over its own link, never another's, whichever computer is in front [phone-polish D25]. */
  const ask = askOn(pk);
  const run: Runner = async (args) => {
    const reply = await ask(args);
    if (args[0] === "draft" && reply.error === "closed") unsaved.add(args[1]);
    return reply;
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
  const sends = sendState(uncertain, drafts, { connection: () => linkOf(pk).streamNow(), sendFailed: (cid, queued) => queued || moving.dropped(cid) });
  /** The queued message this phone pulled back to edit, by session: Rust's one `editing` may be another device's. */
  const edits = new Map<string, { qid: string; slot: number; text: string }>();
  /** Each `!` command whose reply was lost, by session and line: confirmed again, it keeps its id till the Mac takes it, so it runs once. */
  const shells = new Map<string, string>();
  /** Each /new whose reply was lost, by session and message: confirmed again, it's the same signed command, so one session is made. */
  const sides = new Map<string, string[]>();
  /** Each session's messages to its workers whose reply was lost, by command id, till each is settled or let go. */
  const toWorkers = store<ReadonlyMap<string, readonly ToLost[]>>(new Map());
  const lostTo = {
    store: toWorkers,
    of: (id: string) => toWorkers.get().get(id) ?? NO_LOST,
    /** `entry` kept in place of the one under `cid`; null, it goes. */
    put: (id: string, cid: string, entry: ToLost | null) => {
      const rest = lostTo.of(id).filter((each) => each.cid !== cid);
      toWorkers.set(new Map(toWorkers.get()).set(id, entry ? [...rest, entry] : rest));
    },
  };
  return { run, unsaved, uncertain, drafts, sends, moving, chips: chipState(uncertain, run), files: fileState(run), models: modelState(), edits, shells, sides, lostTo };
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
  macs.delete(pk);
}

/** Home's new chats sent with no connection, each signed and landed as start/Start.tsx does: set by it. */
export const startDelivery: { start: (pk: string, key: string, entry: Going) => Promise<void> } = { start: async () => {} };
// Each computer back: what was sent to it with no connection goes, in the order it was typed [D98].
const live = new Set<string>();
const deliver = (pk: string) => {
  const { sends, run } = forMac(pk);
  void sends.deliver(run, (key, entry) => startDelivery.start(pk, key, entry));
};
computers.subscribe(() => {
  const all = computers.get();
  for (const pk of live) if (!all[pk]?.ready) live.delete(pk);
  for (const pk of Object.keys(all).filter((each) => all[each]!.ready && !live.has(each))) {
    live.add(pk);
    deliver(pk);
  }
});
// A start is signed on the computer in front only: one that waited for another goes once that one comes in front.
onClosed(() => live.has(macNow()) && deliver(macNow()));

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
