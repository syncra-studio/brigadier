import { type Dispatch, type SetStateAction, useEffect, useState } from "react";
import type { Chip } from "../chips";
import { type Draft, inlineFiles, plainText } from "../draft";
import type { Row } from "../rows";
import { asShell, asWords } from "../shell";
import type { Session } from "../thread";
import { QUEUE_WORDS } from "./composer";
import type { ModelRow } from "./model";
import { failure, type Runner } from "./run";
import { addArgs } from "./sent";
import { flagOf, type Going } from "./uncertain";

// Rust's queue as a session's rows show it, for both apps [D58].

/**
 * A message waiting for the running turn, as Rust holds it. PROPOSED to the owning runs. `local`: just sent,
 * not yet confirmed (its actions wait); `delivered`: the session has it, so it can't be pulled back to edit. `uncertain`: no reply said where it
 * is, so it may not be there; `unadded`: no add of it ever ran. Both have Add again, Edit and Delete. PROPOSED.
 */
export type QueuedMessage = {
  id: string;
  draft: Draft;
  state: "local" | "queued" | "delivered" | "uncertain" | "unadded";
  /** Another session's message: who sent it (null once that session is gone). It's never the user's to edit. */
  peer?: { title: string | null };
  /** The user's message for one of the session's workers, held until its turn is over: that worker's name; `ended`:
   * it can't go to that worker any more [D96]. */
  to?: { name: string | null; ended?: boolean; /** Its worker can't take it now: paused till Resume, or in a turn it can't steer. */ paused?: boolean };
  /** A `!` command, run in its turn; never steered. */
  shell?: boolean;
  /** The agent couldn't be given it. */
  refused?: boolean;
  /** Its note: handed to the agent at a step's end (state `delivered`). */
  note?: "handed";
  /** Waiting in its agent's own queue, which keeps its own order: editable there, never moved [D65 Q19]. */
  fixed?: boolean;
  /** A drawing's answer: changed on its drawing, never edited or pushed here, only deleted. */
  answer?: boolean;
};

/** A message in Rust's queue: `origin` names another session's; `to` the user's for one of this session's workers. */
export type RustQueued = { id: string; text: string; parts?: Draft; error?: string; origin?: string; to?: string; /** The user's `!` command: waiting to run, or ended and its report waiting to go. */ shell?: "wait" | "ended"; /** When a step's end handed it to the agent. */ handed?: number; /** Handed into the agent's own queue: still the user's there. */ inbox?: boolean; };

const asDraft = (parts: Draft | undefined, text: string): Draft =>
  Array.isArray(parts?.parts) ? (Array.isArray(parts.attachmentIds) ? parts : { ...parts, attachmentIds: [] }) : { parts: [text], attachmentIds: [] };

/**
 * Rust's queue as the card's rows: another session's message without the envelope's first line, with who sent it
 * [D3014]; one for a worker with its name, "To ‹name›" [D3050], and whether it ended [D96].
 */
function queuedOf(items: readonly RustQueued[], rows: readonly Row[]): QueuedMessage[] {
  const title = (id: string) => {
    const row = rows.find((r) => r.id === id);
    return row ? row.title || "New chat" : null;
  };
  const paused = (id: string) => {
    const row = rows.find((r) => r.id === id) as (Row & ComposerRow) | undefined;
    return row?.worker?.kind === "paused" || (row?.running === true && row.steer !== true);
  };
  return items.map((each) => {
    // Rust's error on one for a worker: that worker has ended [D96].
    const to = each.to ? { to: { name: title(each.to), ended: each.error !== undefined, paused: paused(each.to) } } : {};
    if (each.shell) {
      const line = each.shell === "ended" ? (each.parts?.shell ?? each.text) : each.text;
      return { id: each.id, draft: { parts: [line], attachmentIds: [] }, state: each.shell === "ended" ? "delivered" : "queued", shell: true, refused: each.error !== undefined };
    }
    if (each.handed && !each.inbox) return { id: each.id, draft: asDraft(each.parts, each.text), state: "delivered", note: "handed" };
    const peer = each.origin?.startsWith("peer:") && each.origin.slice(5);
    if (!peer) {
      // A drawing's answer shows as its one line, not the words the agent reads with it.
      const answer = each.parts?.drawing !== undefined;
      const draft = !answer ? asDraft(each.parts, each.text) : { parts: [each.text], attachmentIds: [] };
      return { id: each.id, draft, state: "queued", ...to, ...(each.inbox && { fixed: true }), ...(answer && { answer }) };
    }
    const at = each.text.indexOf("]\n\n");
    const words = at < 0 ? each.text : each.text.slice(at + 3);
    return { id: each.id, draft: { parts: [words], attachmentIds: [] }, state: "queued", peer: { title: title(peer) } };
  });
}

