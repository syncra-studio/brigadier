// The files given with a question's answer, as the desktop's question card takes them: each stored by Rust under the
// session's folder (`brigadier attach`), kept here by the card and question until the answer goes.
import { File } from "expo-file-system";
import type { Frame } from "../../../app/shared/client";
import { store } from "../../../app/shared/store";
import { choose } from "../ask";
import { pickCamera, pickDocuments, pickPhotos, prepareImage } from "../compose/image-prep";
import { type Attachment, newId, type Picked } from "../compose/state";
import { ask } from "../link";
import { keepImage } from "../thread/Image";

/** Rust's `MAX_BYTES`, as the composer's. */
const MAX_BYTES = 10 * 1024 * 1024;
const NONE: readonly Attachment[] = [];
/** By a card's key and its question's index (`tilesKey`). */
export const cardFiles = store<ReadonlyMap<string, readonly Attachment[]>>(new Map());
export const tilesKey = (card: string, at: number) => `${card}\n${at}`;
export const filesOf = (key: string) => cardFiles.get().get(key) ?? NONE;
const change = (key: string, next: (files: readonly Attachment[]) => readonly Attachment[]) => cardFiles.set(new Map(cardFiles.get()).set(key, next(filesOf(key))));
/** The files that can go with the answer: those Rust has. */
export const readyIds = (key: string) => filesOf(key).filter((file) => file.state === "ready").map((file) => file.id);
/** A question's files gone with its answer, or the card. */
export const dropFiles = (key: string) => {
  const all = new Map(cardFiles.get());
  if (all.delete(key)) cardFiles.set(all);
};

const run = (args: string[]): Promise<Frame> => ask({ op: "run", args }).catch(() => ({ ok: false, error: "closed" }));

async function attach(session: string, key: string, picked: Picked) {
  const id = newId();
  const name = picked.name.replace(/\//g, "_").replace(/^[.-]+/, "") || "File";
  const mime = picked.mime || "application/octet-stream";
  const set = (file: Attachment) => change(key, (files) => files.map((each) => (each.id === id ? file : each)));
  const fail = (error: string) => set({ id, name, mime, state: "failed", error });
  change(key, (files) => [...files, { id, name, mime, state: "uploading" }]);
  try {
    const prepped = await prepareImage(picked, picked.size ?? 0);
    const file = new File(prepped.uri);
    if ((prepped.size ?? file.size) > MAX_BYTES) return fail("File is too large to upload (maximum 10 MB)");
    const data = await file.base64();
    const reply = await run(["attach", session, "add", id, name, "--data", data]);
    if (!reply.ok) return fail(String(reply.message ?? reply.error ?? "Couldn't attach this file"));
    const kind = prepped.mime || mime;
    if (kind.startsWith("image/")) keepImage(session, id, `data:${kind};base64,${data}`);
    set({ id, name, mime: kind, state: "ready" });
  } catch {
    fail("Couldn't read this file");
  }
}

/** Asks where from, as the composer's +, then attaches what was picked. */
export async function pickInto(session: string, key: string) {
  const from = await choose(undefined, ["Take Photo", "Photo Library", "Choose File"]);
  if (from === null) return;
  const got = await [pickCamera, pickPhotos, pickDocuments][from]!().catch(() => null);
  for (const picked of got ?? []) void attach(session, key, picked);
}

export function removeFile(session: string, key: string, id: string) {
  change(key, (files) => files.filter((file) => file.id !== id));
  void run(["attach", session, "remove", id]);
}
