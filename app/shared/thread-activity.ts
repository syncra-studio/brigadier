// Whether the thread says by itself that its turn works, from its last row.
import { type Line, running } from "./lines";
import { liveLine } from "./session/turn";
import type { Session, Turn } from "./thread";

/** Whether the thread's last row already draws a live working indicator, so Thread shouldn't draw a second one. */
function tailLive(tail: Line | undefined, last: Turn | undefined, reconnectTurn: string | undefined): boolean {
  if (!tail) return false;
  if (tail.type === "setup") return tail.setup.state === "running";
  if (tail.type === "work" || tail.type === "marks") return false;
  if (tail.type === "group" && tail.item.seen) return Boolean(tail.live && running(tail.live));
  if (tail.type === "group") return Boolean(tail.live || (tail.item.run && tail.turn?.status === "running" && !tail.turn.quiet));
  const { item } = tail;
  // Its row stands still while they work.
  if (item.kind === "childAgent") return false;
  if ("over" in tail) return Boolean(tail.pictures?.some(running)) || tailLive(tail.over, last, reconnectTurn);
  if (running(item)) return true;
  if (item.kind === "reasoning" || (item.kind === "message" && item.role === "assistant")) return item.streaming === true;
  if (item.kind === "approval") return item.decision === null;
  if (item.kind === "question") return item.answer === null && !item.withdrawn;
  if (item.kind === "switch") return item.state === "switching";
  if (item.kind === "peer") return item.state === "sending" || (item.wait && item.state === "sent" && !item.waited);
  if (item.kind === "drawing") return item.rev === 0 && !item.failed;
  if (item.kind === "browser_handoff") return item.status === "waiting";
  if (item.kind === "notice" && "reason" in item && item.reason === "failed") return !item.resumed && reconnectTurn === item.turnId;
  return false;
}

/** Show activity until a step, a streaming reply or the session's own status takes over, and while an answered turn is held open. */
export function threadActivity(tail: Line | undefined, last: Turn | undefined, after: Session["after"], row?: { state?: string; holding?: boolean; optimizing?: boolean; reconnect?: { turn: string } | null }) {
  const working = last?.status === "running" || (last?.held === true && row?.holding === true);
  if (after != null || !working || last.quiet || tailLive(tail, last, row?.reconnect?.turn)) return null;
  return liveLine(row?.state, row?.optimizing);
}
