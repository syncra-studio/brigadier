// Where a typed message goes, one rule for both composers.
import type { PendingQuestion } from "../cards";

/** How a message goes: at once, or while a turn runs, queued after it or steered into it. */
type SendMode = "now" | "queue" | "steer";

/** The way a send goes: while a turn runs Enter queues, ⌘Enter (`other`) steers where the agent can [D65 Q7]. */
export function sendMode(running: boolean, other: boolean, canSteer: boolean): SendMode {
  if (!running) return "now";
  return other && canSteer ? "steer" : "queue";
}

/**
 * Where this session's typed message goes. A question card that takes words (`card`) gets it as its answer; an explicit
 * steer, an edited queued message and a command of the agent's own (`command`) leave the card open [D54].
 * `offline`: sent on delivery, Rust queues it if a turn runs [D98]. `held`: a paused worker's waits till Resume [D3041].
 */
export function sendWay(now: { card: boolean; editing: boolean; command: boolean; other: boolean; canSteer: boolean; running: boolean; held: boolean; offline?: boolean }): "answer" | SendMode {
  const canSteer = now.canSteer && !now.command;
  if (now.card && !now.editing && !now.command && !(now.other && canSteer)) return "answer";
  if (now.offline) return "now";
  return now.held ? "queue" : sendMode(now.running, now.other, canSteer);
}

/** With no question card on screen, the session's own that typed words answer: the one last shown, else its first that `takes` them. */
export const ownCard = <T extends PendingQuestion>(shown: T | undefined, all: readonly T[], takes: (card: T) => boolean): T | undefined =>
  [shown, ...all].find((card) => card && !card.held && !(card as { session?: string }).session && takes(card));
