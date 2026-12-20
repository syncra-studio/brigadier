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
  state: "working" | "idle" | "failed" | "stopped";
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

/** A minichat line: the user's (`who` is "you") or an agent's, its elements in place among its words. */
export type BoardPart = string | BoardEl;
export type BoardLine = { id: number; who: string; parts: BoardPart[]; at: number; queued?: boolean };

export type Board = {
  session: string;
  title: string;
  phase: "designing" | "designed" | "building" | "reviewing" | "reviewed" | "shipped";
  /** The Experiment level the next request is drawn at. */
  level: BoardLevel;
  frames: BoardFrame[];
  agents: BoardAgent[];
  pins: BoardPin[];
  chat: BoardLine[];
  /** The direction picked to build. */
  picked?: string | null;
  startedAt: number;
  endedAt?: number | null;
  /** The thread row of its card, to go back to it. */
  n?: number;
};

/** What the app asks of Rust about a session's board: `mockup <session> <verb> <json of the rest>`. */
export type BoardAsk =
  | { verb: "say"; parts: BoardPart[] }
  | { verb: "level"; level: BoardLevel }
  | { verb: "pin"; frame: string; x: number; y: number; el?: BoardEl | null; text: string }
  | { verb: "build"; frame: string }
  | { verb: "fix"; n: number }
  | { verb: "keep"; n: number }
  | { verb: "retry"; frame: string }
  | { verb: "stop" }
  | { verb: "ship" };
