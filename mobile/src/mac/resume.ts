// Only a Mac that offered fastChats in hello knows these cursors. Their numbers belong to one
// subscription or watch, and a Mac that no longer remembers one sends a fresh snapshot instead.
import type { Frame } from "../../../app/shared/client";
import type { Session } from "../../../app/shared/thread";
import * as pair from "../pair/pair";

export const fast = (pk: string) => "fastChats" in pair && typeof pair.fastChats === "function" && pair.fastChats(pk);
export type Position = { cursor?: string; n?: number };
export function since(pk: string, held?: Position | null) {
  if (!fast(pk)) return {};
  if (!held?.cursor || held.n === undefined) return { since: "" };
  // Subagent logs stay in memory only. A disk restore needs the Mac's copy.
  const agents = "subagents" in held && held.subagents ? ":agents" : "";
  return { since: `${held.cursor}:${held.n}${agents}` };
}

export type Saved = Session & Position;

/** A resumed page gives its exact bounds and each changed slot. A rewind can reuse a row
 * number, so the Mac checks its contents as well. A missing slot needs a new snapshot. */
export function snapshot(reply: Frame, held?: Saved | null): Saved | null {
  const session = reply.session as Session;
  const { cursor, n, count } = reply;
  if (count === undefined) return { ...session, cursor, n };
  if (!held) return null;
  const start = session.before ?? 1;
  const offset = start - (held.before ?? 1);
  const changed = new Map(session.items.map((item) => [item.n, item]));
  const items: Session["items"] = [];
  for (let i = 0; i < count; i++) {
    const item = changed.get(start + i) ?? held.items[offset + i];
    if (item?.n !== start + i) return null;
    items.push(item);
  }
  const same = !changed.size && !offset && items.length === held.items.length;
  return { ...held, ...session, items: same ? held.items : items, cursor, n };
}

type ThreadPlace = { from: number; rows: number; opened: ReadonlySet<string>; away: boolean; anchor?: { id: string; offset: number } };
export const places = new Map<string, ThreadPlace>();
export const placeKey = (mac: string, id: string) => `${mac}\n${id}`;

export const reading = new Set<string>();
export function readBack(mac: string, id: string, back: boolean) {
  const key = placeKey(mac, id);
  if (back) reading.add(key);
  else reading.delete(key);
  return () => { reading.delete(key); };
}
export const threadPlace = (mac: string, id: string) => places.get(placeKey(mac, id));

/** Keep the page under a reader who went back past the cached tail. */
export function rememberThreadPlace(mac: string, session: Session, place?: ThreadPlace) {
  const key = placeKey(mac, session.id);
  if (!place) {
    places.delete(key);
    return;
  }
  places.set(key, place);
}
