import { type RefObject, useEffect, useRef } from "react";
import { type Draft, inlineFiles, plainText } from "../components/composer/draft";
import { type ComposerRow, goneReply, type Kept } from "./queued";
import type { ComposerFieldHandle } from "../components/composer/field";

/** A queued message pulled back to edit, which Rust keeps meanwhile (`queue.editing`): sending puts it back in its slot
 * under its id, emptying the field puts the original back. */
export type Pulled = { qid: string; slot: number; text: string; to?: string; shell?: boolean; /** Its files, tiles and chips. */ tiles?: readonly string[]; /** The row's stamp when it was taken. */ at?: number };

/** Each session's message pulled back to edit, kept past its composer closing, as the phone's is. */
const pulled = new Map<string, Pulled>();
export const pulledRef = (id: string): RefObject<Pulled | null> => ({
  get current() {
    return pulled.get(id) ?? null;
  },
  set current(now) {
    if (now) pulled.set(id, now);
    else pulled.delete(id);
  },
});

export const pulledOf = (kept: Kept, at: number | undefined): Pulled => ({ at, qid: kept.id, slot: kept.slot, text: kept.text, to: kept.to, shell: kept.shell !== undefined, tiles: [...(kept.parts?.attachmentIds ?? []), ...inlineFiles(kept.parts?.parts ?? [])] });

/** The field shows `kept`'s words as they are. */
export const asIs = (parts: Draft["parts"], kept: { text: string; shell?: unknown }) => plainText(parts).replace(/^!/, kept.shell ? "" : "!") === kept.text;

const taking = new WeakSet<object>();
/** An edited message goes only once taken from Rust's hold (`remove`): one sent or deleted from another client meanwhile,
 * though a late row still shows it held, is let go, never sent a second time. Nothing lets it go meanwhile. */
export function fromHold(editing: RefObject<Pulled | null>, remove: (qid: string, then: (reply: Record<string, any>) => void) => void, letGo: (qid: string) => void, go: () => void) {
  const pulled = editing.current;
  // A second send meanwhile, its words still in the field, is the same message.
  if (taking.has(editing)) return;
  if (!pulled) return go();
  editing.current = null;
  taking.add(editing);
  remove(pulled.qid, (reply) => {
    taking.delete(editing);
    editing.current = pulled;
    if (goneReply(reply)) return letGo(pulled.qid);
    if (reply.ok) go();
  });
}

/** Rust holds `kept` as edited no more: put back or sent from another client. Answers `letGo`, for an Edit too, which puts
 * the one before back: the field's copy isn't that message now, so it goes if it's as it came, else it stays as a new
 * message's draft. Either way it's never sent a second time. */
export function useLetGo(row: ComposerRow | undefined, editing: RefObject<Pulled | null>, ready: RefObject<boolean>, field: RefObject<ComposerFieldHandle | null>, files: { tileIds: readonly string[]; sent: () => void }, emptied: (pulled: Pulled) => void) {
  const letGo = (qid: string) => {
    const pulled = editing.current;
    if (pulled?.qid !== qid) return;
    editing.current = null;
    const parts = field.current?.parts() ?? [];
    // Changed: words, or a file added or taken away.
    const same = (a: readonly string[], b: readonly string[]) => [...a].sort().join("\n") === [...b].sort().join("\n");
    if (!asIs(parts, pulled) || !same([...files.tileIds, ...inlineFiles(parts)], pulled.tiles ?? [])) return;
    field.current?.set([]);
    files.sent();
    emptied(pulled);
  };
  // Gone from Rust's hold by a row caught up with when it was taken: a late or stale row never lets go one still held.
  // Only once the draft is in the field (`ready`), which would bring the words back.
  const latest = useRef(row);
  latest.current = row;
  const settle = () => {
    const [was, now] = [editing.current, latest.current];
    if (ready.current && was && now && (now.touched ?? 0) >= (was.at ?? 0) && now.queue?.editing?.id !== was.qid) letGo(was.qid);
  };
  useEffect(settle, [row?.touched, row?.queue?.editing?.id]);
  return { letGo, settle };
}
