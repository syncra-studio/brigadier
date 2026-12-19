// New chat's starts, as the desktop's home/start.ts [D30, D186, C65]: a send makes the session's id here, opens its
// thread at once on the message, and signs and runs `start` behind it. The thread shows the message from here, Starting…
// under it, until Rust's session holds it; Rust's row coming in, or the start delivered, asks the thread again. Refused
// before it ran, or given back, its words are the Home draft's again and New chat opens on them with why; otherwise the
// message stays with why and Try again (the same command and ids) and Discard (Rust's `drop`). Nothing goes again by itself.
import { useEffect, useSyncExternalStore } from "react";
import { store } from "../../../app/shared/store";
import { inThread } from "../../../app/shared/session/queued";
import type { Session } from "../../../app/shared/thread";
import { failure } from "../../../app/shared/session/run";
import { flagOf, type Going, loggedWhy, startOutcome } from "../../../app/shared/session/uncertain";
import { signed } from "../act/act";
import { macNow } from "../link";
import { lostReply } from "../compose/parts";
import { forMac, startDelivery } from "../compose/state";
import { closeThread, lists, openThread, thread } from "../mac/mac";

/** The New chat a start came from, which its words go back to. */
export type Where = { project?: string; folder?: string; name: string };
export type Starting = {
  id: string;
  pk: string;
  /** Its Home draft's key. */
  key: string;
  where: Where;
  worktree?: { base: string; cli: string | null };
  entry: Going;
  /** Signed and sent, no reply yet. */
  asking: boolean;
  /** Why it didn't go, or (`logged`) why its agent didn't confirm it. */
  error?: string;
  logged?: boolean;
  delivered?: boolean;
  /** Its words are New chat's again: the thread goes back there. */
  back?: boolean;
  busy?: boolean;
};

const starting = store<ReadonlyMap<string, Starting>>(new Map());
/** The starts this phone shows, by session id. */
export const starts = starting;
const get = (id: string) => starting.get().get(id);
function put(id: string, change: Partial<Starting> | null) {
  const now = get(id);
  if (!now && change) return;
  const next = new Map(starting.get());
  if (change === null) next.delete(id);
  else next.set(id, { ...now!, ...change });
  starting.set(next);
}
export const textOf = (op: readonly string[]) => flagOf(op, "--text") ?? "";
export const titleOf = (op: readonly string[]) => textOf(op).split("\n")[0]!.slice(0, 80);

/**
 * A kept start as the phone sends it: one the Mac's book brought back is its stored command (`--home` or `--slot` in
 * it, its draft not), so those go and its draft comes back; its session and command ids stay.
 */
export function phoneOp({ op, draft, rev }: Going): string[] {
  const out = op.slice(0, 2);
  for (let i = 2; i < op.length; i++) {
    if (op[i] === "--text") out.push(op[i]!, op[++i] ?? "");
    else if (["--home", "--slot", "--draft", "--draft-rev"].includes(op[i]!)) i++;
    else out.push(op[i]!);
  }
  return [...out, "--draft", JSON.stringify({ parts: draft.parts, attachmentIds: draft.attachmentIds }), ...(typeof rev === "number" ? ["--draft-rev", String(rev)] : [])];
}

/** The open thread, if it's this start's and Rust hadn't it yet, asked again: once its row is in, and once delivered [D40]. */
function reopen(id: string) {
  const open = thread.get();
  if (open?.id !== id || open.status === "ready") return;
  closeThread();
  openThread(id, get(id)?.pk);
}

/** A start's reply, read by its outcome as the desktop's `land`, never by the session merely existing. `fresh`: just from the field. */
function land(id: string, fresh: boolean, reply: Record<string, any> | null) {
  const now = get(id);
  if (!now) return;
  const { run, drafts, uncertain } = forMac(now.pk);
  const { key, entry } = now;
  const { cid } = entry;
  // A lost answer isn't a refusal. The signed start may already be in the Mac's log.
  if (reply && (lostReply(reply) || reply.error === "timeout" || reply.error === "bad_reply")) {
    const stuck = lostReply(reply) ? "The connection to your computer ended before it answered, so it may have started." : failure(reply);
    uncertain.markGoing(key, cid, { stuck, booked: entry.booked || reply.unsettled === true || !!reply.session, reached: entry.reached, left: reply.left === true });
    return put(id, { asking: false, error: stuck });
  }
  // Not sent (not signed), or refused before it ran (not from the phone, turned off).
  const ran = reply && (reply.ok || reply.given_back || reply.went || reply.result !== undefined || "logged" in reply || reply.unsettled || reply.session || reply.left);
  if (!ran) {
    // Just from the field: its words go back there, above what's typed since, and New chat says why.
    if (fresh) return (drafts.takeBack(run, key, { cid, ...entry.draft, error: reply ? failure(reply) : undefined }), put(id, { back: true }));
    if (reply) uncertain.markGoing(key, cid, { stuck: failure(reply) });
    return put(id, { asking: false, error: reply ? failure(reply) : now.error });
  }
  switch (startOutcome(reply)) {
    case "back":
      // Its session is gone, Rust says: its words are this draft's again, above what's typed, once whichever way they come.
      if (reply.again || !Array.isArray(reply.parts)) {
        uncertain.forget(key, cid);
        drafts.resyncDraft(run, key);
      } else drafts.takeBack(run, key, { cid: reply.cid ?? cid, parts: reply.parts, attachmentIds: reply.attachmentIds ?? [], error: reply.ok ? undefined : failure(reply), typed: reply.typed });
      return put(id, { back: true });
    case "went":
    case "delivered":
      uncertain.forget(key, cid);
      put(id, { asking: false, error: undefined, delivered: true });
      return reopen(id);
    // In its session's log, its agent not confirming it: the thread shows why, and Try again is Rust's recover.
    case "logged":
      uncertain.forget(key, cid);
      return put(id, { asking: false, logged: true, error: loggedWhy(reply) });
  }
  uncertain.markGoing(key, cid, { stuck: failure(reply), booked: entry.booked || reply.unsettled === true || !!reply.session, reached: reply.unsettled === true, left: reply.left === true });
  put(id, { asking: false, error: failure(reply) });
}