/**
 * The command for the user's message to `worker`, one of session `id`'s: steered, into the worker's turn; else to
 * Rust, which gives it at once or holds it in the session's queue until that worker's turn is over, an edited one in
 * its slot (`at`), only while Rust still holds it, as `queueAdd` [D3006, D3050].
 */
export function toArgs(id: string, worker: string, message: string, slot: { qid: string; slot?: number }, steer: boolean, draft?: string): string[] {
  if (steer) return ["send", worker, message, "--cid", slot.qid, "--steer", ...(draft ? ["--parts", draft, "--from", id] : [])];
  const at = slot.slot === undefined ? [] : ["--at", String(slot.slot), "--edited"];
  return ["queue", id, "add", message, "--qid", slot.qid, "--to", worker, ...at, ...(draft ? ["--parts", draft] : [])];
}

const held = new WeakMap<Session, ReadonlySet<string | undefined>>();

/**
 * The command ids a thread holds, its turns' and its messages', once per snapshot. A message there has left the queue
 * and its bubble, even before Rust's row says so: it never shows twice [D30].
 */
export function inThread(session: Session | null): ReadonlySet<string | undefined> {
  if (!session) return new Set();
  // One that went back to the queue goes again as `<id>.<n>`: the same message.
  const ids = held.get(session) ?? new Set([...session.turns.map((turn) => turn.id), ...session.items.map((item) => ("cid" in item ? item.cid : undefined))].flatMap((cid) => [cid, cid?.replace(/\.\d+$/, "")]));
  held.set(session, ids);
  return ids;
}

/** Of `want`, the ids the thread holds now, as one key: a streaming delta never changes it, so the composer never redraws for one. */
export const heldKey = (session: Session | null, want: readonly string[]) => {
  if (!want.length) return "";
  const ids = inThread(session);
  return want.filter((qid) => ids.has(qid)).join("\n");
};
/** The ids `heldKey` named. */
export const heldOf = (key: string): ReadonlySet<string | undefined> => new Set(key ? key.split("\n") : []);

/** A queued row's words: the text with each mention's, command's and board element's name in place. */
export const preview = (draft: Draft): string =>
  draft.parts
    .map((part) => (typeof part === "string" ? part : "label" in part ? part.label : ""))
    .join("")
    .replace(/\s+/g, " ")
    .trim();

/** A session's row with what the composer needs from Rust: its queue, whether its agent can steer, whether a turn is open. */
export type ComposerRow = ModelRow & {
  /** `error`: why Rust couldn't send it; the queue waits on it. `editing`: the message pulled back to edit, kept by Rust; any device's. */
  queue?: { paused: boolean; items: RustQueued[]; editing?: { id: string; text: string; parts?: Draft; slot: number; to?: string; shell?: string } | null; /** The `!` commands what waits here goes after. */ running?: string[]; /** Stops so far: a push clicked before one never goes. */ stops?: number; /** A Stop is under way. */ stopping?: boolean } | null;
  steer?: boolean;
  /** Its CLI's own key that queues a message ("Tab"): with one, Enter goes into the running work; with none it waits. */
  queue_key?: string | null;
  running?: boolean;
  /** Its carry-on at its usage limit's reset, when due (Rust's `reset`) [C34, D182]. */
  reset?: { due?: number | null; held?: string } | null;
  /** The last turn was the user's Stop: Resume carries it on, from Send or the queue [D373]. */
  resumable?: boolean;
  holding?: boolean;
  /** A rebirth under way: its turn being stopped, or its fresh conversation not yet started [D88, D112]. */
  optimizing?: boolean;
};

/** One queue action, shown at once until its reply is in and Rust's row has caught up with it (`touched`). A steer's
 * `draft` is its row's, `ahead` the rows before it and `behind` those after, kept until the thread shows the message. */
export type Op = { key: string; kind: "add" | "command" | "remove" | "resume" | "move" | "steer"; qid: string; text?: string; draft?: Draft; ahead?: readonly string[]; behind?: readonly string[]; slot?: number; shell?: boolean; at?: number; done?: () => void };

/**
 * The actions still shown: each until Rust's row has caught up with it; a steer until the thread shows its message too
 * (or Rust holds it again, or the block is over), so its row leaves the queue as the thread's arrives, never a frame of
 * neither [D30].
 */
