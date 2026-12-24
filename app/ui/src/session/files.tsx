import { type DragEvent, type ReactNode, type RefObject, useEffect, useRef, useState, useSyncExternalStore } from "react";

import { type Attachment, AttachmentsContext, AttachmentTiles, heldImage } from "../components/composer/attachments";
import type { Chip, Draft } from "../components/composer/draft";
import { pathInstead } from "../components/composer/clipboard";
import type { ComposerFieldHandle } from "../components/composer/field";
import type { Mentions } from "../components/composer/menus";
import type { MentionAnswer } from "../../../shared/menus";
import { viewImage } from "../components/image-viewer";
import { ask } from "../daemon";
import { Paperclip } from "../icons";
import { openFolders } from "../projects/adding";
import { useFilesOver } from "../shell/folder-drop";
import { openAttachment } from "../shell/tab-store";
import { giveChipTabs } from "../browser/give";
import type { SentFile } from "../thread/item";
import { daemonRun, type Runner } from "./composer";
import { draftOf, HOME_DRAFT } from "./draft";
import { inlineFiles } from "../../../shared/draft";
import { COMPOSER_WORDS } from "../../../shared/session/composer";

/*
 * The composer's files: each gets its id here and is shown at once, while Rust stores it under its session's folder
 * (Home's in its draft folder) and checks it against the app's and the agent's limits; it settles by that id, failed
 * with Rust's reason [D30, D127, D487, D492, D2022 #14]. Kept per owner while the app runs, so a switch keeps them.
 */
type Files = { all: Map<string, Attachment>; tiles: string[] };
const owners = new Map<string, Files>();
const listeners = new Set<() => void>();
const NONE: Files = { all: new Map(), tiles: [] };
const filesOf = (owner: string) => owners.get(owner) ?? NONE;
function change(owner: string, next: (files: Files) => Files): void {
  owners.set(owner, next(filesOf(owner)));
  listeners.forEach((listener) => listener());
}
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** Its thumbnail, from main's `app:` handler, which serves only that owner's own folders [D127]. */
/** Where an attachment of `owner` (a session, or Home's draft) is served. */
export const urlOf = (owner: string, id: string) => `/attachment/${owner === HOME_DRAFT ? "home" : owner}/${id}`;
const set = (owner: string, id: string, attachment: Attachment) => change(owner, (files) => ({ ...files, all: new Map(files.all).set(id, attachment) }));

export const dropTiles = (draft: string) => change(draft, (now) => ({ ...now, tiles: [] }));
/** Files stored in `owner`'s folder from elsewhere, as tiles on `draft` (a mockup's note crops on a question's field). */
export function filedInto(owner: string, draft: string, files: readonly { id: string; name: string; mime: string }[]): void {
  for (const { id, name, mime } of files) set(owner, id, { id, name, mime, state: "ready", url: urlOf(owner, id) });
  change(draft, (now) => ({ ...now, tiles: [...now.tiles, ...files.map((each) => each.id)] }));
}

/** The files `draft` would go with: `owner`'s, the failed ones left out. */
export const tilesOf = (owner: string, draft: string) => filesOf(draft).tiles.filter((id) => filesOf(owner).all.get(id)?.state !== "failed");

/** Drops the tiles of a session's question cards that no longer wait, its other drafts' kept. */
export function forgetTiles(session: string, keep: ReadonlySet<string>): void {
  for (const draft of owners.keys()) if (draft.startsWith(`${session}\n`) && !keep.has(draft.split("\n")[1]!)) owners.delete(draft);
}

/** `draft`'s files as Rust keeps a sent message's, and its words as Rust's row shows them, `from` images before its first. */
export function saidDraft(owner: string, draft: Draft, from: number): { text: string; files: SentFile[]; images: number } {
  const all = filesOf(owner).all;
  let n = from;
  const image = () => `[Image #${++n}]`;
  let text = draft.parts.map((part) => (typeof part === "string" ? part : part.kind === "image" ? image() : "label" in part ? part.label : (part.preview ?? ""))).join("");
  const tiles = draft.attachmentIds.flatMap((id) => all.get(id) ?? []);
  const isImage = (each: Attachment) => each.mime.startsWith("image/");
  for (const each of [...tiles.filter(isImage), ...tiles.filter((one) => !isImage(one))]) text += `${text && !/\s$/.test(text) ? " " : ""}${isImage(each) ? image() : `[${each.name}]`}`;
  const ids = [...draft.parts.flatMap((part) => (typeof part !== "string" && "attachmentId" in part ? [part.attachmentId] : [])), ...draft.attachmentIds];
  return { text, images: n, files: [...new Set(ids)].flatMap((id) => all.get(id) ?? []).map(({ id, name, mime }) => ({ id, name, mime, bytes: 0, pasted: mime === "text/plain" && !draft.attachmentIds.includes(id) })) };
}

