// The Mockups board's view rules and words, for both apps: its card's title and frames, its frames' tags and
// states, its agents' and pins' states. The board itself is Rust's (mockup.ts); each app draws it its own way.
import { boardStatus, type Board, type BoardAgent, type BoardFrame, type BoardPin, type BoardStatus } from "./mockup";

/** Every feature of a session's pushed board, in the order they were started. */
export const features = (board: Board | null | undefined): Board[] => (board ? [board, ...(board.more ?? [])].sort((a, b) => featureId(a) - featureId(b)) : []);
/** A feature's number; a board from before features, and a card of one, are 0. */
export const featureId = (board: Board) => board.id ?? 0;
/** What a feature's card says, under the feature's own title. */
export const titled = (board: Board, words: string) => [board.title, words].filter(Boolean).join(" · ");
/** What an area's Mockups tab reads in full: its area name, with its status while at work, held or unseen. */
export function boardTabTitle(board: Board | null | undefined, unread = false): string {
  if (!board) return "";
  const status = boardStatus(board);
  const active = status.phase === "drawing" || status.phase === "building" || status.phase === "waiting" || unread;
  return active ? titled(board, statusWords(status)) : board.title;
}
/** Once a direction is picked, the feature's others are drawn dimmed. A board from before features may hold several in one,
 *  so there only the picked one's own round is. */
export function dimmed(board: Board | null, id: string): boolean {
  const [frame, picked] = [id, board?.picked].map((each) => board?.frames.find((f) => f.id === each));
  if (!board || !frame || !picked || frame === picked || frame.kind !== "direction") return false;
  return featureId(board) > 0 || (frame.round || 1) === (picked.round || 1);
}

/** Who's at work on a frame now, else who last was. */
export const agentOf = (board: Board, frame: string) =>
  board.agents.find((agent) => agent.frame === frame && agent.state === "working") ?? board.agents.findLast((agent) => agent.frame === frame);
export const directions = (board: Board) => board.frames.filter((frame) => frame.kind === "direction");
export const frameName = (board: Board | null, id: string) => board?.frames.find((frame) => frame.id === id)?.name ?? id;
/** The board's latest agent in `role`: one started again replaces the last. */
export const roleOf = (board: Board, role: BoardAgent["role"]) => board.agents.findLast((a) => a.role === role);
// A build the lead does itself has no agent of its own: its frame drawing is its work.
export const boardWorking = (board: Board | null) => Boolean(board?.agents.some((a) => a.state === "working") || board?.frames.some((f) => f.kind === "built" && f.state === "drawing"));
export const boardBuilt = (board: Board) => board.phase === "built";

/** The frames its card shows: its directions, then the pick beside its build, then the build. */
export const cardFrames = (board: Board) =>
  board.picked ? board.frames.filter((f) => f.kind === "built" || (f.id === board.picked && !boardBuilt(board))) : board.frames;

/** The card's title: its directions drawing, then the build. */
export function cardTitle(board: Board): string {
  const dirs = directions(board);
  const n = `${dirs.length} ${dirs.length === 1 ? "direction" : "directions"}`;
  const stopped = board.phase === "designing" && !boardWorking(board) && dirs.some((f) => f.state === "stopped");
  if (board.picked) return `${boardBuilt(board) ? "Built:" : "Building"} ${frameName(board, board.picked)}`;
  return stopped ? `Stopped: ${n}` : board.phase === "designing" ? `Designing ${n}` : `Designed ${n}`;
}

/** The board's status in words: its minichat and the phone say the same. */
export function statusWords(status: BoardStatus): string {
  switch (status.phase) {
    case "drawing":
      return `Drawing · ${status.ready} of ${status.of} ready`;
    case "building":
      return `Building ${status.name}`;
    case "waiting":
      return status.line;
    case "ready":
      return "Ready";
    case "stopped":
      return status.count ?? (status.failed ? "Failed" : "Stopped");
    case "built":
      return `Built: ${status.name}`;
  }
}

const TAGS = ["Your components", "Your components + new pieces", "New look"] as const;
/** A frame's tag: how far it strays from the project's design. */
export const frameTag = (f: BoardFrame) => (f.kind === "built" ? "Built from your components" : TAGS[f.level]);
export const FRAME_STATE: Record<BoardFrame["state"], string> = { drawing: "Drawing", ready: "Ready", failed: "Failed", stopped: "Stopped" };

/** An agent's state once it isn't working (null while it is). */
export function agentState(agent: BoardAgent): string | null {
  if (agent.state === "working") return null;
  if (agent.state === "waiting") return agent.line;
  if (agent.state === "failed") return "Failed";
  if (agent.state === "stopped") return "Stopped";
  return agent.role === "builder" ? "Built" : "Ready";
}

/** A comment's state. */
export const pinState = (p: BoardPin) => (p.state === "done" ? "Done" : "Sent");