function liveOps(ops: readonly Op[], row: ComposerRow | undefined, session: Session | null): Op[] {
  const delivered = inThread(session);
  const settled = (qid: string) => session?.after != null || delivered.has(qid) || !(row?.running || row?.holding) || row?.queue?.items.some((each) => each.id === qid);
  return ops.filter((op) => op.at === undefined || (row?.touched ?? 0) < op.at || (op.kind === "steer" && !settled(op.qid)));
}
/** The composer's queue actions (`ops`), and those still shown (`live`); each one's `done` is told as it goes. `session`: the open thread's now. */
export function useOps(row: ComposerRow | undefined, session: () => Session | null) {
  const [ops, setOps] = useState<Op[]>([]);
  const live = liveOps(ops, row, ops.length ? session() : null);
  useEffect(() => {
    if (live.length === ops.length) return;
    ops.filter((op) => !live.includes(op)).forEach((op) => op.done?.());
    setOps(live);
  }, [live, ops]);
  return { ops, live, setOps };
}
type Reply = Record<string, any>;
/** One queue action of session `id`: shown at once, sent in line once its chips are `written`; refused, it goes, and `refused` says why.
 * `behind`: the add it goes only after, though it keeps its place in its own line; nothing goes if that didn't. `older`: a reply as an older Mac's stands. */
export const queueAct =
  (id: string, run: Runner, written: (id: string) => Promise<unknown>, setOps: Dispatch<SetStateAction<Op[]>>, refused: (reply: Reply) => void) =>
  (op: Omit<Op, "key">, args: string[], fail?: (reply: Reply) => void, then?: (reply: Reply) => void, behind?: Promise<Reply>, older = (reply: Reply): Reply | Promise<Reply> => reply): Promise<Reply> => {
    const key = crypto.randomUUID();
    setOps((now) => [...now, { ...op, key }]);
    const send = () => Promise.resolve(behind).then((first) => (first && (!first.ok || first.gone) ? { ok: false, gone: true } : written(id).then(() => run(["queue", id, ...args])).then(older)));
    // A steer (a worker's too) may wait out a switch or restart in Rust: steers keep their own line, holding no others up.
    const done = inOrder<Reply>(args[0] === "steer" ? `${id} steer` : id, send);
    void done.then((reply) => {
      then?.(reply);
      if (reply.ok) return setOps((now) => now.map((each) => (each.key === key ? { ...each, at: reply.at ?? 0 } : each)));
      setOps((now) => now.filter((each) => each.key !== key));
      // It went, or was deleted, first: the row has left already, and there's nothing to say.
      if (goneReply(reply)) return op.done?.();
      refused(reply);
      fail?.(reply);
    });
    return done;
  };
/** Pulls `qid` back to edit. One at a time: a second pull would put the first back in the queue with its words still in the
 * field. Its words come into the field only once Rust holds it as edited: one the turn's end is sending is refused, so the
 * field never holds a message that also goes by itself, to be sent a second time. */
export function pullBack(id: string, qid: string, act: (op: Omit<Op, "key">, args: string[], fail: undefined, then: (reply: Reply) => void) => unknown) {
  if (editAsked(id)) return;
  asked.set(id, { qid });
  act({ kind: "remove", qid }, ["edit", qid], undefined, (reply) => editAnswered(id, reply));
}

/** The action for the row's Steer: held in its place till the thread shows it; one for a worker goes into that worker's
 * turn, not this thread, so it leaves at once. */
export function steerOp(items: readonly QueuedMessage[], qid: string, slot?: number): Omit<Op, "key"> {
  const at = items.findIndex((each) => each.id === qid);
  // One not shown yet (an edited one just put back, by a phone's older Mac): in its slot.
  const n = slot ?? items.length;
  if (at < 0) return { kind: "steer", qid, ahead: items.slice(0, n).map((each) => each.id), behind: items.slice(n).map((each) => each.id) };
  return items[at]?.to ? { kind: "remove", qid } : { kind: "steer", qid, draft: items[at]?.draft, ...around(items, at) };
}

/** What a waiting row's push button does: `steer`, into the turn that runs or its worker's; `now`, as the next turn, where
 * pushing starts one (`now`), paused or not; never for another session's, which only joins a turn that runs. None for a
 * `!` command, one Rust may not hold, one the session has, or a worker's that ended or is paused; none either while a `!` command
 * runs, whose report goes to the agent first, or a turn runs that the agent can't steer: the button is never one that
 * can only fail. */
