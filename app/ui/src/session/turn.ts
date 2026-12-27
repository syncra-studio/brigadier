import { useSyncExternalStore } from "react";

import { turnState } from "../../../shared/session/turn";
import { answeredRow, effectiveMark, type LiveTurn, liveTurnOf } from "../../../shared/sidebar";
import { CHAT, useTabs } from "../shell/tab-store";
import type { Mark, SessionRow } from "../sidebar/words";
import type { Source } from "../thread/thread";
import type { ComposerRow } from "./composer";
import { answeringSource, hasAnsweredCards } from "./decisions";
import { sends } from "../../../shared/session/sent";
import { goingOf, uncertain } from "./uncertain";

const NOOP_SUBSCRIBE = () => () => {};
const NO_LIVE = (): LiveTurn => "";
const FALSE = () => false;

/** The thread's newest turn when the thread is session `id`'s and holds its newest turns. */
const newest = (id: string, source: Source) => {
  const thread = source.get();
  return thread?.id === id && thread.after === null ? thread.turns.at(-1) : undefined;
};

/** The session's turn as its thread shows it (app/shared/session/turn.ts), its thread followed. */
export function useTurn(id: string, row: ComposerRow | undefined, source: Source, sending: boolean) {
  // Compact primitive snapshot so heardAt updates on streaming tokens never re-render SessionComposer.
  const snap = useSyncExternalStore(source.subscribe, () => {
    const turn = newest(id, source);
    return turn ? `${turn.status}\0${turn.held ? 1 : 0}\0${turn.stopping ? 1 : 0}\0${JSON.stringify(turn.waits ?? null)}` : "";
  });
  const [status, held, stopping, on] = snap ? snap.split("\0") : [];
  const state = turnState(snap ? ({ status, held: held === "1", stopping: stopping === "1", waits: JSON.parse(on!) ?? undefined } as Parameters<typeof turnState>[0]) : undefined, row, sending);
  return { ...state, stopping: state.stopping || row?.queue?.stopping === true };
}

/**
 * The mark a row or Chat tab draws [D173]. Only the active session subscribes to the live thread, sends and
 * tabs, so inactive sidebar rows do zero work during streaming. Both the sidebar row and the tabbar Chat tab
 * share this exact rule:
 * - working (spinner): open turn, sending, or active subagents / workers / mockup
 * - needs / amber / unread (blue dot): question/approval/card, failure, or unseen reply/news
 * - background (grey dot): background processes or monitorings when nothing else is happening
 */
export function useMark(row: SessionRow, active: boolean): Mark {
  // Compact primitive snapshot so streaming token deltas never re-render the row or Chat tab.
  const live = useSyncExternalStore(
    active ? answeringSource.subscribe : NOOP_SUBSCRIBE,
    active
      ? () => {
          const thread = answeringSource.get();
          return thread?.id === row.id ? liveTurnOf(thread) : "";
        }
      : NO_LIVE,
  );
  const sending = useSyncExternalStore(
    active ? uncertain.subscribe : NOOP_SUBSCRIBE,
    active ? () => sends(goingOf(row.id)).some((each) => each.stuck === undefined) : FALSE,
  );
  const tabs = useTabs(active ? row.id : "");
  const chatInFront = tabs.active === CHAT || tabs.tabs.find((tab) => tab.id === tabs.active)?.kind === "mockups";
  if (!active) return row.mark;
  return effectiveMark(row, { live, sending, answered: answeredRow(row, () => hasAnsweredCards(row.id)) !== row, inFront: chatInFront });
}
