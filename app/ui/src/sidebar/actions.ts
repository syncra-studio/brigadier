import { useEffect, useMemo, useSyncExternalStore } from "react";

import { laidOver, sessionActions } from "../../../shared/session/actions";
import { sentRows } from "../../../shared/session/sent-row";
import { showToast } from "../components/toast";
import { ask } from "../daemon";
import { store } from "../onboarding/api";
import { answersVersion, hasAnsweredCards, subscribeAnswers } from "../session/decisions";
import { goingOf, uncertain } from "../session/uncertain";
import type { SessionRow } from "./words";

/* Pin, place, join, label, rename, seen, archive and restore, shown at once and settled by Rust, as the phone's [D30, D40, D58]. */
const actions = sessionActions(
  (args) => new Promise((done) => ask({ op: "run", args }, done)),
  (words, error) => showToast(words, error ? { tone: "error" } : undefined),
);
export const { pin, place, join, label, archive, restore, rename, seen, snooze } = actions;
/** The open chat the user marked unread: it keeps its dot, and isn't read again, till another is opened. */
export const keptUnread = store<string | null>(null);
export const unread = (row: SessionRow, on: boolean) => (keptUnread.set(on ? row.id : null), actions.unread(row, on));
/** Opens the open session's rename form: its `/rename` [D54]. */
export const askRename = new EventTarget();
/** Makes a new folder in the space showing, its name to type: ⌘K's New folder. */
export const askFolder = new EventTarget();

const moving = sentRows(goingOf);
export const sendDropped = moving.dropped;

/** Answering a session's waiting cards moves it out of Needs you at once until Rust catches up. */
function overlayRow(row: SessionRow): SessionRow {
  const moved = moving.of(row);
  if (moved.mark === "needs" && moved.state === "waiting_answer" && !moved.workerNeeds && hasAnsweredCards(moved.id)) {
    return { ...moved, mark: "working" };
  }
  return moved;
}

/** The rows as they show: Rust's, with each action still going laid over in order, and a send or answer on its way. */
export function useShown(list: SessionRow[] | undefined): SessionRow[] | undefined {
  const pending = useSyncExternalStore(actions.queues.subscribe, actions.queues.get);
  const sentRev = useSyncExternalStore(uncertain.subscribe, uncertain.version);
  const answerRev = useSyncExternalStore(subscribeAnswers, answersVersion);
  useEffect(() => actions.caught(list), [list]);
  return useMemo(() => {
    const base = laidOver(list, pending);
    if (!base) return base;
    let changed = false;
    const next = base.map((row) => {
      const shown = overlayRow(row);
      if (shown !== row) changed = true;
      return shown;
    });
    return changed ? next : base;
  }, [list, pending, sentRev, answerRev]);
}
