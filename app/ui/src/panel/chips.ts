import { useEffect, useSyncExternalStore } from "react";

import { ask, useDaemonStatus } from "../daemon";
import type { LineRange } from "../review/diff-view";
import { onChipsBack } from "../session/draft";
import { heldChips } from "../session/uncertain";
import { isHome } from "../shell/tab-store";

/*
 * What waits above a session's composer for the agent, sent with the next message and never on its own [D1019,
 * D1040]: for now the diff's comments. Kept in the session's folder by Rust, with the comment being written, so an app
 * restart drops neither [D35, D1195]. A send takes its chips for its message in Rust as it goes (`--chips`), so a crash
 * neither loses them nor sends them twice [D1174].
 */

export type { Chip } from "../../../shared/chips";
export { withChips } from "../../../shared/chips";
import { type Chip, chipState } from "../../../shared/chips";

/** The comment box being written: the diff it's on, its lines and its words so far. */
type CommentDraft = { on: string; path: string; side: "additions" | "deletions"; start: number; end: number; text: string };

const { chips, of, load: read, add, drop, leave, back, tell, written, flush } = chipState(heldChips, (args) => new Promise<Record<string, any>>((resolve) => ask({ op: "run", args }, resolve)));
const drafts = new Map<string, CommentDraft | null>();
// The comment box moved: what shows it draws again.
const placed = new Set<() => void>();
// The connection each session's chips were last read on: a new one reads them again.
const loaded = new Map<string, unknown>();
// Each session's handover under way, which a later message waits for.
const handing = new Map<string, Promise<void>>();
onChipsBack(back);

/** Once this session's chip writes so far are in: a message goes after them, as its chips' take did, so none it names is missing [D237, D1174]. */
export const chipsWritten = written;

/** Rust's chips; the comment being written as it is here reaches Rust again, a save made while it was away included. */
const load = (session: string) =>
  read(session, (reply) => {
    const mine = drafts.get(session);
    if (drafts.has(session)) void tell(session, ["draft", mine ? JSON.stringify(mine) : "-"]);
    else drafts.set(session, reply.draft ?? null);
  });

const subscribe = (listener: () => void) => {
  const off = chips.subscribe(listener);
  placed.add(listener);
  return () => (off(), placed.delete(listener));
};

export function useChips(session: string): readonly Chip[] {
  const { daemon } = useDaemonStatus();
  useEffect(() => {
    // Home's composer starts a session and carries no chips.
    if (!daemon || isHome(session) || loaded.get(session) === daemon) return;
    loaded.set(session, daemon);
    load(session);
  }, [daemon, session]);
  return useSyncExternalStore(chips.subscribe, () => of(session));
}

export const addChip = (session: string, chip: Chip) => void add(session, chip);

/** Takes chips away by hand. */
export const dropChips = drop;

/**
 * Hands `sent` to message `msg` going to session `into` (Send as new) in Rust, then runs `go`; with none, `go` runs at
 * once. If Rust couldn't take them nothing is sent, and `refused` says why.
 */
export function handOff(session: string, sent: readonly Chip[], msg: string, go: () => void, refused: (reply: Record<string, any>) => void, into = session): void {
  const before = handing.get(session);
  // Messages go in the order they were sent [D237]: one without chips waits for an earlier one's handover.
  if (sent.length === 0 && !before) return go();
  const next = (before ?? Promise.resolve()).then(() =>
    sent.length === 0 ? go() : tell(session, ["take", msg, ...(into === session ? [] : ["--in", into]), ...sent.map((chip) => chip.id)]).then((reply) => (reply.ok ? go() : refused(reply))),
  );
  handing.set(session, next);
  void next.finally(() => handing.get(session) === next && handing.delete(session));
}

/** Chips a message took leave the composer. */
export const leaveChips = leave;

/** The comment being written on a session's diff `on`, as Rust kept it, and where its changes go: a Review tab's props. */
export function useCommentDraft(session: string, on: string) {
  const draft = useSyncExternalStore(subscribe, () => drafts.get(session) ?? null);
  return {
    draft: draft?.on === on ? { path: draft.path, range: { start: draft.start, end: draft.end, side: draft.side }, text: draft.text } : null,
    onDraft: (next: { path: string; range: LineRange; text: string } | null) =>
      setCommentDraft(session, next && { on, path: next.path, side: next.range.side ?? "additions", start: next.range.start, end: next.range.end, text: next.text }),
  };
}

const saving = new Map<string, ReturnType<typeof setTimeout>>();
/** Keeps the comment being written; null once it's a chip or cancelled. Typing is saved a moment after it pauses. */
function setCommentDraft(session: string, draft: CommentDraft | null): void {
  const was = drafts.get(session);
  drafts.set(session, draft);
  // Where it is changed, not only its words: what shows it draws again.
  const place = (each: CommentDraft | null | undefined) => each && `${each.on}:${each.path}:${each.side}:${each.start}:${each.end}`;
  if (place(was) !== place(draft)) for (const listener of placed) listener();
  clearTimeout(saving.get(session));
  const save = () => void tell(session, ["draft", draft ? JSON.stringify(draft) : "-"]);
  if (draft?.text) saving.set(session, setTimeout(save, 400));
  else save();
}

/**
 * The session's chips and the comment being written, saved now, after the writes on their way: a refused new chat's
 * Discard takes them from Rust [C80]. Each chip shown here is added again (one Rust has is no change), so a write
 * that failed fails here; a failed read (a session not made yet) isn't one. Resolves with a failed write's reply, if any.
 */
export function flushChips(session: string): Promise<Record<string, any>> {
  clearTimeout(saving.get(session));
  const draft = drafts.get(session);
  return flush(session, draft?.text ? [tell(session, ["draft", JSON.stringify(draft)])] : []);
}

