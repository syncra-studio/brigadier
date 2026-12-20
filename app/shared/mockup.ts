// Lightweight visual mockups: 1–6 self-contained HTML pages, static images or local preview URLs kept inside a session folder
// (`sessions/<id>/mockups/<mid>/`) and pushed with the session's thread. Shared by desktop and mobile.

export type MockupKind = "html" | "image" | "url";
export type MockupViewport = "desktop" | "mobile";

export type MockupOption = {
  key: string;
  name: string;
  why?: string | null;
  kind: MockupKind;
  file: string;
  path?: string | null;
  url: string;
  shot?: string | null;
  recommended?: boolean;
  warnings?: string[];
};

export type Mockup = {
  id: string;
  session: string;
  title: string;
  viewport: MockupViewport;
  items: MockupOption[];
  at: number;
  /** The worker that built the options in the real app, and the folder of fixtures they render from. */
  worker?: string | null;
  fixtures?: string | null;
  /** The thread row of this set's card, to go back to it. */
  n?: number;
  /** The option a Build message picked, from the thread. */
  picked?: string | null;
};

/** Parses a mockup tab target (`<mid>` or `<mid>:<key>`). */
export function parseMockupTarget(target: string | null | undefined): { id: string; key: string | null } {
  const raw = (target ?? "").trim();
  if (!raw) return { id: "", key: null };
  const [id, key] = raw.split(":");
  return { id: id ?? "", key: key ? key.toUpperCase() : null };
}

/** Formats a mockup tab target for a mockup set and optional selected option key. */
export function mockupTarget(id: string, key?: string | null): string {
  return key ? `${id}:${key.toUpperCase()}` : id;
}

/** Picture URL for an option: its rendered PNG thumbnail (HTML) or image URL (still). */
export function optionPicture(option: MockupOption): string | null {
  return option.shot ?? (option.kind === "image" ? option.url : null);
}

/** Plain user message sent into chat when the user clicks Build on an option. */
export function buildOptionMessage(mockup: Mockup, option: MockupOption): string {
  const label = option.name ? `option ${option.key} (${option.name})` : `option ${option.key}`;
  const source = option.path || (mockup.fixtures ? `${mockup.fixtures} (${option.url})` : option.url);
  const ref = source ? ` Reference: ${source}` : "";
  return `Build ${label} from "${mockup.title}" into the app.${ref}`;
}

/** The attachment's id in an option's picture URL, `/attachment/<session>/<id>`; null for any other. */
export function attachmentId(url: string | null | undefined): string | null {
  const parts = (url?.split("?")[0] ?? "").split("/").filter(Boolean);
  return parts[0] === "attachment" && parts[2] ? parts[2] : null;
}

/** Option count label ("1 option", "3 options"). */
export function optionCount(n: number): string {
  return n === 1 ? "1 option" : `${n} options`;
}

/** The session's Mockups tab and its New tab card. */
export const MOCKUPS_WORDS = {
  name: "Mockups",
  all: "All",
  toPick: "To pick",
  picked: (key: string) => `Picked ${key}`,
  pickedFilter: "Picked",
  showInChat: "Show in chat",
  compare: "Compare",
  open: "Open",
  loading: "Loading mockups…",
  reconnecting: "Reconnecting…",
  empty: "No mockups yet",
  emptyDetail: "Mockups an agent draws in this chat gather here.",
  none: "Nothing here",
  error: (why: string) => `Couldn't load this chat's mockups: ${why}`,
} as const;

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
