// The Mockups board's view rules and words, for both apps: its frames' tags and
// states, its agents' and pins' states. The board itself is Rust's (mockup.ts); each app draws it its own way.
import { boardStatus, framesOf, type Board, type BoardAgent, type BoardDesign, type BoardFrame, type BoardPin, type BoardStatus } from "./mockup";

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
  return tabWords(status, unread) ? titled(board, statusWords(status)) : board.title;
}
/** The short words beside a Mockups tab's name: while at work, held or unseen, as its mark; else none. */
export function tabWords(status: BoardStatus, unread: boolean): string {
  switch (status.phase) {
    case "drawing":
      return drawingWords(status, " ");
    case "building":
      return "Building";
    case "waiting":
      return "Waiting";
    case "ready":
      return unread ? "Ready for you" : "";
    case "stopped":
      return unread ? (status.failed ? "Failed" : "Stopped") : "";
    case "built":
      return unread ? "Built" : "";
  }
}
/** Who's at work on a frame now, else who last was. */
const agentOf = (board: Board, frame: string) =>
  board.agents.find((agent) => agent.frame === frame && agent.state === "working") ?? board.agents.findLast((agent) => agent.frame === frame);
export const frameName = (board: Board | null, id: string) => framesOf(board).find((frame) => frame.id === id)?.name ?? id;

/** What is being drawn: how many are ready. */
function drawingWords({ ready, of }: Extract<BoardStatus, { phase: "drawing" }>, gap: string): string {
  return of === 1 ? "Drawing" : `Drawing${gap}${ready} of ${of} ready`;
}
/** The board's status in words: its minichat and the phone say the same. */
export function statusWords(status: BoardStatus): string {
  switch (status.phase) {
    case "drawing":
      return drawingWords(status, " · ");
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

/** Where a feature's card was before a change brought it further down its thread. */
export const PAST_CARD = "changed again below";
/** What a card's design has come to since it was shown, in place of what can't be done with it any more. */
export function goneWords(board: Board | null, design: BoardDesign): "Changed below" | "Taken out" | undefined {
  const now = framesOf(board).find((f) => f.id === design.frame);
  return now?.url === design.url ? undefined : now?.name === design.name ? "Changed below" : "Taken out";
}
/** A set's board, or an empty one where every design of it was taken out: its card stays. */
export const boardOrEmpty = (whole: Board | null | undefined, feature: number): Board | undefined =>
  whole ? (features(whole).find((each) => featureId(each) === feature) ?? { ...whole, id: feature, frames: [], agents: [], pins: [], picked: null, stage: undefined, more: undefined }) : undefined;
/** Where a set was being drawn when it was stopped, with nothing of it to show. */
export const STOPPED_STAGE = "Drawing stopped";

const TAGS = ["Your components", "Your components + new pieces", "New look"] as const;
/** A frame's tag: how far it strays from the project's design. */
export const frameTag = (f: BoardFrame) => (f.kind === "built" ? "Built from your components" : TAGS[f.level]);
export const FRAME_STATE: Record<BoardFrame["state"], string> = { drawing: "Drawing", ready: "Ready", failed: "Failed", stopped: "Stopped" };
/** An idea asked for that no designer has taken up yet. */
const notStarted = (board: Board | null, f: BoardFrame) => f.kind === "direction" && f.state === "drawing" && !f.good && !f.url && !f.shot && !f.step && !!board && !agentOf(board, f.id);
/** Whether a frame is being drawn or built now, or waits for it at a usage limit: a built one goes on being built for a change. */
export function frameWork(board: Board | null, f: BoardFrame): "working" | "waiting" | null {
  const agent = board ? agentOf(board, f.id) : undefined;
  if (notStarted(board, f)) return null;
  if (f.state !== "drawing" && !(f.kind === "built" && f.state === "ready" && (agent?.state === "working" || agent?.state === "waiting"))) return null;
  return agent?.state === "waiting" ? "waiting" : "working";
}
/** What a frame's being made into or how that ended, in words; none once it's ready. */
export function frameWords(board: Board | null, f: BoardFrame): string {
  const agent = board ? agentOf(board, f.id) : undefined;
  const work = frameWork(board, f);
  if (work === "waiting") return agent!.line;
  if (work) {
    return [f.kind === "built" ? "Building" : "Drawing", f.step].filter(Boolean).join(" · ");
  }
  if (notStarted(board, f)) return "Not started";
  // Stopped mid-change, Rust puts its last whole page back.
  if (f.state === "ready") return f.good && f.kind === "direction" && !board?.picked && agent?.state === "stopped" ? `Kept version ${f.version ?? 1}` : "";
  return FRAME_STATE[f.state];
}

export type BuildSays = "Build" | "Building" | "Waiting" | "Built" | "Try again" | "Continue";
/** A design's build as its button says it, from the board alone: one drawn again since it was built can be built again. */
export function buildOf(board: Board | null, design: BoardDesign): { says: BuildSays; frame?: BoardFrame; words?: string } {
  if (board?.picked !== design.frame) return { says: "Build" };
  const frame = board.frames.findLast((f) => f.kind === "built");
  if (!frame) return { says: "Building" };
  const work = frameWork(board, frame);
  if (work === "waiting") return { says: "Waiting", frame, words: frameWords(board, frame) };
  if (work) return { says: "Building", frame };
  const drawn = board.frames.find((f) => f.id === design.frame)?.at ?? 0;
  if (frame.state === "ready") return { says: drawn > frame.at ? "Build" : "Built", frame };
  return { says: frame.state === "failed" ? "Try again" : "Continue", frame };
}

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