/** The tiles above a message on its way, as its row will have them. */
export const sentTiles = (owner: string, attachmentIds: string[] = []) => saidDraft(owner, { parts: [], attachmentIds }, 0).files.map((file) => ({ ...file, url: urlOf(owner, file.id) }));

/** Asks Rust for `owner`'s files, adding those not known here. */
const listFiles = (run: Runner, owner: string) =>
  void run(["attach", owner, "list"]).then((reply) => {
    for (const each of reply.files ?? []) if (!filesOf(owner).all.has(each.id)) set(owner, each.id, { id: each.id, name: each.name, mime: each.mime, state: "ready", url: urlOf(owner, each.id) });
  });

/** `sentTiles` of a message shown on its own; one attached on another device is asked for. */
export function useSentTiles(owner: string, attachmentIds: string[]) {
  const { all } = useSyncExternalStore(subscribe, () => filesOf(owner));
  useEffect(() => {
    if (attachmentIds.some((id) => !all.has(id))) listFiles(daemonRun, owner);
  }, [owner]);
  return sentTiles(owner, attachmentIds);
}

/** A file put in `owner`'s folder from elsewhere (a PR's Fix [D174]), known to its composer if that has listed them. */
export const stored = (owner: string, id: string, name: string) => owners.has(owner) && set(owner, id, { id, name, mime: "text/plain", state: "ready", url: urlOf(owner, id) });

export const base64 = (buffer: ArrayBuffer) => {
  const bytes = new Uint8Array(buffer);
  let text = "";
  for (let at = 0; at < bytes.length; at += 0x8000) text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(text);
};

/** Each file's store, settled once its tile says how it went; and each owner's files in the order they were attached. */
const storing = new Map<string, Promise<unknown>>();
const admitted = new Map<string, string[]>();

/** Waits for the files Discard needs to copy back with the draft. */
export async function flushFiles(owner: string): Promise<boolean> {
  const draft = draftOf(owner);
  if (!draft) return true;
  const ids = [...inlineFiles(draft.parts), ...draft.attachmentIds];
  const saved = await Promise.allSettled(ids.map((id) => storing.get(id)));
  return saved.every((result) => result.status === "fulfilled") && ids.every((id) => filesOf(owner).all.get(id)?.state !== "failed");
}

const onDisk = new WeakMap<File, string>();
/** A file on disk the page can't read, to attach by its path: Rust reads it. */
export function fileAt(path: string, type = ""): File {
  const file = new File([], path.split(/[/\\]/).pop() ?? path, { type });
  onDisk.set(file, path);
  return file;
}

/** Hands `file` to Rust; a file on disk goes by its path, so a too-large one is never read whole here. */
async function store(run: Runner, owner: string, id: string, file: File, backend: string | undefined, others: readonly string[]) {
  const path = window.brigadier?.pathForFile(file) || onDisk.get(file) || "";
  const from = path ? ["--path", path] : ["--data", base64(await file.arrayBuffer())];
  return run(["attach", owner, "add", id, file.name || "Pasted image.png", ...(backend ? ["--backend", backend] : []), "--in", others.join(","), ...from]);
}

export { payload } from "../../../shared/draft";

/** A folder dropped in the composer, as an @folder mention [D2018]. */
const folderChip = (path: string): Chip => ({ kind: "mention", id: path, type: "folder", label: path });

/**
 * One composer's files, mentions and drops, for `owner` (a session's id, or Home's draft): the field's attachments,
 * the tiles over it, the `@` menu's search, and why Send waits (a file still being stored, or an image the model
 * can't take) [D127, D388, D2010, D2022 #14].
 */
