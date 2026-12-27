/*
 * How messages between sessions read in the thread, as the old app's peerWords [D3014]: the sender's row of what it
 * sent and how it waited, the receiver's caption. Words only; Rust holds the records.
 */

import type { Item } from "./thread";

/** A session a row names: its id and title, the message the row opens it at, and `gone` once deleted. */
export type PeerRef = { session: string; title: string; message?: string; gone?: boolean };

/** A row's words: plain text, and the sessions it names, each a link. */
export type WordPart = string | PeerRef;

/** How a message stands; wave 4 never holds one for the user's OK (approving `brigadier` is always safe, D2026). */
type PeerState = { type: "pending" | "delivered" | "seen" | "replied" | "declined" } | { type: "refused" | "dropped"; reason: string };

export type PeerSend = PeerRef & { state: PeerState };

type Status = "inProgress" | "completed";

/** What one row of messages and waits stands at: what it sent, its waits, whose replies they took, whom it still waits for. */
export type Exchange = {
  sends: readonly PeerSend[];
  waits: readonly Status[];
  received: readonly PeerRef[];
  waitingOn: readonly PeerRef[];
  /** Just sent, nothing after it yet: it still reads as sending, so the wait that usually follows takes it over. */
  going?: boolean;
};

/** A session the app no longer has (deleted): named plainly. */
export const UNKNOWN_SESSION = "a chat";

/** A session by its id, named from the app's rows: "New session" till it has a title, "a session" once it's gone. */
export function peerOf(session: string, rows: readonly { id: string; title: string }[]): PeerRef {
  const row = rows.find((r) => r.id === session);
  return row ? { session, title: row.title || "New chat" } : { session, title: UNKNOWN_SESSION, gone: true };
}

/** "A", "A and B", "A, B and C": each session once. */
function named(refs: readonly PeerRef[]): WordPart[] {
  const once = refs.filter((ref, index) => refs.findIndex((other) => other.session === ref.session) === index);
  return once.flatMap((ref, index): WordPart[] => (index === 0 ? [ref] : [index === once.length - 1 ? " and " : ", ", ref]));
}

const messages = (sends: readonly unknown[]) => (sends.length === 1 ? "message" : "messages");

/** Whether a message went (or goes now) to its receiver. */
const went = (state: PeerState) => state.type === "pending" || state.type === "delivered" || state.type === "seen" || state.type === "replied";

/** The words of a row of messages and waits, and how it stands: "Sent message to Docs, waited for its reply". */
export function exchangeWords({ sends, waits, received, waitingOn, going = false }: Exchange): { parts: WordPart[]; status: Status; waiting: boolean } {
  const sending = sends.filter((send) => send.state.type === "pending");
  if (sending.length > 0) return { parts: [`Sending ${messages(sending)} to `, ...named(sending)], status: "inProgress", waiting: false };
  const sent = sends.filter((send) => went(send.state));
  if (going && waits.length === 0 && sent.length > 0 && sent.length === sends.length) {
    return { parts: [`Sending ${messages(sent)} to `, ...named(sent)], status: "inProgress", waiting: false };
  }
  if (waits.includes("inProgress")) {
    const on = waitingOn.length > 0 ? waitingOn : sent;
    return { parts: on.length > 0 ? ["Waiting for ", ...named(on), " to reply"] : ["Waiting for replies"], status: "inProgress", waiting: true };
  }
  const clauses: WordPart[][] = [];
  if (sent.length > 0) clauses.push([`Sent ${messages(sent)} to `, ...named(sent)]);
  const declined = sends.filter((send) => send.state.type === "declined");
  if (declined.length > 0) clauses.push([`Didn’t send ${messages(declined)} to `, ...named(declined)]);
  const failed = sends.filter((send) => send.state.type === "refused" || send.state.type === "dropped");
  if (failed.length > 0) clauses.push([`Couldn’t send ${messages(failed)} to `, ...named(failed)]);
  if (waits.length > 0) clauses.push(waited(sent, received));
  return { parts: clauses.flatMap((clause, index) => (index === 0 ? clause : [", ", ...lower(clause)])), status: "completed", waiting: false };
}

