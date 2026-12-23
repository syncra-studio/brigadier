// The board: one canvas per session where designers draw directions as live pages, the user points and comments, and
// one direction is built. Rust owns it and pushes it with the session's thread.

import type { ControlValue, ControlValues } from "./design";

/** How far a frame strays from the project's own design: 0 its components only, 1 those plus new pieces in its style, 2 a new look. */
export type BoardLevel = 0 | 1 | 2;
/** The screen a set of designs is drawn for: a phone is 393 wide; a desktop one fills the width it gets, up to 1,024 in the chat. */
export type BoardScreen = "desktop" | "phone";
/** One design as a thread card shows it: its page and picture as they were then, and the size it was measured at. */
export type BoardDesign = { name: string; frame: string; url: string; shot: string; w: number; h: number };
/** A control the user changed in a design, for its agent. */
export type BoardChange = { label: string; value: ControlValue };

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
  /** How many versions of this frame are kept; absent is 1. */
  versions?: number;
  /** The version shown, from 1; absent is 1. */
  version?: number;
  /** Its designer's worktree is gone, so its other versions can't be put back. */
  worktreeGone?: boolean;
  /** On a built frame: the controls the user had changed in its design when they chose Build. */
  changes?: BoardChange[];
};

/** A worker on the board, with its own cursor. */
export type BoardAgent = {
  /** Its worker id. */
  id: string;
  role: "designer" | "builder";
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

/** A numbered pin at a point of a frame's page (CSS pixels from its top left): the user's comment. */
export type BoardPin = {
  n: number;
  frame: string;
  x: number;
  y: number;
  el?: BoardEl | null;
  text: string;
  kind: "comment";
  state: "open" | "done";
};

/** What's typed in the minichat: words, and elements in place among them. */
export type BoardPart = string | BoardEl;

/** One feature's board. A session's push is the feature being worked on, its others beside it in `more`. */
export type Board = {
  session: string;
  /** The feature's number in its session; absent on a board from before features. */
  id?: number;
  title: string;
  phase: "designing" | "designed" | "building" | "built";
  /** The Experiment level the next request is drawn at. */
  level: BoardLevel;
  /** Absent on a board from before design cards: its frames are pictures only. */
  screen?: BoardScreen;
  /** Raised by every show and drop; the newest card in the thread has it. */
  version?: number;
  frames: BoardFrame[];
  agents: BoardAgent[];
  pins: BoardPin[];
  /** The direction picked to build. */
  picked?: string | null;
  /** Its work ended, however it did, since the user last had its tab in front. */
  unseen?: boolean;
  startedAt: number;
  /** The thread row of its card, to go back to it. */
  n?: number;
  more?: Board[];
};

/** What the app asks of Rust about a session's board: `mockup <session> <verb> <json of the rest>`. */
export type BoardAsk =
  | { verb: "pin"; frame: string; x: number; y: number; el?: BoardEl | null; text: string; changes?: BoardChange[]; values?: ControlValues }
  /** Marks the design and starts its builder, in one step; again while it builds changes nothing. Also Try again and Continue. */
  | { verb: "build"; frame: string; changes?: BoardChange[]; values?: ControlValues }
  /** Send changes from Design controls: `note` is all the thread shows. */
  | { verb: "changes"; feature: number; frame: string; note: string; changes: BoardChange[] }
  | { verb: "version"; frame: string; to: number }
  | { verb: "ideas"; feature: number }
  | { verb: "seen"; feature: number }
  | { verb: "retry"; frame: string }
  | { verb: "wake"; frame: string }
  | { verb: "stop"; frame?: string }
  | { verb: "continue"; frame: string };

/** Where the whole board stands, the one status every place shows: read from its frames and its build. */
export type BoardStatus =
  /** `next`: each drawing at work's coming version, null for one's first. */
  | { phase: "drawing"; ready: number; of: number; next: (number | null)[] }
  | { phase: "building"; name: string }
  | { phase: "waiting"; line: string }
  | { phase: "ready" }
  | { phase: "stopped"; failed: boolean; count?: string }
  | { phase: "built"; name: string };

/** At work: the tab spins and the board's row can be stopped. */
export const statusWorks = (status: BoardStatus) => status.phase === "drawing" || status.phase === "building";

/** A stopped direction drawn far enough to play and build. */
export const hasPage = (f: BoardFrame) => f.state === "ready" || (f.state === "stopped" && f.drawn > 0);

/** The version a whole drawing is being changed into, or failed to become; null for a first drawing, and for a kept
 *  version put back whose page won't open (its step says so). Rust keeps 25: past that the newest stays the 25th. */
export const nextVersion = (f: BoardFrame): number | null =>
  f.kind === "direction" && f.good && (f.state === "drawing" || (f.state === "failed" && !f.step?.startsWith("Didn't open"))) ? Math.min((f.versions ?? 1) + 1, 25) : null;

/** The directions in a line: how many are ready of all of them, and how many stopped or failed. */
export function readyCount(dirs: BoardFrame[]): string {
  const count = (state: BoardFrame["state"]) => dirs.filter((f) => f.state === state).length;
  const rest = (["stopped", "failed"] as const).map((s) => (count(s) ? `, ${count(s)} ${s}` : "")).join("");
  return `${count("ready")} of ${dirs.length} ready${rest}`;
}

export function boardStatus(board: Board): BoardStatus {
  // Held at a usage limit, nothing else at work: waiting, not drawing or building.
  const waits = (...of: (BoardAgent | undefined)[]) => {
    const held = of.find((a) => a?.state === "waiting");
    return held && !of.some((a) => a?.state === "working") ? ({ phase: "waiting", line: held.line } as const) : null;
  };
  const dirs = board.frames.filter((f) => f.kind === "direction");
  const ready = dirs.filter((f) => f.state === "ready").length;
  const next = dirs.filter((f) => f.state === "drawing").map(nextVersion);
  const drawing = () => (next.length ? (waits(...board.agents.filter((a) => a.role === "designer")) ?? ({ phase: "drawing", ready, of: dirs.length, next } as const)) : null);
  if (!board.picked) return drawing() ?? (ready && ready === dirs.length ? { phase: "ready" } : { phase: "stopped", failed: dirs.some((f) => f.state === "failed"), count: readyCount(dirs) });
  const name = board.frames.find((f) => f.id === board.picked)?.name ?? "";
  const built = board.frames.findLast((f) => f.kind === "built");
  const builder = board.agents.findLast((a) => a.role === "builder");
  const held = waits(builder);
  if (held) return held;
  if (!built || built.state === "drawing" || builder?.state === "working") return { phase: "building", name };
  if (built.state !== "ready") return { phase: "stopped", failed: built.state === "failed" };
  // More directions can be drawn after the build.
  return drawing() ?? { phase: "built", name };
}
