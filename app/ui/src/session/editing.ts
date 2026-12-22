import { type RefObject, useEffect, useRef } from "react";
import { isEmpty } from "../components/composer/draft";
import { asShell, asWords } from "../../../shared/shell";
import { changedFrom, type ComposerRow, editAsked, type Pulled, pulledOf } from "./queued";
import type { ComposerFieldHandle } from "../components/composer/field";

export { asIs, changedFrom, type Pulled, pulledOf } from "./queued";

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

/** Rust holds `kept` as edited no more: put back or sent from another client. Answers `letGo`, for an Edit too, which puts
 * the one before back: the field's copy isn't that message now, so it goes if it's as it came, else it stays as a new
 * message's draft. Either way it's never sent a second time. */
export function useLetGo(row: ComposerRow | undefined, editing: RefObject<Pulled | null>, ready: RefObject<boolean>, field: RefObject<ComposerFieldHandle | null>, files: { tileIds: readonly string[]; sent: () => void }, emptied: (pulled: Pulled) => void) {
  const letGo = (qid: string) => {
    const pulled = editing.current;
    if (pulled?.qid !== qid) return;
    editing.current = null;
    const parts = field.current?.parts() ?? [];
    if (changedFrom(pulled, parts, files.tileIds)) return;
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

/** Reopened (or after a restart), the message being edited is in the field again: as last typed if its draft came back,
 * so only once the draft is in (`ready`), never over it. Answers the take-over, for the draft's load to run. */
export function useTakeOver(id: string, row: ComposerRow | undefined, editing: RefObject<Pulled | null>, ready: RefObject<boolean>, field: RefObject<ComposerFieldHandle | null>, files: { tilesNow: () => readonly string[]; restore: (tiles: readonly string[]) => void }, setTo: (to: string) => void, setEmpty: (blank: boolean) => void) {
  const rowNow = useRef(row);
  rowNow.current = row;
  const takeOver = () => {
    const [now, kept] = [field.current, rowNow.current?.queue?.editing];
    // This composer's own Edit fills the field once answered, above what's typed meanwhile: never claimed here unseen.
    if (!kept || editAsked(id) || !now || !ready.current) return;
    // Its To comes back with it [D3050].
    if (editing.current?.qid === kept.id) return void (kept.to && setTo(kept.to));
    // Taken over only into an empty field or one showing it as it is: other words never go under its id.
    // A draft of files alone is no empty field.
    const [parts, tiles] = [now.parts(), files.tilesNow()];
    const blank = isEmpty({ parts, attachmentIds: [...tiles] });
    if (editing.current || !(blank || !changedFrom(pulledOf(kept, 0), parts, tiles))) return;
    editing.current = pulledOf(kept, rowNow.current?.touched);
    if (kept.to) setTo(kept.to);
    if (!blank) return;
    const next = kept.shell ? asShell([kept.text]) : (kept.parts?.parts ?? asWords([kept.text]));
    now.set(next);
    files.restore(kept.parts?.attachmentIds ?? []);
    setEmpty(isEmpty({ parts: next, attachmentIds: [] }));
  };
  useEffect(takeOver, [row?.queue?.editing?.id]);
  return takeOver;
}