export const pushOf = (item: QueuedMessage, steer: boolean, now: boolean, lost: boolean): "steer" | "now" | null =>
  item.shell || item.note || item.answer || lost || item.to?.ended || item.to?.paused || item.state === "delivered" ? null : steer || item.to ? "steer" : now && !item.peer ? "now" : null;

/** The push buttons' state from the turn's: `steer`, the agent takes it into a turn Rust runs; `now`, pushing starts a
 * turn, there being none in Rust's log or only a block workers hold open [D521]. Neither beside a running `!` command
 * when it would start a turn. */
export const pushes = (row: { running?: boolean; holding?: boolean } | undefined, running: boolean, canSteer: boolean, commands: boolean) => {
  const starts = row?.running !== true;
  return { steer: canSteer && running && !(commands && starts), now: !commands && (!running || (starts && row?.holding === true)) };
};

const lines = new Map<string, Promise<unknown>>();
/** Past this a command still unanswered lets the next go: a request lost on a connection still open never holds the
 * line for ever. Above Rust's longest, a push answered within 28 s. */
const LINE_WAIT_MS = 45_000;
/** One session's queue commands (`line`: its id, or its steers'), one at a time as they were made: the daemon runs each
 * request on a thread of its own, so two sent together could land either way round. Each one's wait starts as it's
 * sent, so those behind one unanswered still go one by one. */
function inOrder<T>(line: string, call: () => Promise<T>): Promise<T> {
  const before = lines.get(line) ?? Promise.resolve();
  const next = before.then(call, call);
  lines.set(line, Promise.race([next.catch(() => {}), before.then(() => new Promise((resolve) => setTimeout(resolve, LINE_WAIT_MS)))]));
  return next;
}

/** The message Rust holds as edited, any device's. */
export type Kept = NonNullable<NonNullable<ComposerRow["queue"]>["editing"]>;
/** An Edit asked for, by session, till its words are shown: one at a time, though the composer closes and reopens
 * meanwhile. `at`: Rust's claim, answered. */
const asked = new Map<string, { qid: string; at?: number }>();
/** The composer showing each session now: its row, and how it fills its field with what Rust holds as edited. */
const shown = new Map<string, { row: ComposerRow | undefined; show: (kept: Kept) => void }>();
export const editAsked = (id: string) => asked.has(id);
/** The row the composer showing session `id` drew last. */
export const rowShown = (id: string) => shown.get(id)?.row;
/** The pauses (Stops) each session's rows have shown so far: an older Mac's row counts none itself. */
const pauses = new Map<string, number>();
export const pausesSeen = (id: string) => pauses.get(id) ?? 0;
/** Rust's answer to the Edit: refused, it's over; claimed, the field fills once the row has caught up with the claim,
 * and only from what Rust holds then: one put back, sent or saved again from another client meanwhile never comes back
 * as it was, to be sent a second time or over the newer words. */
function editAnswered(id: string, reply: Record<string, any>) {
  const claim = asked.get(id);
  if (!claim) return;
  if (!reply.ok) return void asked.delete(id);
  claim.at = reply.at ?? 0;
  settle(id);
}
/** Called by the composer showing session `id` as it draws; `null` once it closes. */
export function showing(id: string, now: { row: ComposerRow | undefined; show: (kept: Kept) => void } | null) {
  if (!now) return void shown.delete(id);
  // A Stop while paused already shows only as `stopping`.
  const [was, queue] = [shown.get(id)?.row?.queue, now.row?.queue];
  if ((queue?.paused && !was?.paused) || (queue?.stopping && !was?.stopping)) pauses.set(id, pausesSeen(id) + 1);
  shown.set(id, now);
  settle(id);
}
function settle(id: string) {
  const [claim, now] = [asked.get(id), shown.get(id)];
  if (claim?.at === undefined || !now || (now.row?.touched ?? 0) < claim.at) return;
  asked.delete(id);
  const kept = now.row?.queue?.editing;
  if (kept?.id === claim.qid) now.show(kept);
}

/** A queue command on a message no longer queued: it went, or was deleted, meanwhile. A Mac on 0.1.3 says so only in
 * words. */
export const goneReply = (reply: Record<string, any>) => reply.gone === true || /^no queued message /.test(String(reply.error ?? ""));

/** A queue action's refusal as its card says it: nothing for a message that went or was deleted meanwhile (`gone`), or
 * a Stop that came first; a session between states (a switch, a restart, a turn not begun) in words, never its code. */