export function useComposerFiles({ owner, draft = owner, run, field, backend, project, images = true, onTiles, main = true }: { owner: string; /** Whose tiles: each of Home's drafts has its own, their files all Home's. */ draft?: string; run: Runner; field: RefObject<ComposerFieldHandle | null>; backend?: string; project?: string | null; images?: boolean; /** The tiles changed: the draft keeps them. */ onTiles?: (tiles: string[]) => void; /** False for a question card's: drops on the thread stay the composer's. */ main?: boolean }) {
  const { all } = useSyncExternalStore(subscribe, () => filesOf(owner));
  const { tiles: shownTiles } = useSyncExternalStore(subscribe, () => filesOf(draft));
  const files = { all, tiles: shownTiles };
  // Another draft's tiles shown (Home on another project) aren't a change to keep: only one within a draft is.
  const shown = useRef({ draft, tiles: files.tiles });
  useEffect(() => {
    const was = shown.current;
    shown.current = { draft, tiles: files.tiles };
    if (was.draft === draft && was.tiles !== files.tiles) onTiles?.(files.tiles);
  }, [draft, files.tiles]);
  const [results, setResults] = useState<Mentions["results"]>(null);
  const asked = useRef(0);
  // After a restart, the draft's files come back from Rust's folder, by their ids.
  const load = () => listFiles(run, owner);
  useEffect(() => {
    if (!owners.has(owner)) load();
  }, [owner]);

  const attach = (id: string, file: File, inText: boolean) => {
    // A drop too big to attach goes in as its path, as a paste of one does (clipboard.ts).
    const path = inText ? "" : pathInstead(file);
    if (path) return insert(field, path);
    const mime = file.type || "application/octet-stream";
    const name = file.name || "Pasted image.png";
    // An image draws from the bytes in hand at once, until its stored copy has loaded to take its place.
    const preview = mime.startsWith("image/") && file.size ? URL.createObjectURL(file) : undefined;
    const drop = () => preview && URL.revokeObjectURL(preview);
    set(owner, id, { id, name, mime, state: "uploading", url: preview });
    if (!inText) change(draft, (now) => ({ ...now, tiles: [...now.tiles, id] }));
    // The message's files taken in, or on their way and attached before this one, so Rust holds it to 20 [D2022, D487]:
    // a paste's later chips and later drops aren't counted, and a wait is only ever on earlier files. The field's, or its
    // kept draft's once the composer is gone (an undercount there leaves it to the send's own check).
    const order = (admitted.get(owner) ?? []).concat(id);
    admitted.set(owner, order);
    const earlier = (each: string) => order.indexOf(each) > -1 && order.indexOf(each) < order.indexOf(id);
    const counted = () => {
      const parts = field.current?.parts() ?? draftOf(draft)?.parts ?? [];
      const inField = parts.flatMap((part) => (typeof part !== "string" && "attachmentId" in part ? [part.attachmentId] : []));
      const state = (each: string) => filesOf(owner).all.get(each)?.state;
      return [...new Set([...filesOf(draft).tiles, ...inField])].filter((each) => each !== id && (state(each) === "ready" || (state(each) === "uploading" && earlier(each))));
    };
    const stored = (async () => {
      let others = counted();
      let reply = await store(run, owner, id, file, backend, others);
      // Refused for room: once the files it counted have settled it counts again and asks again if that changed, so one
      // that failed or was taken out, even before the reply came, doesn't keep its place; a tile taken out isn't stored.
      while (reply.full) {
        await Promise.allSettled(others.map((each) => storing.get(each)));
        if (!inText && !filesOf(draft).tiles.includes(id)) return null;
        const now = counted();
        if (now.length === others.length && now.every((each) => others.includes(each))) break;
        others = now;
        reply = await store(run, owner, id, file, backend, others);
      }
      return reply;
    })();
    storing.set(id, stored.then((reply) => {
      if (!reply) return drop();
      const url = urlOf(owner, id);
      if (reply.ok && !preview) return set(owner, id, { id, name, mime, state: "ready", url });
      if (reply.ok) {
        set(owner, id, { id, name, mime, state: "ready", url: preview });
        return void heldImage(url).decode().then(() => {
          if (filesOf(owner).all.get(id)?.url === preview) set(owner, id, { id, name, mime, state: "ready", url });
          drop();
        }, () => {});
      }
      drop();
      const diskPath = !inText && reply.tooLarge ? onDisk.get(file) : undefined;
      if (diskPath) {
        // A path-backed file (like a long simulator recording) over the upload ceiling goes in as its path, as Finder drops do.
        change(draft, (now) => ({ ...now, tiles: now.tiles.filter((each) => each !== id) }));
        return insert(field, diskPath);
      }
      set(owner, id, { id, name, mime, state: "failed", error: String(reply.message ?? reply.error ?? "Couldn't attach this file") });
      // A failed image or paste in the text shows as a tile too, saying why.
      if (inText) change(draft, (now) => ({ ...now, tiles: now.tiles.includes(id) ? now.tiles : [...now.tiles, id] }));
    }));
  };
  const remove = (id: string) => {
    change(draft, (now) => ({ ...now, tiles: now.tiles.filter((each) => each !== id) }));
    void Promise.allSettled([storing.get(id)]).then(() => run(["attach", owner, "remove", id]));
  };
  /** After a send: the tiles leave with the message; its files are the session's now, and each tab its chips name is its agent's [D775]. */
  const sent = (parts: Draft["parts"] = []) => {
    dropTiles(draft);
    if (owner !== HOME_DRAFT) giveChipTabs(owner, parts);
  };
  /** Tiles back with what's there now, anything added meanwhile kept; files this view hasn't listed yet are read again. */
  const restore = (tiles: readonly string[]) => {
    change(draft, (now) => ({ ...now, tiles: [...new Set([...tiles, ...now.tiles])] }));
    if (tiles.some((id) => !filesOf(owner).all.has(id))) load();
  };
  const ready = (ids: readonly string[]) => ids.filter((id) => files.all.get(id)?.state !== "failed");
  /** The message's files that went, the failed ones left out. */
  const tiles = () => ready(files.tiles);

  const mentions: Mentions = {
    results,
    onQuery: (query) => {
      // An older query's answer drops: only the one asked last shows [D127].
      const at = ++asked.current;
      if (query === null) return setResults(null);
      // Files on their own: a big checkout's listing never holds back the rest.
      const found: { rest?: MentionAnswer; paths?: MentionAnswer } = {};
      for (const part of ["rest", "paths"] as const) {
        ask({ op: "mention", owner, tabs: draft, q: query, part, ...(project ? { project } : {}) }, (reply) => {
          if (at !== asked.current) return;
          found[part] = reply.ok ? { query, groups: reply.groups, likely: reply.likely } : { query, groups: [] };
          if (found.rest) setResults({ rest: found.rest, files: found.paths ?? null });
        });
      }
    },
  };

  /** Why Send waits now, in the old app's words; none when it can go. */
  const hold = (parts: Draft["parts"]) => {
    const ids = [...parts.flatMap((part) => (typeof part !== "string" && "attachmentId" in part ? [part.attachmentId] : [])), ...files.tiles];
    if (ids.some((id) => files.all.get(id)?.state === "uploading")) return COMPOSER_WORDS.uploading;
    const image = ids.some((id) => files.all.get(id)?.mime.startsWith("image/") && files.all.get(id)?.state === "ready");
    if (image && !images) return COMPOSER_WORDS.noImages;
    return undefined;
  };

  /** Files dropped on the composer attach; a folder becomes an @folder mention [D2004, D2018]. */
  const onDrop = (event: DragEvent) => {
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    event.stopPropagation();
    dropped(event, (folder) => insert(field, folderChip(folder)), attach);
  };
  const onDragOver = (event: DragEvent) => {
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = "copy";
  };

  /** The tiles row, but for the files something else shows, as a page pick shows its crop. */
  const tilesRowWithout = (hidden: ReadonlySet<string>) => (
    <AttachmentsContext value={files.all}>
      <AttachmentTiles ids={hidden.size ? files.tiles.filter((each) => !hidden.has(each)) : files.tiles} onRemove={remove} onPointHover={hoverPointTile} onOpen={(file) => (file.mime.startsWith("image/") ? viewImage([{ name: file.name, url: urlOf(owner, file.id) }], 0) : openAttachment(owner, file.id, file.name))} />
    </AttachmentsContext>
  );
  if (main) {
    attachers.set(owner, attach);
    fields.set(owner, field);
  }
  // The tiles as they are now, before a draw shows a restore.
  const tilesNow = () => filesOf(draft).tiles;
  return {
    attachments: files.all,
    tileIds: files.tiles,
    tilesNow,
    tiles,
    attach,
    remove,
    sent,
    restore,
    mentions,
    hold,
    onDrop,
    onDragOver,
    get tilesRow() {
      return tilesRowWithout(EMPTY_SET);
    },
    tilesRowWithout,
  };
}

