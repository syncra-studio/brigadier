import { useSyncExternalStore } from "react";

import { hasBackground } from "../../../shared/rows";
import { turnState } from "../../../shared/session/turn";
import { CHAT, useTabs } from "../shell/tab-store";
import { keptUnread } from "../sidebar/actions";
import type { Mark, SessionRow } from "../sidebar/words";
import type { Source } from "../thread/thread";
import type { ComposerRow } from "./composer";
import { answeringSource, hasAnsweredCards, hasLiveCard } from "./decisions";
import { sends } from "../../../shared/session/sent";
import { goingOf, uncertain } from "./uncertain";

const NOOP_SUBSCRIBE = () => () => {};
const NO_SNAP = () => undefined;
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
    return turn ? `${turn.status}\0${turn.held ? 1 : 0}\0${turn.stopping ? 1 : 0}` : "";
  });
  const [status, held, stopping] = snap ? snap.split("\0") : [];
  const state = turnState(snap ? ({ status, held: held === "1", stopping: stopping === "1" } as Parameters<typeof turnState>[0]) : undefined, row, sending);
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
          if (!thread || thread.id !== row.id || thread.after !== null) return "";
          if (hasLiveCard(thread)) return "card";
          const turn = thread.turns.at(-1);
          return turn && !turn.quiet ? (turn.status === "running" || turn.held ? "running" : "ended") : "";
        }
      : NO_SNAP,
  );
  const sending = useSyncExternalStore(
    active ? uncertain.subscribe : NOOP_SUBSCRIBE,
    active ? () => sends(goingOf(row.id)).some((each) => each.stuck === undefined) : FALSE,
  );
  // Marked unread while open, it shows so till another is opened.
  const kept = keptUnread.use() === row.id;
  const tabs = useTabs(active ? row.id : "");
  const chatInFront = (tabs.active === CHAT || tabs.tabs.find((tab) => tab.id === tabs.active)?.kind === "mockups") && !kept;
  if (!active) return row.mark;
  if (sending) return "working";
  if (live === "card") return "needs";
  const answered = row.mark === "needs" && row.state === "waiting_answer" && !row.workerNeeds && hasAnsweredCards(row.id);
  if (row.mark === "needs" && !answered) return "needs";
  if (live === "running") return "working";
  if (row.mark === "working") {
    // Lead's own turn ended in the thread before Rust's row updated; never suppress while subagents, workers or auto-switch run.
    const endedOwn =
      live === "ended" &&
      row.running === true &&
      !row.holding &&
      !row.workersBusy &&
      !["limited", "out_of_credits", "unresumable"].includes(row.state);
    return endedOwn ? (hasBackground(row) ? "background" : null) : "working";
  }
  if (row.mark === "amber") return "amber";
  if (row.mark === "unread") {
    if (chatInFront) return hasBackground(row) ? "background" : null;
    return "unread";
  }
  if (answered) return hasBackground(row) ? "background" : null;
  return row.mark;
}