export const queueFailure = (reply: Record<string, any>): string | null =>
  goneReply(reply) || reply.error === "paused" ? null : ["not_running", "busy", "changed", "busy: a turn is running", "no_child"].includes(reply.error) ? QUEUE_WORDS.notReady : failure(reply);

/** A move's command: its slot, and on the desktop the row it lands before, which holds its place though the turn's
 * end took the queue's first meanwhile. */
export const moveArgs = (items: readonly QueuedMessage[], live: readonly Op[], qid: string, to: number, named: boolean): string[] => {
  const held = (each: QueuedMessage) => live.some((op) => op.kind === "steer" && op.qid === each.id);
  const before = items.filter((each) => each.id !== qid).slice(to).find((each) => !held(each));
  return ["move", qid, String(moveSlot(items, live, qid, to)), ...(named && before ? [before.id] : [])];
};

/** A move's slot in Rust's queue, from its place among the card's rows: a row held for the thread has left Rust's
 * queue, so it isn't counted, and a row moved past it keeps its place among the rest. */
const moveSlot = (items: readonly QueuedMessage[], live: readonly Op[], qid: string, to: number): number =>
  to - items.filter((each) => each.id !== qid).slice(0, to).filter((each) => live.some((op) => op.kind === "steer" && op.qid === each.id)).length;

/** The actions once the card's row `qid` is moved to `to`: a held steer's row keeps the rows now before and after it,
 * so one moved past it stays past it. */
export function movedOps(ops: readonly Op[], items: readonly QueuedMessage[], qid: string, to: number): Op[] {
  const order = items.filter((each) => each.id !== qid);
  const moved = items.find((each) => each.id === qid);
  if (moved) order.splice(to, 0, moved);
  return ops.map((op) => (op.kind === "steer" && op.qid !== qid && order.some((each) => each.id === op.qid) ? { ...op, ...around(order, order.findIndex((each) => each.id === op.qid)) } : op));
}

const around = (items: readonly QueuedMessage[], at: number) => ({ ahead: items.slice(0, at).map((each) => each.id), behind: items.slice(at + 1).map((each) => each.id) });

/** The field's draft a message was sent from, its revision then, and its chips: what Rust gives back if it's refused. */
export type Sub = { draft: Draft; rev: number | null; chips: readonly Chip[] };

/**
 * The queue as the card shows it: Rust's (a `!` command that ended only while its report can't go), this app's
 * actions on it at once (`live`), then its adds Rust may not hold (`going`); none the thread already shows.
 */
export function queueShown(row: ComposerRow | undefined, rows: readonly Row[], delivered: ReadonlySet<string | undefined>, live: readonly Op[], going: readonly Going[]) {
  let paused = row?.queue?.paused === true;
  // A handed-back tab's wake is Brigadier's, shown by its handoff row: never a queued message of the user's.
  const queued = (row?.queue?.items ?? []).filter((each) => !each.parts?.handoff && (each.shell === "ended" ? paused || each.error : !delivered.has(each.id)));
  let items: QueuedMessage[] = queuedOf(queued, rows);
  for (const op of live) {
    if (op.kind === "remove") items = items.filter((each) => each.id !== op.qid);
    if (op.kind === "resume") paused = false;
    // Steered: its actions wait, and it stays, in its place, until the thread shows it.
    if (op.kind === "steer" && !delivered.has(op.qid)) {
      const at = items.findIndex((each) => each.id === op.qid);
      items = [...items];
      if (at >= 0) items[at] = { ...items[at]!, state: "local" };
      // After the last of the rows that were before it, never past one that was after it, whatever went or moved since.
      else if (op.draft) {
        const after = items.findLastIndex((each) => op.ahead?.includes(each.id)) + 1;
        const before = items.findIndex((each) => op.behind?.includes(each.id));
        items.splice(before < 0 ? after : Math.min(after, before), 0, { id: op.qid, draft: op.draft, state: "local" });
      }
    }
    if (op.kind === "add" && !delivered.has(op.qid) && !items.some((each) => each.id === op.qid)) {
      // As Rust's row will draw it, its files and chips too, not only its words.
      const parts = flagOf(going.find((each) => each.cid === op.qid)?.op ?? [], "--parts");
      items = [...items];
      items.splice(op.slot ?? items.length, 0, { id: op.qid, draft: parts ? (JSON.parse(parts) as Draft) : { parts: [op.text ?? ""], attachmentIds: [] }, state: "local", shell: op.shell });
    }
  }
  items = [...items, ...going.filter((each) => !delivered.has(each.cid) && !items.some((one) => one.id === each.cid)).map((each): QueuedMessage => ({ id: each.cid, draft: each.draft, state: each.stuck === undefined ? "local" : each.reached === false ? "unadded" : "uncertain" }))];
  return { items, paused };
}