const EMPTY_SET: ReadonlySet<string> = new Set();

/** What a drop holds: each folder by its path, each file to attach. */
export function dropped(event: DragEvent, onFolder: (path: string) => void, attach: (id: string, file: File, inText: boolean) => void): void {
  // The file items alone, in the files' order: a drop's other items (its text, a URL) would shift them.
  const items = [...event.dataTransfer.items].filter((item) => item.kind === "file");
  [...event.dataTransfer.files].forEach((file, at) => {
    const path = window.brigadier?.pathForFile(file) ?? "";
    if (items[at]?.webkitGetAsEntry()?.isDirectory && path) onFolder(path);
    else attach(crypto.randomUUID(), file, false);
  });
}

/** A chip (or text) at the end of the text, a space each side, as the + menu adds one. */
function insert(field: RefObject<ComposerFieldHandle | null>, chip: Chip | string): void {
  const now = field.current;
  if (!now) return;
  const parts = now.parts();
  const last = parts.at(-1);
  const apart = last !== undefined && !(typeof last === "string" && /\s$/.test(last));
  now.set([...parts, ...(apart ? [" "] : []), chip, " "]);
}

/** Each open composer's attach, so a drop on its thread reaches it, and its field, for the summary card's Sources + [D155]. */
const attachers = new Map<string, (id: string, file: File, inText: boolean) => void>();
const fields = new Map<string, RefObject<ComposerFieldHandle | null>>();
export const chipInto = (owner: string, chip: Chip) => insert(fields.get(owner) ?? { current: null }, chip);
/** Puts a chip in `owner`'s message and the keyboard after it; false when it has no composer to put it in. */
export function askAbout(owner: string, chip: Chip): boolean {
  const field = fields.get(owner);
  if (!field?.current) return false;
  insert(field, chip);
  requestAnimationFrame(() => field.current?.focus());
  return true;
}
/** Attaches `files` to session `owner`'s composer: their ids, or null when it has none open yet. */
export function attachInto(owner: string, files: File[]): string[] | null {
  const attach = attachers.get(owner);
  if (!attach) return null;
  return files.map((file) => {
    const id = crypto.randomUUID();
    attach(id, file, false);
    return id;
  });
}

