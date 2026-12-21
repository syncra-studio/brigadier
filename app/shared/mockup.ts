// The board: one canvas per session where designers draw directions as live pages, the user points and comments, one
// direction is built, and a reviewer pins what the build got wrong. Rust owns it and pushes it with the session's thread.

/** How far a frame strays from the project's own design: 0 its components only, 1 those plus new pieces in its style, 2 a new look. */
export type BoardLevel = 0 | 1 | 2;

/** One element of a frame's page, as a pick, a chip, a pin or a reply names it. */
export type BoardEl = { frame: string; name: string; selector: string };

export type BoardFrame = {
  /** `f1`, `f2`… */
  id: string;
  name: string;
  /** A direction a designer draws, or the app as built from the picked one. */
  kind: "direction" | "built";
  why?: string | null;
  /** Its live page, a loopback address or `mockup://…`; empty until its agent has one up. */
  url: string;
  /** Its picture as last captured: for a page whose server is gone, the thread card and the phone. */
  shot?: string | null;
  /** The file it renders, for whoever builds it. */
  path?: string | null;
  x: number;
  y: number;
  w: number;
  h: number;
  state: "drawing" | "ready" | "failed" | "stopped";
  level: BoardLevel;
  /** The section being drawn now, then how many are drawn of how many planned. */
  step?: string | null;
  drawn: number;
  of?: number | null;
  /** When an agent last looked at it: the canvas shows a read. */
  lookedAt?: number | null;
  /** Its page's error while it has one: the canvas shows its last picture. */
  error?: string | null;
  /** When its page last changed: reloads a page that has no hot reload. */
  at: number;
  /** The round of directions it was drawn in, one row each; absent is the first. */
  round?: number;
  /** Its page was whole once: a stop mid-change puts that back. */
  good?: boolean;
};

/** A worker on the board, with its own cursor. */
export type BoardAgent = {
  /** Its worker id. */
  id: string;
  role: "designer" | "builder" | "reviewer";
  frame: string;
  /** Its cursor label: the name, then the model it runs on. */
  name: string;
  model: string;
  /** A tab group colour's name, as `tabs` gives agents theirs. */
  color: string;
  /** `waiting`: held at its usage limit till the user's call or the reset, its line saying so. */
  state: "working" | "idle" | "waiting" | "failed" | "stopped";
  /** Its live status line: "Drawing header", "7 sections drawn". */
  line: string;
};

/** A numbered pin at a point of a frame's page (CSS pixels from its top left): the user's comment, or a reviewer's finding. */
export type BoardPin = {
  n: number;
  frame: string;
  x: number;
  y: number;
  el?: BoardEl | null;
  text: string;
  kind: "comment" | "finding";
  state: "open" | "working" | "done" | "kept";
};

/** What's typed in the minichat: words, and elements in place among them. */
export type BoardPart = string | BoardEl;

/** One feature's board. A session's push is the feature being worked on, its others beside it in `more`. */
export type Board = {
  session: string;
  /** The feature's number in its session; absent on a board from before features. */
  id?: number;
  title: string;
  phase: "designing" | "designed" | "building" | "reviewing" | "reviewed" | "shipped";
  /** The Experiment level the next request is drawn at. */
  level: BoardLevel;
  frames: BoardFrame[];
  agents: BoardAgent[];
  pins: BoardPin[];
  /** The direction picked to build. */
  picked?: string | null;
  startedAt: number;
  endedAt?: number | null;
  /** The thread row of its card, to go back to it. */
  n?: number;
  more?: Board[];
};

/** What the app asks of Rust about a session's board: `mockup <session> <verb> <json of the rest>`. */
export type BoardAsk =
  | { verb: "pin"; frame: string; x: number; y: number; el?: BoardEl | null; text: string }
  | { verb: "build"; frame: string }
  | { verb: "fix"; n: number }
  | { verb: "keep"; n: number }
  | { verb: "retry"; frame: string }
  | { verb: "wake"; frame: string }
  | { verb: "stop" }
  | { verb: "continue"; frame: string }
  | { verb: "ship"; feature: number };

/** Where the whole board stands, the one status every place shows: read from its frames, its build and its review. */
export type BoardStatus =
  | { phase: "drawing"; ready: number; of: number }
  | { phase: "building"; name: string }
  | { phase: "reviewing" }
  | { phase: "waiting"; line: string }
  | { phase: "deciding"; open: number }
  | { phase: "ready" }
  | { phase: "stopped"; failed: boolean; count?: string }
  | { phase: "finished" };

/** At work: the tab spins and the board's row can be stopped. */
export const statusWorks = (status: BoardStatus) => status.phase === "drawing" || status.phase === "building" || status.phase === "reviewing";
/** Waiting on the user: a pick, findings to decide, or Finish review. */
export const statusWaits = (status: BoardStatus) => status.phase === "ready" || status.phase === "deciding" || status.phase === "stopped";

/** A stopped direction drawn far enough to play and build. */
export const hasPage = (f: BoardFrame) => f.state === "ready" || (f.state === "stopped" && f.drawn > 0);

/** The directions in a line: how many are ready of all of them, and how many stopped or failed. */
export function readyCount(dirs: BoardFrame[]): string {
  const count = (state: BoardFrame["state"]) => dirs.filter((f) => f.state === state).length;
  const rest = (["stopped", "failed"] as const).map((s) => (count(s) ? `, ${count(s)} ${s}` : "")).join("");
  return `${count("ready")} of ${dirs.length} ready${rest}`;
}

export function boardStatus(board: Board): BoardStatus {
  if (board.phase === "shipped") return { phase: "finished" };
  const latest = (role: BoardAgent["role"]) => board.agents.findLast((a) => a.role === role);
  // Held at a usage limit, nothing else at work: waiting, not drawing or building.
  const waits = (...of: (BoardAgent | undefined)[]) => {
    const held = of.find((a) => a?.state === "waiting");
    return held && !of.some((a) => a?.state === "working") ? ({ phase: "waiting", line: held.line } as const) : null;
  };
  if (!board.picked) {
    const dirs = board.frames.filter((f) => f.kind === "direction");
    const ready = dirs.filter((f) => f.state === "ready").length;
    if (dirs.some((f) => f.state === "drawing")) return waits(...board.agents.filter((a) => a.role === "designer")) ?? { phase: "drawing", ready, of: dirs.length };
    return ready && ready === dirs.length ? { phase: "ready" } : { phase: "stopped", failed: dirs.some((f) => f.state === "failed"), count: readyCount(dirs) };
  }
  const built = board.frames.findLast((f) => f.kind === "built");
  const builder = latest("builder");
  const findings = board.pins.filter((p) => p.kind === "finding");
  const held = waits(builder, latest("reviewer"));
  if (held) return held;
  // A finding being fixed is the build at work again.
  if (!built || built.state === "drawing" || builder?.state === "working" || findings.some((p) => p.state === "working"))
    return { phase: "building", name: board.frames.find((f) => f.id === board.picked)?.name ?? "" };
  if (built.state !== "ready") return { phase: "stopped", failed: built.state === "failed" };
  const reviewer = latest("reviewer");
  if (reviewer?.state === "working" || (board.phase === "reviewing" && !reviewer)) return { phase: "reviewing" };
  const open = findings.filter((p) => p.state === "open").length;
  return open ? { phase: "deciding", open } : { phase: "ready" };
}