/** A queued message's parts as the field takes it back to edit: a command with its `!`, a message's words escaped. */
export const editedParts = (item: { shell?: string; parts?: Draft } | null | undefined, text: string): Draft["parts"] => (item?.shell ? asShell([text]) : (item?.parts?.parts ?? asWords([text])));

/** A queued message pulled back to edit, which Rust keeps meanwhile (`queue.editing`): sending puts it back in its slot
 * under its id, leaving the field empty puts the original back. */
export type Pulled = { qid: string; slot: number; text: string; to?: string; shell?: boolean; /** Its files, tiles and chips. */ tiles?: readonly string[]; /** The row's stamp when it was taken. */ at?: number };

/** What Rust holds as edited, as the field takes it back: its To, its `!`, its files. */
export const pulledOf = (kept: Kept, at: number | undefined): Pulled => ({ at, qid: kept.id, slot: kept.slot, text: kept.text, to: kept.to, shell: kept.shell !== undefined, tiles: [...(kept.parts?.attachmentIds ?? []), ...inlineFiles(kept.parts?.parts ?? [])] });

/** The field shows `kept`'s words as they are. */
export const asIs = (parts: Draft["parts"], kept: { text: string; shell?: unknown }) => plainText(parts).replace(/^!/, kept.shell ? "" : "!") === kept.text;

/** The field's message differs from `pulled`: its words, or a file added or taken away. */
export const changedFrom = (pulled: Pulled, parts: Draft["parts"], tiles: readonly string[]) => {
  const same = (a: readonly string[], b: readonly string[]) => [...a].sort().join("\n") === [...b].sort().join("\n");
  return !asIs(parts, pulled) || !same([...tiles, ...inlineFiles(parts)], pulled.tiles ?? []);
};

/** Rust holds `pulled` as edited no more, by a row caught up with when it was taken: a late or stale one never says so. */
export const letsGo = (pulled: Pulled | null, row: ComposerRow | undefined): pulled is Pulled =>
  pulled !== null && row !== undefined && (row.touched ?? 0) >= (pulled.at ?? 0) && row.queue?.editing?.id !== pulled.qid;

/**
 * A queue add's command after `queue <id>`. An edited one (`pulled`) goes in its slot only while Rust still holds it: sent
 * or deleted from another client meanwhile, Rust answers `gone` and it isn't made again [D363].
 */
export const queueAdd = (message: string, qid: string, pulled: Pulled | null | undefined, parts?: string, chips?: readonly Chip[]) => [...addArgs(message, qid, pulled?.slot, parts, chips), ...(pulled ? ["--edited"] : [])];

/** Whether an edited message's words come back as a new draft: it went elsewhere meanwhile (`gone`), and they were changed. */
export const wordsBack = (reply: Record<string, any>, pulled: Pulled | null | undefined, parts: Draft["parts"], tiles: readonly string[]): boolean => reply.gone === true && pulled != null && changedFrom(pulled, parts, tiles);

/** Whether the user can move a queued row, or move another to its place: never one the agent holds already. */
export const movable = (each: QueuedMessage) => !each.fixed && !each.answer && !["local", "uncertain", "unadded", "delivered"].includes(each.state);

/** The queue card's rows in the order the user made, held by id until every move has settled, so Rust's order never
 * undoes one in flight. `onMove` settles when Rust has it; its failure comes back as the card's error. */
export function useHeldOrder<T extends { id: string }>(items: readonly T[], onMove: (id: string, to: number, shown: readonly T[]) => Promise<unknown> | void) {
  const [held, setHeld] = useState<{ order: readonly string[]; moving: number } | null>(null);
  const rank = new Map(held?.order.map((id, at) => [id, at]));
  const shown = held ? [...items].sort((a, b) => (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity)) : items;
  const move = (id: string, to: number) => {
    const order = shown.filter((each) => each.id !== id).map((each) => each.id);
    order.splice(to, 0, id);
    setHeld((now) => ({ order, moving: (now?.moving ?? 0) + 1 }));
    void Promise.resolve(onMove(id, to, shown))
      .catch(() => {})
      .finally(() => setHeld((now) => (now && now.moving > 1 ? { ...now, moving: now.moving - 1 } : null)));
  };
  return { shown, move };
}