export function attachDevicePoint(owner: string, id: string, file: File): boolean {
  const attach = attachers.get(owner);
  if (!attach) return false;
  attach(id, file, false);
  return true;
}
let litPoint: string | null = null;
function hoverPointTile(id: string | null) {
  litPoint = id;
  listeners.forEach((listener) => listener());
}
export function usePointTiles(owner: string) {
  const files = useSyncExternalStore(subscribe, () => filesOf(owner));
  const lit = useSyncExternalStore(subscribe, () => litPoint);
  return { files, lit };
}

/**
 * Files dropped on session `owner`'s thread attach to its composer; a folder there adds a project, as on the rest of the
 * window [D2004, D2018]. While files are dragged over it, the old app's "Drop to attach" tint and pill.
 */
export function ThreadDrop({ owner, children }: { owner: string; children: ReactNode }) {
  const zone = useRef<HTMLDivElement>(null);
  const dragging = useFilesOver(zone);
  const attach = (id: string, file: File, inText: boolean) => attachers.get(owner)?.(id, file, inText);
  const files = (event: DragEvent) => event.dataTransfer.types.includes("Files");
  return (
    <div
      ref={zone}
      className="relative min-h-0 flex-1"
      data-drop="attach"
      onDragOver={(event) => {
        if (!files(event)) return;
        event.preventDefault();
        event.stopPropagation();
        event.dataTransfer.dropEffect = "copy";
      }}
      onDrop={(event) => {
        if (!files(event)) return;
        event.preventDefault();
        event.stopPropagation();
        const folders: string[] = [];
        dropped(event, (path) => folders.push(path), attach);
        if (folders.length > 0) void openFolders(folders);
      }}
    >
      {children}
      {dragging && (
        <div aria-hidden data-slot="drop-overlay" className="pointer-events-none absolute inset-0 z-30 flex animate-fade-in items-center justify-center bg-drop-tint">
          <div data-slot="drop-pill" className="flex items-center gap-1.5 rounded-capsule bg-popover px-3 py-1.5 text-sm text-popover-foreground shadow-sm">
            <Paperclip className="size-icon-sm text-muted-foreground" />
            Drop to attach
          </div>
        </div>
      )}
    </div>
  );
}