/** The clause of a row's waits once they are over. */
function waited(sent: readonly PeerRef[], received: readonly PeerRef[]): WordPart[] {
  const sessions = (refs: readonly PeerRef[]) => new Set(refs.map((ref) => ref.session));
  if (received.length === 0) return ["Waited; no reply yet"];
  const all = sessions(received);
  if ([...sessions(sent)].every((session) => all.has(session))) return [all.size === 1 ? "Waited for its reply" : "Waited for their replies"];
  return all.size === 1 ? ["Waited for a reply from ", ...named(received)] : ["Waited for replies from ", ...named(received)];
}

/** A clause after the first: its first word in lower case. */
function lower(clause: WordPart[]): WordPart[] {
  const [first, ...rest] = clause;
  return typeof first === "string" ? [first.charAt(0).toLowerCase() + first.slice(1), ...rest] : clause;
}

/** How a message the thread's own `brigadier send` gave another session stands. */
export type SessionSendState = "sending" | "sent" | "declined" | "refused" | "uncertain" | "stopped";

/** The words before the session a `brigadier send` row names. */
export function sessionSendWords(state: SessionSendState): string {
  switch (state) {
    case "sending":
      return "Messaging ";
    case "sent":
      return "Messaged ";
    case "declined":
      return "Didn’t send message to ";
    case "refused":
      return "Couldn’t send message to ";
    // Proposed: logged in its session, never proven taken, and never sent again by itself [D54, D82].
    case "uncertain":
      return "Couldn’t confirm message to ";
    case "stopped":
      return "Stopped message to ";
  }
}

/** The caption over a message another session sent: "Sent by API work from another session"; one of this session's
 * workers, "Sent by API work, a worker of this session" [D394]; one this app doesn't know, "Sent from another chat". */
export const sentByCaption = (title: string, worker = false) => (title === UNKNOWN_SESSION ? "Sent from another chat" : `Sent by ${title}${worker ? ", a worker of this chat" : " from another chat"}`);

/** Proposed: why a message reads uncertain. */
export const UNSURE = "Its chat didn’t confirm it, so it wasn’t sent again.";

/** Why a message was stopped, after what it said, and the button that lets it through. */
export const stoppedWhy = (why: string | null) => (why === "rate" ? "20 messages a minute" : "8 hops");
export const SEND_ANYWAY = "Send anyway";

type PeerItem = Extract<Item, { kind: "peer" }>;

/** A `--wait` send's row as one exchange: its send, its wait, the reply it took; `ref` names the receiver. */
export function peerExchange(item: PeerItem, ref: PeerRef): Exchange {
  const send: PeerState =
    item.state === "sending"
      ? { type: "pending" }
      : item.state === "dropped" || item.state === "uncertain"
        ? { type: "refused", reason: item.why ?? UNSURE }
        : { type: item.waited === "replied" ? "replied" : "delivered" };
  return {
    sends: [{ ...ref, state: send }],
    waits: item.waited === undefined ? (item.state === "sending" ? [] : ["inProgress"]) : ["completed"],
    received: item.waited === "replied" ? [ref] : [],
    waitingOn: item.waited === undefined ? [ref] : [],
  };
}

/**
 * How a sender's `peer` row reads, for both apps: one the hop or rate limit held (`stopped`, with Send anyway), a plain
 * send ("Messaged Docs"), or a `--wait` send's exchange; `why` it didn't go, where it didn't.
 */
export function peerRowState(item: PeerItem, to: PeerRef):
  | { kind: "stopped"; why: string }
  | { kind: "send"; state: SessionSendState; why?: string }
  | { kind: "exchange"; exchange: Exchange; why?: string } {
  if (item.state === "stopped") return { kind: "stopped", why: stoppedWhy(item.why) };
  if (!item.wait || item.state === "refused") {
    const state = item.state === "dropped" ? "refused" : item.state;
    return { kind: "send", state, why: item.why ?? (state === "uncertain" ? UNSURE : undefined) };
  }
  const exchange = peerExchange(item, to);
  const reasons = exchange.sends.flatMap((send) => (send.state.type === "refused" || send.state.type === "dropped" ? [send.state.reason] : []));
  return { kind: "exchange", exchange, why: reasons.length > 0 ? reasons.join("\n") : undefined };
}
