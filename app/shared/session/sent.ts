import type { Chip } from "../chips";
import type { Draft } from "../draft";
import type { Drafts } from "./draft";
import { failure, type Runner } from "./run";
import { type Going, UNCONFIRMED, type Uncertain } from "./uncertain";

/*
 * Messages sent at once or steered, shown in the thread at once [D30], and the actions on every message on its way
 * (uncertain.ts). A message goes under its command id, so trying it again can't send it twice (the host drops a
 * repeated id). It settles when Rust's thread has it under that id: a sent one's turn, a steer's message. One Rust
 * gives back comes into the draft, with the field's draft it was sent from and its chips; one Rust can't say of stays,
 * with Try again, Discard and Edit [D363, D54].
 */

/** What a message carries for Rust to give it back by. */
export const draftArgs = (draft: Draft | undefined, rev: number | null) => (draft ? ["--draft", JSON.stringify(draft), ...(rev === null ? [] : ["--draft-rev", String(rev)])] : []);
/** The chips a message takes as it goes. */
const chipArgs = (chips: readonly Chip[] = []) => (chips.length > 0 ? ["--chips", chips.map((chip) => chip.id).join(",")] : []);
/** A queue add's command after `queue <id>`: at `slot`, with its draft's parts and its chips. */
export const addArgs = (message: string, qid: string, slot: number | undefined, parts: string | undefined, chips?: readonly Chip[]) => [
  "add",
  message,
  "--qid",
  qid,
  ...(slot === undefined ? [] : ["--at", String(slot)]),
  ...(parts ? ["--parts", parts] : []),
  ...chipArgs(chips),
];
/** A send's command, as Rust keeps it to try again. */
export const sendOp = (id: string, text: string, cid: string, how: { parts?: string; steer?: boolean; retryOf?: string; chips?: readonly Chip[]; edited?: string }) =>
  ["send", id, text, "--cid", cid, ...(how.edited ? ["--edited", how.edited] : []), ...(how.retryOf ? ["--retry-of", how.retryOf] : []), ...(how.parts ? ["--parts", how.parts] : []), ...(how.steer ? ["--steer"] : []), ...chipArgs(how.chips)];

/**
 * One Mac's sends [D58]. `connection`: the connection now, the one a message goes on (only a later one hands it to Rust
 * again); `sendFailed`: a send refused, or (`queued`) queued by Rust, so the thread gives up the space it kept for it; `told`, where
 * the app has toasts: another CLI's own command refused, said there, not under the field [D175, D388].
 */
