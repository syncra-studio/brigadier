// The Mockups board's view rules and words, for both apps: its card's header line and counts, its frames' tags and
// states, its agents' and pins' states. The board itself is Rust's (mockup.ts); each app draws it its own way.
import type { Board, BoardAgent, BoardFrame, BoardPin } from "./mockup";

/** Who's at work on a frame now, else who last was. */
export const agentOf = (board: Board, frame: string) =>
  board.agents.find((agent) => agent.frame === frame && agent.state === "working") ?? board.agents.findLast((agent) => agent.frame === frame);
export const directions = (board: Board) => board.frames.filter((frame) => frame.kind === "direction");
export const frameName = (board: Board | null, id: string) => board?.frames.find((frame) => frame.id === id)?.name ?? id;
/** The board's latest agent in `role`: one started again replaces the last. */
export const roleOf = (board: Board, role: BoardAgent["role"]) => board.agents.findLast((a) => a.role === role);
// A build the lead does itself has no agent of its own: its frame drawing is its work.
export const boardWorking = (board: Board | null) => Boolean(board?.agents.some((a) => a.state === "working") || board?.frames.some((f) => f.kind === "built" && f.state === "drawing"));
export const boardBuilt = (board: Board) => board.phase === "reviewing" || board.phase === "reviewed" || board.phase === "shipped";

const busy = (board: Board) => board.agents.filter((a) => a.role === "designer" && a.state === "working").length;
/** Stopped all: nobody draws, and what was being drawn stays half done. */
export const stoppedAll = (board: Board) => board.phase === "designing" && !busy(board) && directions(board).some((f) => f.state === "stopped");

/** Time since the board started, `m:ss`, till it ended. */
export function boardClock(from: number, until: number | null | undefined, now = Date.now()): string {
  const s = Math.max(0, Math.floor(((until ?? now) - from) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** The live card's title: its directions drawing, then the build. */
export function cardTitle(board: Board): string {
  const dirs = directions(board);
  const n = `${dirs.length} ${dirs.length === 1 ? "direction" : "directions"}`;
  const stopped = board.phase === "designing" && !boardWorking(board) && dirs.some((f) => f.state === "stopped");
  if (board.picked) return `${boardBuilt(board) ? "Built" : "Building"} ${frameName(board, board.picked)}`;
  return stopped ? `Stopped: ${n}` : board.phase === "designing" ? `Designing ${n}` : `Designed ${n}`;
}

/** The review card's title and its count of findings. */
export const REVIEW_TITLE = "Review against the mockup";
/** Where the review stands, true to its reviewer (comparing, failed, stopped or done), and what it found. */
export function reviewLine(board: Board): string {
  const found = board.pins.filter((p) => p.kind === "finding");
  const reviewer = roleOf(board, "reviewer");
  if (reviewer?.state === "working") return found.length ? `Comparing, ${found.length} found so far` : "Comparing the build with the mockup";
  const of = (word: string, ...states: BoardPin["state"][]) => {
    const n = found.filter((p) => states.includes(p.state)).length;
    return n ? `${n} ${word}` : "";
  };
  const tally = found.length ? `${found.length} found: ${[of("fixed", "done"), of("kept", "kept"), of("open", "open", "working")].filter(Boolean).join(", ")}` : "";
  const ended = !reviewer ? (board.phase === "reviewing" ? "Starting the review" : "Not reviewed") : reviewer.state === "failed" ? "Review failed" : reviewer.state === "stopped" ? "Review stopped" : "";
  return [ended, tally].filter(Boolean).join(" · ") || "No differences found";
}

/** The phase in words, with a muted count beside it. */
export function header(board: Board): [string, string] {
  const all = directions(board);
  const dirs = `${all.length} ${all.length === 1 ? "direction" : "directions"}`;
  const ready = all.filter((f) => f.state === "ready").length;
  const failed = all.filter((f) => f.state === "failed").length;
  const stopped = all.filter((f) => f.state === "stopped").length;
  const of = `${ready} of ${all.length} ready${failed ? `, ${failed} failed` : ""}${stopped ? `, ${stopped} stopped` : ""}`;
  switch (board.phase) {
    case "designing":
      return stoppedAll(board) ? ["Stopped", of] : [`Designing ${dirs}`, of];
    case "designed":
      return ready === all.length ? [`${dirs} ready`, busy(board) ? `${busy(board)} working` : ""] : [`Designed ${dirs}`, of];
    case "building":
      return [`Building ${board.picked ? frameName(board, board.picked) : ""}`, ""];
    default:
      return [board.phase === "shipped" ? "Review finished" : "Review", reviewLine(board)];
  }
}

const TAGS = ["Your components", "Your components + new pieces", "New look"] as const;
/** A frame's tag: how far it strays from the project's design. */
export const frameTag = (f: BoardFrame) => (f.kind === "built" ? "Built from your components" : TAGS[f.level]);
export const FRAME_STATE: Record<BoardFrame["state"], string> = { drawing: "Drawing", ready: "Ready", failed: "Failed", stopped: "Stopped" };

/** An agent's state once it isn't working (null while it is). */
export function agentState(agent: BoardAgent): string | null {
  if (agent.state === "working") return null;
  if (agent.state === "failed") return "Failed";
  if (agent.state === "stopped") return "Stopped";
  return agent.role === "builder" ? "Built" : agent.role === "reviewer" ? "Done" : "Ready";
}

const AT_WORK: Record<BoardAgent["role"], string> = { designer: "drawing", builder: "building", reviewer: "reviewing" };
/** The board's agents in one line: those at work, else any that failed, else how they all ended. */
export function agentsLine(agents: readonly BoardAgent[]): string {
  const of = (state: BoardAgent["state"]) => agents.filter((agent) => agent.state === state);
  const working = of("working");
  if (working.length) return working[0]!.role === "designer" ? `${working.length} drawing` : working.map((agent) => AT_WORK[agent.role]).join(", ");
  if (of("failed").length) return `${of("failed").length} failed`;
  return of("stopped").length ? `${of("stopped").length} stopped` : agents[0]!.role === "designer" ? `${agents.length} ready` : agentState(agents.at(-1)!)!.toLowerCase();
}

/** A pin's state: a comment's, or a finding's (null while it's open and waits on the user). */
export function pinState(p: BoardPin): string | null {
  if (p.kind === "comment") return p.state === "done" ? "Done" : p.state === "working" ? "Working" : "Sent";
  return p.state === "working" ? "Fixing" : p.state === "done" ? "Fixed" : p.state === "kept" ? "Kept" : null;
}