/** Signs and sends `entry`'s start, its thread already open on it; `fresh`, just from the field. */
function go(id: string, fresh: boolean) {
  const now = get(id)!;
  put(id, { asking: true, error: undefined, logged: false, entry: { ...now.entry, offline: undefined } });
  // Sent now, it's no longer the one waiting for its computer.
  forMac(now.pk).uncertain.markGoing(now.key, now.entry.cid, { offline: undefined });
  return signed(fresh ? now.entry.op : phoneOp(now.entry)).then((reply) => land(id, fresh, reply));
}

/** A start kept in `key`'s draft: its thread shows it from now; `send`, signed and sent now (else it waits for its computer). */
export function begin(pk: string, key: string, where: Where, entry: Going, send: boolean, worktree?: Starting["worktree"]) {
  const id = entry.op[1]!;
  // One shown already keeps its state: a held start's Try again or Discard from New chat comes here too.
  if (!get(id)) starting.set(new Map(starting.get()).set(id, { id, pk, key, where, worktree, entry, asking: false }));
  if (send) go(id, true);
  return { id, title: titleOf(entry.op) };
}

/** Try again: a logged one is Rust's recover; any other, the same command under the same ids. */
export function again(id: string) {
  const now = get(id);
  if (!now || now.asking) return;
  if (!now.logged) return go(id, false);
  put(id, { asking: true });
  void signed(["recover", id]).then((reply) => {
    if (!reply) return put(id, { asking: false });
    put(id, reply.ok ? { asking: false, logged: false, error: undefined, delivered: true } : { asking: false, error: failure(reply) });
    if (reply.ok) reopen(id);
  });
}

/** Discard: Rust takes the start back (`drop`), its words into New chat's draft; one it never had comes back from here. */
export function discard(id: string) {
  const now = get(id);
  if (!now || now.busy) return;
  const { run, drafts, uncertain, chips, files } = forMac(now.pk);
  const { key, entry } = now;
  if (entry.offline) return (drafts.takeBack(run, key, { cid: entry.cid, ...entry.draft }), put(id, { back: true }));
  put(id, { busy: true });
  const fail = (stuck: string) => (uncertain.markGoing(key, entry.cid, { stuck }), put(id, { busy: false, error: stuck }));
  // What its composer holds is saved before Rust copies it back and deletes the session [C80]; a session not made yet has none.
  const save = async () => {
    if (!lists.get().rows.some((row) => row.id === id)) return true;
    const saved = await chips.flush(id);
    if (saved.ok === false) return (fail(`Couldn't discard it: ${failure(saved)}`), false);
    if (!(await files.flush(id)) || !(await drafts.flushDraft(run, id))) return (fail("Couldn't discard it: the draft or its files couldn't be saved."), false);
    return true;
  };
  void save().then((saved) => void (saved && run(["draft", key, "drop", entry.cid]).then((reply) => {
    put(id, { busy: false });
    if (reply.given_back || reply.went) return land(id, false, reply);
    // None to give back: one whose session is on the Mac went, settled already; one never landed comes from here.
    if (reply.ok && lists.get().rows.some((row) => row.id === id)) return (uncertain.forget(key, entry.cid), put(id, { error: undefined, delivered: true }));
    if (reply.ok) return (drafts.takeBack(run, key, { cid: entry.cid, ...entry.draft }), put(id, { back: true }));
    fail(`Couldn't discard it: ${failure(reply)}`);
  })));
}

/** Its thread holds its message (a new session's only one), so the start is over. */
export const heldIn = (start: Starting, session: Session | null) => inThread(session).has(start.entry.cid) || Boolean(session?.items.some((item) => item.kind === "message"));

/** The open thread's start, if it's one: asks the thread again as Rust's row comes or the start is delivered; given back, goes `back` to New chat on its words. */
export function useStarting(id: string, session: Session | null, back?: (where: Where) => void): Starting | undefined {
  const now = useSyncExternalStore(starting.subscribe, () => get(id));
  const recorded = now && inThread(session).has(now.entry.cid);
  const row = useSyncExternalStore(lists.subscribe, () => lists.get().rows.some((each) => each.id === id));
  useEffect(() => {
    if (now && (row || now.delivered)) reopen(id);
  }, [row, now?.delivered]);
  useEffect(() => {
    if (!now) return;
    if (now.back && back) return (put(id, null), back(now.where));
    // The turn and command reply can arrive in either order. A logged message belongs to
    // the chat, even if the reply is lost. Keep any agent recovery action there.
    if (!recorded) return;
    forMac(now.pk).uncertain.forget(now.key, now.entry.cid);
    if (!now.asking && !now.logged) put(id, null);
  }, [id, now, recorded]);
  return now?.back ? undefined : now;
}

// Home's new chats sent with no connection go as Try again sends one, signed on the computer in front: one for another
// waits for its turn there [D98]. A start this phone shows lands on its thread; one only the Mac's book brought back,
// on its draft.
startDelivery.start = async (pk, key, entry) => {
  if (pk !== macNow()) return;
  const id = entry.op[1]!;
  if (!get(id)) begin(pk, key, { name: "" }, entry, false);
  await go(id, false);
};