export function sendState(uncertain: Uncertain, drafts: Drafts, { connection, offline, sendFailed, told }: { connection: () => unknown; offline?: () => string | undefined; sendFailed: (cid: string, queued?: boolean) => void; told?: (why: string) => void }) {
  const { forget, keepGoing, keptOf, markGoing, tellDrops, keptChipsBack } = uncertain;
  const { resyncDraft, takeBack } = drafts;
  // The connection each message went on, or was last handed over on: only a later one hands it to Rust again.
  const asked = new Map<string, unknown>();
  // A runner can wait through sign-in or be recovering its reply on the new connection.
  // Never let a simultaneous draft adoption mark that message unconfirmed.
  const pending = new Set<string>();

  /** A runner's `offline` reply asked no host: one that may have reached one before stays uncertain, never sent by itself [D98]. */
  const away = (entry: Going, reply: Record<string, any>): Partial<Going> => (reply.offline && !entry.reached ? { offline: true, reached: false } : {});

  /** Message `entry` kept here as it goes on this connection, before the field empties. */
  function keep(id: string, entry: Going): Going {
    // Save the delivery decision before any await. The phone can close during sign-in.
    const stuck = !entry.reached && offline?.();
    if (stuck) return keepGoing(id, { ...entry, offline: true, reached: false, stuck });
    pending.add(entry.cid);
    asked.set(entry.cid, connection());
    return keepGoing(id, entry);
  }

  /** Message `entry` goes: kept here first, so a reload loses nothing, then run with the draft it came from and the field's revision then. */
  function go(run: Runner, id: string, entry: Going, rev: number | null): Promise<void> {
    if (keep(id, { ...entry, rev }).offline) return Promise.resolve();
    return run([...entry.op, ...(entry.peer ? [] : draftArgs(entry.draft, rev))]).then(
      (reply) => answered(run, id, entry, reply),
      (cause) => {
        pending.delete(entry.cid);
        markGoing(id, entry.cid, { stuck: String(cause) });
      },
    );
  }

  /** What Rust's reply says of message `entry`: given back into the draft, gone where it went, or held by Rust's book unsettled; no reply, it stays kept here. */
  function answered(run: Runner, id: string, entry: Going, reply: Record<string, any>): void {
    pending.delete(entry.cid);
    if (entry.kind === "send" && !reply.ok) sendFailed(entry.cid);
    if (reply.offline) return markGoing(id, entry.cid, { stuck: failure(reply), ...away(entry, reply) });
    if (reply.given_back) {
      forget(id, entry.cid);
      // Given back before (`again`), it's in the draft already, or comes with a save now.
      if (reply.again) return resyncDraft(run, id);
      const toast = reply.error === "elsewhere" && told !== undefined;
      if (toast) told(failure(reply));
      return takeBack(run, id, { cid: entry.cid, parts: reply.parts, attachmentIds: reply.attachmentIds, chips: reply.chips?.length ? reply.chips : entry.chips, error: toast ? undefined : failure(reply) });
    }
    // Logged: the thread shows the turn and how it ended; a queue add that went is Rust's queue's row.
    const went = reply.ok || reply.logged === true || reply.result === "logged";
    if (went && entry.kind === "queue") return void forget(id, entry.cid);
    // A send Rust queued instead (a turn began, or workers hold the block, before the app's row said so), or routed into
    // a pending question card (`question`), leaves no user bubble of its own: its pending bubble goes at once [D30].
    // An edited one sent or deleted from another client meanwhile (`gone`) isn't sent: its bubble goes too.
    if (entry.kind === "send" && reply.ok && (reply.result === "queued" || reply.gone || reply.question)) {
      sendFailed(entry.cid, reply.result === "queued");
      return void forget(id, entry.cid);
    }
    markGoing(id, entry.cid, { booked: entry.booked || went || reply.unsettled === true, reached: reply.unsettled ? true : entry.reached, stuck: went ? undefined : failure(reply) });
  }

  /** The app's copy to Rust (`adopt`): Rust's from now on, unless the draft or the session has it already. */
  function adopt(run: Runner, id: string, entry: Going, retrying = false): Promise<Record<string, any>> {
    return run(["draft", id, "adopt", entry.cid, "--kind", entry.kind, "--op", JSON.stringify(entry.op), "--draft", JSON.stringify(entry.draft), ...(typeof entry.rev === "number" ? ["--draft-rev", String(entry.rev)] : [])]).then((reply) => {
      // Given back, its chips wait again: the draft's read can't release them once it's forgotten.
      if (reply.given_back) keptChipsBack(id, entry);
      if (reply.ok && !reply.kept) forget(id, entry.cid);
      if (reply.given_back) resyncDraft(run, id);
      // Kept by Rust's book it's unconfirmed; one being tried again is on its way, with no Try again till Rust answers, not even for a frame.
      if (reply.kept) markGoing(id, entry.cid, { booked: true, reached: reply.reached === true, stuck: retrying ? undefined : entry.stuck || UNCONFIRMED });
      return reply;
    });
  }

  /** Try again or Add again: Rust runs the message's own command again under its id (`retry`), once its book has it. */
  async function again(run: Runner, id: string, entry: Going): Promise<void> {
    if (entry.offline && offline?.()) return;
    // Sent again now: its bubble's time and its row's place are this try's, not the failed one's.
    // One Rust's book gave back at a start has no time yet: a send's is this click's all the same.
    const at = entry.kind === "send" ? Date.now() : entry.at;
    const retry = { stuck: undefined, offline: undefined, at };
    if (entry.peer) return go(run, id, { ...entry, ...retry }, null);
    markGoing(id, entry.cid, retry);
    const adopted = entry.booked ? { kept: true } : await adopt(run, id, entry, true);
    // Whether it reached its agent is what Rust's book just said, not what the app thought before.
    if (adopted.kept) return answered(run, id, { ...(keptOf(id, entry.cid) ?? entry), booked: true }, await run(["draft", id, "retry", entry.cid]));
    if (!adopted.ok) markGoing(id, entry.cid, { stuck: failure(adopted), ...away(entry, adopted) });
  }

  /** Discard, Delete or Edit: Rust takes the message out wherever it waits (`drop`), now or once it answers again; Edit brings its words back
   * as a new message once Rust took it out, or can't be asked: one that went meanwhile is the thread's, never sent a second time. */
  function discard(run: Runner, id: string, entry: Going, edit = false): void {
    const back = () => takeBack(run, id, { cid: crypto.randomUUID(), ...entry.draft });
    markGoing(id, entry.cid, { removing: true });
    const told = tellDrops(run, id).then((replies) => replies.find((reply) => reply.cid === entry.cid));
    if (edit) void told.then((reply) => (!reply || reply.ok || reply.offline) && back(), back);
  }

  /** A message sent from outside the composer, with its pending bubble and command-id recovery: the retry after a rewind (`retryOf`).
   * Not the field's words, so its revision is none: going or given back, it never clears what the field holds. */
  function sendMessage(run: Runner, id: string, text: string, retryOf?: string, draft?: Draft | null, origin = "user"): Promise<void> {
    const cid = crypto.randomUUID();
    const op = sendOp(id, text, cid, { parts: draft ? JSON.stringify(draft) : undefined, retryOf });
    // Another session's brief or a note is never the user's words to give back [D2034]: kept here only, its refusal on its bubble.
    const peer = origin !== "user" || undefined;
    return go(run, id, { cid, kind: "send", op, draft: draft ?? { parts: [text], attachmentIds: [] }, at: Date.now(), peer }, null);
  }
  /**
   * Session `id`'s messages Rust may not hold (`mine`), handed to it on connection `on`, a Delete told instead. Another
   * session's brief stays the app's alone: unconfirmed, with Try again under its id.
   */
  function handOver(run: Runner, id: string, mine: readonly Going[], on: unknown): void {
    // One sent with no connection is `deliver`'s.
    for (const each of mine.filter((one) => (!one.booked || one.removing) && !(one.offline && !one.removing) && asked.get(one.cid) !== on)) {
      if (pending.has(each.cid) && !each.removing) continue;
      asked.set(each.cid, on);
      if (each.peer && !each.removing) {
        if (each.stuck === undefined) markGoing(id, each.cid, { stuck: UNCONFIRMED });
        continue;
      }
      void (each.removing ? tellDrops(run, id) : adopt(run, id, each));
    }
  }

  let delivering: Promise<void> | null = null;
  /**
   * Every message sent with no connection, in the order typed, one at a time under its own id, so one sent again after
   * a drop mid-way is the host's to drop; `start` sends Home's new chats. The first refused stops it: the rest wait for
   * the next connection, or their Try again [D98].
   */
  function deliver(run: Runner, start: (id: string, entry: Going) => Promise<void>): Promise<void> {
    delivering ??= (async () => {
      for (const { id, entry } of uncertain.offline()) {
        asked.set(entry.cid, connection());
        await (entry.kind === "start" ? start(id, entry) : again(run, id, entry));
        const now = keptOf(id, entry.cid);
        if (now?.offline || now?.stuck !== undefined) return;
      }
    })().finally(() => (delivering = null));
    return delivering;
  }

  return { asked, keep, go, answered, adopt, again, discard, sendMessage, handOver, deliver };
}

export const sends = (list: readonly Going[]) => list.filter((each) => each.kind === "send" && !each.removing);
