// Where a typed message goes, one rule for both composers.
import type { PendingQuestion } from "../cards";

/** How a message goes: at once, or while a turn runs, queued after it or steered into it. */
type SendMode = "now" | "queue" | "steer";

/** What sent it: Enter (the phone's tap), ⌘Enter ("send now"), or the agent's own queue key. The phone's hold is
 * whichever of the two Enter isn't (`holdKey`). */
export type SendKey = "enter" | "now" | "queue";

/** The way a send goes: while a turn runs Enter does as the agent's own CLI does: with a queue key (`queueKey`, from its
 * adapter) it goes into the work, else it waits; ⌘Enter always goes in. Neither where the agent takes none now. */
export function sendMode(running: boolean, key: SendKey, canSteer: boolean, queueKey: string | null | undefined): SendMode {
  if (!running) return "now";
  return canSteer && (key === "now" || (key === "enter" && queueKey)) ? "steer" : "queue";
}
export const holdKey = (queueKey: string | null | undefined): SendKey => (queueKey ? "queue" : "now");

/**
 * Where this session's typed message goes. A question card that takes words (`card`) gets it as its answer; an explicit
 * steer or queue, an edited queued message and a command of the agent's own (`command`) leave the card open [D54].
 * `offline`: sent on delivery, Rust queues it if a turn runs [D98]. `held`: a paused worker's waits till Resume [D3041].
 */
export function sendWay(now: { card: boolean; editing: boolean; command: boolean; key: SendKey; canSteer: boolean; queueKey: string | null | undefined; running: boolean; held: boolean; offline?: boolean }): "answer" | SendMode {
  const canSteer = now.canSteer && !now.command;
  if (now.card && !now.editing && !now.command && !(now.key !== "enter" && canSteer)) return "answer";
  if (now.offline) return "now";
  return now.held ? "queue" : sendMode(now.running, now.key, canSteer, now.queueKey);
}

/** With no question card on screen, the session's own that typed words answer: the one last shown, else its first that `takes` them. */
export const ownCard = <T extends PendingQuestion>(shown: T | undefined, all: readonly T[], takes: (card: T) => boolean): T | undefined =>
  [shown, ...all].find((card) => card && !card.held && !(card as { session?: string }).session && takes(card));
