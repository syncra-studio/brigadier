// The board: one canvas per session where designers draw directions as live pages, the user points and comments, and
// one direction is built. Rust owns it and pushes it with the session's thread.

import type { DrawingStep } from "./rows";

export const STEPS = { drawing: "Drawing", changing: "Changing", improving: "Improving", checking: "Checking" };
/** What the worker drawing a set of designs does now, wherever it's said. */
export const drawingStep = ({ kind, name }: DrawingStep) => (kind === "reading" ? "Reading your app’s code" : kind === "drawing" && !name ? "Finding ideas" : `${STEPS[kind]} ${name || "the designs"}`);

/** How far a frame strays from the project's own design: 0 its components only, 1 those plus new pieces in its style, 2 a new look. */
export type BoardLevel = 0 | 1 | 2;
/** The screen a set of designs is drawn for: a phone is 393 wide; a desktop one fills the width it gets, up to 1,440 in the chat. */
export type BoardScreen = "desktop" | "phone";
/** One design as a thread card shows it: its page and picture as they were then, the size it was measured at, and when it last changed (absent on an older card). */
export type BoardDesign = { name: string; frame: string; url: string; shot: string; w: number; h: number; at?: number };

export const designOf = ({ id, name, url, shot, w, h, at }: BoardFrame): BoardDesign => ({ name, frame: id, url, shot: shot ?? "", w, h, at });

/** The round of designs a frame is in, from 1: asked for another take, its set gets a new round and keeps those before. */
export const roundOf = ({ round }: { round?: number }) => Math.max(1, round ?? 0);
/** A board's designs, of every round or of one. */
export const directionsOf = (board: Board | null | undefined, round?: number) => (board?.frames ?? []).filter((frame) => frame.kind === "direction" && (!round || roundOf(frame) === round));
/** A board's rounds in order, one with no design yet too. */
export const roundsOf = (board: Board | null | undefined) => [...new Set([...directionsOf(board).map(roundOf), ...(board?.rounds ?? []).map(roundOf)])].sort((a, b) => a - b);
/** The newest of them, the one looked at unless the user chose another. */
export const lastRound = (board: Board | null | undefined) => roundsOf(board).at(-1) ?? 1;
/** Whether it is being drawn now. */
export const isDrawn = (board: Board | null | undefined, round: number) => !!board?.rounds?.some((each) => each.round === round && each.state === "drawing");
/** A design's state as it's said: one a failed round never got to is kept as `stopped`, though nobody stopped it. */
export const stateOf = (board: Board, frame: BoardFrame) => (frame.state === "stopped" && board.rounds?.some((each) => each.round === roundOf(frame) && each.state === "failed") ? "failed" : frame.state);
/** The round a card's design is in: a name alone can be in several. */
export function roundOfDesign(board: Board | null | undefined, { frame, name }: { frame: string; name: string }): number {
  const all = board?.frames ?? [];
  const own = all.find((each) => each.id === frame);
  return own ? roundOf(own) : Math.max(1, ...all.filter((each) => each.name.toLowerCase() === name.toLowerCase()).map(roundOf));
}

/** Whether a design is a draft: one that works while its round is still drawn, so it can't be built yet. */
export const isDraft = (board: Board | null | undefined, frame: string | undefined) => !!board?.frames.some((each) => each.id === frame && each.state === "drawing");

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
  /** That picture 480 px wide, for a card in the thread; absent on a design from before it was kept. */
  small?: string | null;
  /** The earlier design it is drawn from: that one's look stands in, dimmed, till its own is there. */
  from?: string | null;
  /** The file it renders, for whoever builds it. */
  path?: string | null;
  x: number;
  y: number;
  w: number;
  h: number;
  /** A direction is `drawing` till its round ends, also once it can be seen (`good`): `ready` can be built.
   *  `failed` or `stopped`: its round ended so before it could be seen, and it has nothing to show. */
  state: "drawing" | "ready" | "failed" | "stopped";
  level: BoardLevel;
  /** The section being drawn now, then how many are drawn of how many planned. */
  step?: string | null;
  drawn: number;
  of?: number | null;
  /** Its page's error while it has one: the canvas shows its last picture. */
  error?: string | null;
  /** When its page last changed: reloads a page that has no hot reload. */
  at: number;
  /** The round of directions it was drawn in, one row each; absent is the first. */
  round?: number;
  /** Its page was whole once: a stop mid-change puts that back. */
  good?: boolean;
  /** The version shown, from 1; absent is 1. */
  version?: number;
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
  /** The page's size when it was made, which `x` and `y` are on; absent on an older one. */
  w?: number;
  h?: number;
  el?: BoardEl | null;
  text: string;
  kind: "comment";
  state: "open" | "working" | "done";
};

