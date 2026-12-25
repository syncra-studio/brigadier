import { useEffect, useMemo, useSyncExternalStore } from "react";

import { laidOver, sessionActions } from "../../../shared/session/actions";
import { answeredRow, type LiveTurn, liveTurnOf, standsAt } from "../../../shared/sidebar";
import { sends } from "../../../shared/session/sent";
import { sentRows } from "../../../shared/session/sent-row";
import { showToast } from "../components/toast";
import { ask } from "../daemon";
import { answeringSource, answersVersion, hasAnsweredCards, subscribeAnswers } from "../session/decisions";
import { goingOf, uncertain } from "../session/uncertain";
import type { SessionRow } from "./words";

/* Pin, place, join, rename, seen, archive and restore, shown at once and settled by Rust, as the phone's [D30, D40, D58]. */
const actions = sessionActions(
  (args) => new Promise((done) => ask({ op: "run", args }, done)),
  (words, error) => showToast(words, error ? { tone: "error" } : undefined),
);
export const { pin, place, join, archive, restore, rename, seen, snooze } = actions;
/** Opens the open session's rename form: its `/rename` [D54]. */
export const askRename = new EventTarget();
/** Makes a new folder in the space showing, its name to type: ⌘K's New folder. */
export const askFolder = new EventTarget();

const moving = sentRows(goingOf);
export const sendDropped = moving.dropped;

/** Answering a session's waiting cards moves it out of Needs you at once until Rust catches up. */
const overlayRow = (row: SessionRow): SessionRow => answeredRow(moving.of(row), (moved) => hasAnsweredCards(moved.id));

const NOOP_SUBSCRIBE = () => () => {};

/**
 * The rows as they show: Rust's, with each action still going laid over in order, and a send or answer on its way. The
 * open chat (`active`) stands where its icon says, as its thread knows it before Rust's row does.
 */
export function useShown(list: SessionRow[] | undefined, active: string | null = null): SessionRow[] | undefined {
  const pending = useSyncExternalStore(actions.queues.subscribe, actions.queues.get);
  const sentRev = useSyncExternalStore(uncertain.subscribe, uncertain.version);
  const answerRev = useSyncExternalStore(subscribeAnswers, answersVersion);
  // One word, so a streaming token never redraws the list.
  const live = useSyncExternalStore(active ? answeringSource.subscribe : NOOP_SUBSCRIBE, (): LiveTurn => {
    const thread = active ? answeringSource.get() : null;
    return thread?.id === active ? liveTurnOf(thread) : "";
  });
  useEffect(() => actions.caught(list), [list]);
  return useMemo(() => {
    const base = laidOver(list, pending);
    if (!base) return base;
    let changed = false;
    const next = base.map((row) => {
      const over = overlayRow(row);
      const shown = row.id === active ? standsAt(over, live, sends(goingOf(row.id)).some((each) => each.stuck === undefined)) : over;
      if (shown !== row) changed = true;
      return shown;
    });
    return changed ? next : base;
  }, [list, pending, sentRev, answerRev, active, live]);
}
