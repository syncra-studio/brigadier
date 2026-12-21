// The Mockups board's view rules and words, for both apps: its card's header line and counts, its frames' tags and
// states, its agents' and pins' states. The board itself is Rust's (mockup.ts); each app draws it its own way.
import { boardStatus, type Board, type BoardAgent, type BoardFrame, type BoardPin, type BoardStatus } from "./mockup";

/** Every feature of a session's pushed board, in the order they were started. */
export const features = (board: Board | null | undefined): Board[] => (board ? [board, ...(board.more ?? [])].sort((a, b) => featureId(a) - featureId(b)) : []);
/** A feature's number; a board from before features, and a card of one, are 0. */
export const featureId = (board: Board) => board.id ?? 0;
/** What a feature's card says, under the feature's own title. */
export const titled = (board: Board, words: string) => [board.title, words].filter(Boolean).join(" · ");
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
export const boardBuilt = (board: Board) => board.phase === "reviewing" || board.phase === "reviewed" || board.phase === "shipped";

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

/** The board's name and row id on its row over the composer. */
export const BOARD_NAME = "Mockups";
export const BOARD_ROW = "board";

/** The board's status in words: its row, its minichat and the phone say the same. */
export function statusWords(status: BoardStatus): string {
  switch (status.phase) {
    case "drawing":
      return `Drawing · ${status.ready} of ${status.of} ready`;
    case "building":
      return `Building ${status.name}`;
    case "reviewing":
      return "Reviewing the build";
    case "waiting":
      return status.line;
    case "deciding":
      return `Findings to decide · ${status.open} open`;
    case "ready":
      return "Ready";
    case "stopped":
      return status.count ?? (status.failed ? "Failed" : "Stopped");
    case "finished":
      return "Finished";
  }
}

/** The status in words, with the review's tally beside it once there is one. */
export function header(board: Board): [string, string] {
  const status = boardStatus(board);
  const reviewed = status.phase === "reviewing" || status.phase === "deciding" || status.phase === "finished" || (status.phase === "ready" && board.picked);
  return [statusWords(status), reviewed ? reviewLine(board) : ""];
}

/** The board's row opened: its directions, or once one is picked the build and its review, each with its state; `held`:
 *  its agent's id while it waits at a usage limit, whose card the user answers in its own thread. */
export function boardLines(board: Board): { id: string; color?: string; name: string; word: string; failed: boolean; held?: string }[] {
  if (!board.picked)
    return directions(board).map((f) => {
      const agent = agentOf(board, f.id);
      return { id: f.id, color: agent?.color, name: f.name, word: agent?.state === "waiting" ? agent.line : FRAME_STATE[f.state], failed: f.state === "failed", held: heldId(agent) };
    });
  const built = board.frames.findLast((f) => f.kind === "built");
  const builder = roleOf(board, "builder");
  const reviewer = roleOf(board, "reviewer");
  // Building as `boardStatus` has it: a finding being fixed is the build at work again.
  const building = !built || built.state === "drawing" || builder?.state === "working" || board.pins.some((p) => p.kind === "finding" && p.state === "working");
  const build = { id: "build", color: builder?.color, name: "Build", word: builder?.state === "waiting" ? builder.line : building ? "Building" : FRAME_STATE[built.state], failed: built?.state === "failed", held: heldId(builder) };
  const review = reviewer && { id: "review", color: reviewer.color, name: "Review", word: agentState(reviewer) ?? "Comparing", failed: reviewer.state === "failed", held: heldId(reviewer) };
  return review ? [build, review] : [build];
}

const heldId = (agent: BoardAgent | undefined) => (agent?.state === "waiting" ? agent.id : undefined);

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
  return agent.role === "builder" ? "Built" : agent.role === "reviewer" ? "Done" : "Ready";
}

/** A pin's state: a comment's, or a finding's (null while it's open and waits on the user). */
export function pinState(p: BoardPin): string | null {
  if (p.kind === "comment") return p.state === "done" ? "Done" : p.state === "working" ? "Working" : "Sent";
  return p.state === "working" ? "Fixing" : p.state === "done" ? "Fixed" : p.state === "kept" ? "Kept" : null;
}
