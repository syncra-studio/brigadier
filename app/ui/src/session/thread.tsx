import { createContext, use, useLayoutEffect, useMemo, useRef } from "react";

import { SessionOfThread } from "../accounts/limit";
import { WorkingLine } from "../components/thread/work";
import { DrawBoundary } from "../components/thread/error-state";
import { ParentName } from "../components/thread/cards";
import { PARENT } from "../../../shared/cards";
import { statusLineOf } from "../../../shared/thread-rows";
import { openThreads, PaneHere, type Row, useDaemonStatus, useSteadyRow, useThreadStatus } from "../daemon";
import { StartingBubble, StartingLine, StartingSetup } from "../home/home";
import { useStart } from "../home/start";
import { Chat } from "../icons";
import { cx } from "../components/cx";
import { EmptyState } from "../components/empty-state";
import { ArchivedPage } from "../sessions/archived";
import { ArrivingBubbles, useArriving } from "../peers/live";
import { SessionComposer } from "./composer";
import { SentBubbles, useSending } from "./sent";
import { ThreadDrop } from "./files";
import { RewindProvider } from "./rewind";
import { answeringOf } from "./decisions";
import { PendingModelLine, useModelPick } from "./model";
import { StarAsk, useStar } from "./star";
import { PendingSideLines, useSidePending } from "./side";
import { TabbedMain } from "../shell/tab-views";
import { useSettings } from "../settings/api";
import { RunBar, SetupBar } from "../scheduled/bar";
import { Thread, type ThreadHandle } from "../thread/thread";

/** Rust's rows, with the sessions Home is still starting [D30]. */
export const RowsHere = createContext<Row[] | undefined>(undefined);

/** One session's row, as RowsHere has it while Home is still starting it. */
export function useRowHere(id: string | undefined): Row | undefined {
  const row = useSteadyRow(id);
  return (useStart(id ?? "") && use(RowsHere)?.find((each) => each.id === id)) || row;
}

// One session's thread, straight from Rust's fold [D64, D65]; the view draws it, with no folding here.
export function SessionThread({ id }: { id: string }) {
  const offline = useDaemonStatus().daemon === null;
  const row = useRowHere(id);
  const parent = useSteadyRow(row?.worker?.parent);
  const thread = useRef<ThreadHandle>(null);
  // Before the paint, and the Thread waits for it below: a new one never starts on the last session's rows.
  // In a split, the split opens them all together (splits/panes.tsx).
  const pane = use(PaneHere);
  useLayoutEffect(() => (pane === undefined ? openThreads([id], id) : undefined), [id, pane]);
  const threadStatus = useThreadStatus();
  const sending = useSending(id);
  const sides = useSidePending(id);
  const full = useSettings().value?.thread_width === "full";
  const arriving = useArriving(id, answeringOf(id));
  const picking = useModelPick(id);
  // The agent's own retry, stall or safety hold, in its words' place (D487).
  const status = statusLineOf(row);
  const line = status && <WorkingLine state={status.live ? "live" : "stalled"}>{status.words}</WorkingLine>;
  // Started from Home and not made yet: "not found" means "not yet" [D30].
  const starting = useStart(id);
  const star = useStar(id, row, Boolean(status) || sending || Boolean(starting) || arriving.length > 0);
  const missing = threadStatus.endsWith("\0missing") && !starting;
  const sessionCtx = useMemo(() => ({ id, offline, reset: row?.reset }), [id, offline, row?.reset]);
  return (
    <TabbedMain owner={id}>
        <div className="flex min-h-0 flex-1">
          {missing ? (
            <EmptyState variant="centered" icon={Chat} title="This conversation isn’t available" detail="Brigadier has no conversation by this name. Pick another in the sidebar." className="m-auto" />
          ) : (
            <SessionOfThread value={sessionCtx}>
            <div className={cx("flex min-h-0 min-w-0 flex-1 flex-col", full && "reading-full", offline && "opacity-disabled")}>
              {pane !== undefined && row?.schedule && <RunBar id={row.schedule} />}
              {row?.scheduling && <SetupBar />}
              {/* A load error leaves the thread's place empty: its notice and Retry are on the composer's rail. */}
              {/* Fresh for each session [D490], keyed apart from the composer beside it: React loses one of two siblings sharing a key, and its rows stay on screen. */}
              <DrawBoundary key={`thread:${id}`} summary="This conversation couldn’t be shown" className="mx-auto min-h-0 w-full max-w-reading flex-1 px-6 pt-8">
              <ThreadDrop owner={id}>
                {/* Archived, its page takes the thread's place; new sessions keep their pending message [D487, D458]. */}
                {row?.archived ? (
                  <ArchivedPage row={row} />
                ) : threadStatus.endsWith("\0error") ? null : (starting || threadStatus.startsWith(`${id}\0`)) && (
                  /* A worker's asks name the session that answers them [D131]. */
                  <ParentName value={parent?.title || PARENT}>
                  <RewindProvider key={id} id={id} row={row} offline={offline}>
                  <Thread
                    key={id}
                    id={id}
                    ref={thread}
                    source={answeringOf(id)}
                    footer={
                      (line || sending || starting || sides || picking || arriving.length > 0 || star) && (
                        <>
                          <StartingBubble id={id} />
                          <StartingSetup id={id} />
                          <StartingLine id={id} />
                          {line}
                          <SentBubbles id={id} />
                          <ArrivingBubbles list={arriving} />
                          <PendingSideLines source={id} />
                          <PendingModelLine id={id} />
                          {star && <StarAsk />}
                        </>
                      )
                    }
                  />
                  </RewindProvider>
                  </ParentName>
                )}
              </ThreadDrop>
              </DrawBoundary>
              {/* A follow-up waits for the start to land, never sent to a session Rust hasn't made [D30]. */}
              {!row?.archived && <SessionComposer key={id} onSent={(cid) => thread.current?.sent(cid)} id={id} row={row} offline={offline} isolated blocked={starting && starting.outcome !== "delivered" ? "Starting…" : undefined} />}
            </div>
            </SessionOfThread>
          )}
        </div>
    </TabbedMain>
  );
}