/** One round of a set: each draw is one, holding only the designs it is about. Once it isn't `drawing` it never changes. */
export type BoardRound = {
  /** From 1. */
  round: number;
  /** Since when it is drawn. */
  at: number;
  state: "drawing" | "ready" | "stopped" | "failed";
  /** Its designs' ids, in order. One still to come is a frame in state `drawing`, with no name where its worker is to name it. */
  designs: string[];
  /** Its worker began it by itself, so its designs aren't known ahead. */
  free?: boolean;
};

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
  /** How many designs a fresh round has. */
  count?: number;
  /** Raised by every show and drop; the newest card in the thread has it. */
  version?: number;
  /** Its rounds in order; the newest is the current one. */
  rounds?: BoardRound[];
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
  /** Marks the design and starts its builder, in one step; again while it builds changes nothing. Also Try again and Continue. */
  | { verb: "build"; frame: string }
  /** The round goes on with the designs it has not drawn, after it stopped or failed. `frame`: one of its designs. */
  | { verb: "continue"; frame: string }
  /** A design's page threw before `ready`, or never started: its agent is told once per `url`, unless the design has a newer page. */
  | { verb: "failed"; frame: string; url: string; error: string }
  | { verb: "seen"; feature: number }
  /** Whether a build's page answers, refused if it doesn't; with `start`, its server is started again first. */
  | { verb: "wake"; frame: string; start?: boolean }
  | { verb: "stop"; frame?: string };

/** Where the whole board stands, the one status every place shows: read from its frames and its build. */
export type BoardStatus =
  | { phase: "drawing"; ready: number; of: number }
  | { phase: "building"; name: string }
  | { phase: "waiting"; line: string }
  | { phase: "ready" }
  | { phase: "stopped"; failed: boolean; count?: string }
  | { phase: "built"; name: string };

/** A direction drawn far enough to play, also while its round is still drawn. */
const hasPage = (f: BoardFrame) => f.state === "ready" || (f.state !== "failed" && f.drawn > 0);

/** The directions in a line: how many are ready of all of them, and how many stopped or failed. */
function readyCount(board: Board, dirs: BoardFrame[]): string {
  const count = (state: BoardFrame["state"]) => dirs.filter((f) => stateOf(board, f) === state).length;
  const rest = (["stopped", "failed"] as const).map((s) => (count(s) ? `, ${count(s)} ${s}` : "")).join("");
  return `${count("ready")} of ${dirs.length} ready${rest}`;
}

export function boardStatus(board: Board): BoardStatus {
  // Held at a usage limit, nothing else at work: waiting, not drawing or building.
  const waits = (...of: (BoardAgent | undefined)[]) => {
    const held = of.find((a) => a?.state === "waiting");
    return held && !of.some((a) => a?.state === "working") ? ({ phase: "waiting", line: held.line } as const) : null;
  };
  // The round at work, else the newest: those before it are done.
  const all = directionsOf(board);
  const at = all.find((f) => f.state === "drawing");
  const dirs = directionsOf(board, at ? roundOf(at) : Math.max(1, ...all.map(roundOf)));
  const ready = dirs.filter((f) => f.state === "ready").length;
  const drawing = () => (dirs.some((f) => f.state === "drawing") ? (waits(...board.agents.filter((a) => a.role === "designer")) ?? ({ phase: "drawing", ready: dirs.filter(hasPage).length, of: dirs.length } as const)) : null);
  if (!board.picked) return drawing() ?? (ready && ready === dirs.length ? { phase: "ready" } : { phase: "stopped", failed: dirs.some((f) => f.state === "failed"), count: readyCount(board, dirs) });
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

/** The row a thread shows its designs in: one round of a set, put in as its drawing starts. The board says the rest. */
export type BoardRow = { kind: "board"; card: "round"; feature: number; round: number; title: string; screen: BoardScreen };
