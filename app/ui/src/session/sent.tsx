import { useEffect, useSyncExternalStore } from "react";

import { markSentDrawn } from "../../../shared/arrivals";
import { sends, sendState } from "../../../shared/session/sent";
import { type Draft, plainText } from "../components/composer/draft";
import { showToast } from "../components/toast";
import { SentAttachments } from "../components/composer/attachments";
import { LiveLine, UserBubble, datedAfter } from "../components/thread/message";
import { PendingHeader } from "../components/thread/work";
import { connection, threadSource, useRow } from "../daemon";
import { liveLine } from "../../../shared/session/turn";
import { openAttachment } from "../shell/tab-store";
import { sendDropped } from "../sidebar/actions";
import { sendFailed } from "../thread/follow";
import type { Source } from "../thread/thread";
import { daemonRun, type Runner } from "./composer";
import { drafts } from "./draft";
import { sentTiles } from "./files";
import { type ComposerRow, inThread } from "./queued";
import { flagOf, forget, type Going, uncertain, useGoingOf } from "./uncertain";

export { addArgs, draftArgs, sendOp } from "../../../shared/session/sent";

/** This Mac's sends (app/shared/session/sent.ts), each on the connection it went on, read then: daemon.ts may still be loading here. */
const sending = sendState(uncertain, drafts, { connection: () => connection(), sendFailed: (cid, queued) => (sendFailed(cid), queued || sendDropped(cid)), told: (why) => showToast(why, { tone: "error" }) });
export const { keep, go, answered, adopt, again, discard, sendMessage } = sending;

/** Session `id`'s messages Rust may not hold, handed to it on each new connection (app/shared/session/sent.ts). */
export function useHanding(id: string, daemon: unknown, run: Runner): void {
  const mine = useGoingOf(id);
  useEffect(() => {
    if (daemon) sending.handOver(run, id, mine, daemon);
  });
}

/** Whether the session has messages on their way (so the thread's footer shows them); `useOnItsWay` counts none stuck, which wait on Try again, so nothing spins for them. */
export const useSending = (id: string) => sends(useGoingOf(id)).length > 0;
export const useOnItsWay = (id: string) => sends(useGoingOf(id)).some((each) => each.stuck === undefined);

/** The messages on their way, under the thread's last row. */
export function SentBubbles({ id, source = threadSource, run = daemonRun, hover = false }: { id: string; source?: Source; run?: Runner; /** Actions only on hover: the worker panel's, whose rows draw none. */ hover?: boolean }) {
  const list = sends(useGoingOf(id));
  const session = useSyncExternalStore(source.subscribe, source.get);
  const done = (each: Going) => inThread(session).has(each.cid);
  useEffect(() => {
    for (const each of list.filter(done)) forget(id, each.cid);
  });
  // Rust's queue may show a send it queued instead before its answer comes: the queue's row, never both [D30].
  const row: ComposerRow | undefined = useRow(id);
  const queued = row?.queue?.items;
  const shown = list.filter((each) => !done(each) && !queued?.some((item) => item.id === each.cid));
  // Its own Thinking only when the thread draws none: a running or held turn's line is the thread's, by Rust's state [D170].
  const last = session?.turns.at(-1);
  const line = last?.status === "running" || (last?.held && row?.holding) ? null : liveLine(row?.state, row?.optimizing);
  if (shown.length === 0) return null;
  // Dated as their rows will be (after the thread's last message, or the bubble before), so a row takes its place without a shift.
  let previous: { sentAt?: number } | undefined = session?.items.findLast((item) => item.kind === "message");
  return (
    // In the thread's footer (its pt-3 under rows, pt-8 as the first row), Rust's rows' gaps (rows.tsx) and Thinking 12 under, so a row takes a bubble's place without a shift.
    <div className="flex flex-col gap-6 pt-2 in-data-footer:gap-8 in-data-first:pt-0 in-data-rows:pt-5">
      {shown.map((each) => {
        markSentDrawn(each.cid);
        const dated = datedAfter(previous, each.at);
        previous = { sentAt: each.at };
        const parts = flagOf(each.op, "--parts");
        const draft = parts ? (JSON.parse(parts) as Draft) : each.draft;
        // Its tiles above, as its row will have them; what's in its words shows there as a chip.
        const files = sentTiles(id, draft.attachmentIds);
        return (
          <UserBubble
            key={each.cid}
            keep={each.cid}
            text={(each.op[0] === "send" ? each.op[2] : undefined) ?? plainText(each.draft.parts)}
            time={each.at} older={hover || each !== shown.at(-1)}
            dated={dated}
            steer={last?.status === "running" && each.stuck === undefined}
            owner={id}
            files={files.length > 0 && <SentAttachments files={files} onOpen={(file) => openAttachment(id, file.id, file.name)} />}
            parts={draft.parts}
            failed={each.stuck}
            maybe={each.reached !== false}
            onRetry={each.op.length > 0 ? () => void again(run, id, each) : undefined}
            // One that may have reached its agent is only tried again, under its id [C75].
            onDiscard={each.reached !== false ? undefined : () => discard(run, id, each)}
            rewind={each.stuck === undefined || each.reached !== false ? undefined : { open: () => discard(run, id, each, true) }}
          />
        );
      })}
      {shown.at(-1)!.stuck === undefined && line && (
        <div className="flex flex-col gap-3 in-data-footer:-mt-5">
          {/* The worker panel has one header over it all; a block still open takes the message in. */}
          {!hover && !last?.waits && <PendingHeader cid={shown.at(-1)!.cid} />}
          <LiveLine line={line} turn={shown.at(-1)!.cid} />
        </div>
      )}
    </div>
  );
}
