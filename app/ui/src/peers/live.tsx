import { type ReactNode, useState, useSyncExternalStore } from "react";

import { useSteadyRow, useThreadId } from "../daemon";
import { run } from "../onboarding/api";
import type { ComposerRow } from "../session/composer";
import { inThread } from "../session/queued";
import { leavePlace } from "../sidebar/in-place";
import type { Item } from "../thread/item";
import type { Source } from "../thread/thread";
import { PeerMessageBlock } from "./message";
import { HopStopRow, PeerOpen, PeerSentRow, SessionSentRow } from "./rows";
import { type PeerRef, peerOf, peerRowState, UNKNOWN_SESSION } from "./words";

/*
 * 4.2's peer rows on Rust's thread items [D2034, D3014]: the sender's `peer` row, folded by Rust from its notes, and
 * the receiver's bubble (a message with origin `peer`). Names come from the rows; a session the app no longer has
 * reads "a session".
 */

type PeerItem = Extract<Item, { kind: "peer" }>;

const open = (session: string) => {
  leavePlace();
  location.hash = `#thread/${encodeURIComponent(session)}`;
};

function usePeer(session: string | null): PeerRef | null {
  const row = useSteadyRow(session ?? undefined);
  return session === null ? null : peerOf(session, row ? [row] : []);
}

const Opens = ({ children }: { children: ReactNode }) => <PeerOpen.Provider value={open}>{children}</PeerOpen.Provider>;

/** A message the hop or rate limit held: Send anyway, once; refused, why, and it can be tried again. */
function HopStop({ mid, words }: { mid: string; words: string }) {
  const session = useThreadId() ?? "";
  const [state, setState] = useState<{ busy: boolean; error?: string }>({ busy: false });
  const send = () => {
    if (state.busy || !session) return;
    setState({ busy: true });
    // Taken, it stays busy till Rust's row moves on.
    run(["peers", session, "send", mid]).catch((error: Error) => setState({ busy: false, error: error.message || "Refused" }));
  };
  return <HopStopRow words={words} busy={state.busy || !session} error={state.error} onSend={send} />;
}

/** A message this session's agent sent another: "Messaged Docs: …", its wait, or the stop row and Send anyway. */
export function PeerRow({ item }: { item: PeerItem }) {
  const to = usePeer(item.to);
  const ref = to ?? { session: item.to, title: UNKNOWN_SESSION, gone: true };
  const row = peerRowState(item, ref);
  if (row.kind === "stopped") return <HopStop mid={item.mid} words={row.words} />;
  return (
    <Opens>
      {row.kind === "send" ? <SessionSentRow keep={item.id} to={to} state={row.state} text={item.text} refused={row.why} /> : <PeerSentRow keep={item.id} text={item.text} exchange={row.exchange} />}
    </Opens>
  );
}

/** Another session's message in this thread: the user's bubble, captioned with who sent it; never the user [D2034]. */
export function PeerBubble({ from, text, at, waiting }: { from: string; text: string; at: number; waiting?: boolean }) {
  const session = useThreadId();
  const parent = useSteadyRow(from)?.worker?.parent;
  const worker = parent !== undefined && parent === session;
  return (
    <Opens>
      <PeerMessageBlock from={usePeer(from)} text={text} at={at} worker={worker} waiting={waiting} />
    </Opens>
  );
}

const NO_ARRIVING: NonNullable<ComposerRow["arriving"]> = [];

/** Other sessions' messages `id`'s agent hasn't got yet, less those its thread or queue shows. */
export function useArriving(id: string, source: Source) {
  const row: ComposerRow | undefined = useSteadyRow(id);
  const arriving = row?.arriving;
  const shownKey = useSyncExternalStore(source.subscribe, () => {
    if (!arriving?.length) return "";
    const shown = inThread(source.get());
    return arriving.filter((each) => shown.has(each.id)).map((each) => each.id).join("\0");
  });
  if (!arriving?.length) return NO_ARRIVING;
  const shown = new Set(shownKey ? shownKey.split("\0") : []);
  return arriving.filter((each) => !shown.has(each.id) && !row?.queue?.items.some((item) => item.id === each.id));
}

/** Those messages, waiting under the thread's last row till each one's own takes its place. */
export function ArrivingBubbles({ list }: { list: ReturnType<typeof useArriving> }) {
  if (list.length === 0) return null;
  return (
    // Rust's rows' gaps, as SentBubbles'.
    <div className="flex flex-col gap-6 pt-2 in-data-footer:gap-8 in-data-first:pt-0 in-data-rows:pt-5">
      {list.map((each) => (
        <PeerBubble key={each.id} from={each.from} text={each.text} at={each.at} waiting />
      ))}
    </div>
  );
}
