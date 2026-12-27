// A drawing in the chat: a small page an agent draws, kept by Rust as revisions. Its row, and what the page may say to
// the app: everything from the page is untrusted, so it's taken by shape and size here.

/** One thing the user filled in; `value` is in the words they saw. */
export type DrawValue = { name: string; label: string; value: string };

/**
 * `rev` 0: being drawn. `ask`: it's a form, and its send button's words. `text`: what it shows, in plain words.
 * `page`: its first page as its agent writes it, only ever added to, and whole for a while after it's done.
 */
export type Drawing = {
  kind: "drawing";
  drawing: string;
  title: string;
  ask?: string;
  rev: number;
  text?: string;
  page?: string;
  failed?: string;
  answer?: { cid: string; kind: "answered" | "skipped"; at: number; delivered: boolean; label?: string; values?: DrawValue[] };
};

export type DrawTheme = { scheme: "dark" | "light"; vars: Record<string, string> };

export type DrawPicture = { name: string; url: string };

export type FromPage =
  | { type: "ready" }
  | { type: "height"; px: number }
  | { type: "values"; values: DrawValue[]; valid: boolean }
  | { type: "ask"; text: string }
  | { type: "error"; message: string }
  | { type: "state"; state: string }
  /** The user asked to see one of the page's pictures larger. */
  | { type: "picture"; at: number; images: DrawPicture[] }
  | { type: "wheel"; x: number; y: number }
  /** Esc, pressed in the page and of no use to it: all it does is close its own large view. */
  | { type: "escape" };
/** `pictures`: the app can show one larger. `draw`: all its agent has written of it so far (draw/live.js). */
export type ToPage = { type: "init"; state: string | null; theme: DrawTheme; pictures?: boolean } | { type: "theme"; theme: DrawTheme } | { type: "check" } | { type: "lock" } | { type: "full"; on: boolean } | { type: "draw"; html: string; done: boolean };

const STATE_BYTES = 16 * 1024;
const MAX_HEIGHT = 20_000;
/** As much as a whole page may be (MOST_PAGE, crates/core/src/draw.rs). */
const PICTURE_CHARS = 4 * 1024 * 1024;

const words = (value: unknown, max: number): value is string => typeof value === "string" && value.length <= max;

function valuesOf(list: unknown): DrawValue[] | null {
  if (!Array.isArray(list) || list.length > 100) return null;
  const values: DrawValue[] = [];
  for (const each of list) {
    if (!words(each?.name, 200) || !words(each.label, 500) || !words(each.value, 8_000)) return null;
    values.push({ name: each.name, label: each.label, value: each.value });
  }
  return values;
}

/** Pictures that are in the page itself: an address to fetch is none. */
function picturesOf(list: unknown): DrawPicture[] | null {
  if (!Array.isArray(list) || list.length > 100) return null;
  const pictures: DrawPicture[] = [];
  for (const each of list) {
    if (!words(each?.name, 200) || !words(each.url, PICTURE_CHARS) || !each.url.startsWith("data:image/")) return null;
    pictures.push({ name: each.name, url: each.url });
  }
  return pictures;
}

/** A page's message, or null for anything that isn't one of ours, whole and in size. */
export function fromPage(data: unknown): FromPage | null {
  if (typeof data !== "object" || data === null) return null;
  const said = data as Record<string, unknown>;
  if (said.brigadier !== 1) return null;
  switch (said.type) {
    case "ready":
      return { type: "ready" };
    case "height":
      return typeof said.px === "number" && said.px >= 0 && Number.isFinite(said.px) ? { type: "height", px: Math.min(Math.ceil(said.px), MAX_HEIGHT) } : null;
    case "values": {
      const values = valuesOf(said.values);
      return values && typeof said.valid === "boolean" ? { type: "values", values, valid: said.valid } : null;
    }
    case "ask":
      return words(said.text, 4_000) && said.text.trim() ? { type: "ask", text: said.text.trim() } : null;
    case "error":
      return typeof said.message === "string" ? { type: "error", message: said.message.slice(0, 2_000) } : null;
    case "state":
      return words(said.state, STATE_BYTES) && new TextEncoder().encode(said.state).length <= STATE_BYTES ? { type: "state", state: said.state } : null;
    case "picture": {
      const images = picturesOf(said.images);
      return images && typeof said.at === "number" && images[said.at] ? { type: "picture", at: said.at, images } : null;
    }
    case "wheel":
      return Number.isFinite(said.x) && Number.isFinite(said.y) ? { type: "wheel", x: said.x as number, y: said.y as number } : null;
    case "escape":
      return { type: "escape" };
    default:
      return null;
  }
}

export const drawAnswerArgs = (session: string, drawing: string, values: DrawValue[], cid: string) => ["draw", "answer", session, drawing, JSON.stringify(values), "--cid", cid];
export const drawSkipArgs = (session: string, drawing: string, cid: string) => ["draw", "skip", session, drawing, "--cid", cid];
export const drawFailedArgs = (session: string, drawing: string, rev: number, error: string) => ["draw", "failed", session, drawing, String(rev), error];

export const DRAW_WORDS = {
  drawing: (title: string, again: boolean) => `Drawing ${title}${again ? " again" : ""}`,
  making: "Drawing…",
  large: "Full view",
  close: "Close",
  failed: "The drawing didn’t work this time.",
  /** What Try again says to the agent, as the user's message. */
  again: (title: string) => `The drawing “${title}” didn’t work. Draw it again.`,
  silent: "The page loaded but never started: its script may have stopped.",
  reconnect: "Reconnect to answer this.",
  required: "Fill in the required fields before submitting.",
  skip: "Skip",
  sending: "Sending…",
  notSent: "Not sent",
  couldntSend: "Your answer couldn’t be sent.",
  retry: "Try again",
  edit: "Edit",
  answered: (time: string) => `Answered ${time.replace(/^Y/, "y")}`,
  skipped: "Skipped",
  blank: "Left blank",
};
