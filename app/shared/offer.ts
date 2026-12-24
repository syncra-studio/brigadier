// A setup or suggestion card in the thread: Rust's catalog names it, checks it and runs it; the agent only gives the reason and the first values.

/** One detail the user can change before accepting. A `secret` starts empty and goes to Rust alone: never into the thread, its events or the agent. */
export type OfferField = {
  key: string;
  label: string;
  type: "text" | "long" | "time" | "choice" | "days" | "date" | "secret";
  /** `days`: weekday numbers joined with ",", 0 for Sunday; `date`: "2026-01-31". */
  value: string;
  hint?: string | null;
  options?: { value: string; label: string }[];
  optional?: boolean;
  /** Asked only while the detail `key` is one of `values`. */
  only?: { key: string; values: string[] } | null;
};

/** One thing still missing. Only the missing ones are sent, so a ready feature has none. */
export type OfferStep = {
  id: string;
  label: string;
  /** `waiting`: on the user, outside this card (a browser sign-in, a system switch). */
  state: "todo" | "running" | "waiting" | "done" | "failed";
  detail?: string | null;
  /** 0 to 1, when known. */
  progress?: number | null;
  /** A one-time code to type where `open` leads. */
  code?: string | null;
  /** What a waiting step's button opens again: a page, a system pane, or one of the app's own dialogs by name. */
  open?: { kind: "url" | "system" | "dialog"; target: string; label: string } | null;
};

export type Offer = {
  /** "offer-…": the request its answer names. */
  id: string;
  /** Its entry in Rust's catalog; the card's icon and colour go by it. */
  feature: string;
  /** The server, extension or account it is about, when the feature has several. */
  target?: string | null;
  /** `setup`: the task needs it, so the chat is marked as waiting. `suggestion`: it only fits, and marks nothing. */
  need: "setup" | "suggestion";
  title: string;
  /** A server's or an extension's own logo, by what Settings › Plugins draws it from. */
  mark?: { kind: string; name: string; detail: string; logo?: string | null; icon?: string | null } | null;
  /** What needs it, or the agent's one line on why it helps here; empty when nobody knows. */
  why: string;
  /** What Brigadier will do, in one line. */
  explain?: string | null;
  /** What accepting it agrees to. */
  terms?: string | null;
  fields: OfferField[];
  steps: OfferStep[];
  state: "open" | "running" | "done" | "failed" | "declined" | "undone" | "gone";
  /** The accept button's word. */
  accept: string;
  /** Done, in words: "Every weekday at 09:00". */
  result?: string | null;
  /** The reverse button's word (Undo, Turn off, Disconnect), only while Rust can still do exactly that. */
  undo?: string | null;
  /** What stays after it, when something does. */
  keeps?: string | null;
  /** What helps after it, once done: another feature, and its button's word. */
  next?: { feature: string; label: string } | null;
  error?: string | null;
};

/** `["offer", session, id, act, …]`, `accept` with `--fields <JSON: key to value>`; the card's new state comes on the thread. */
export type OfferAct = "accept" | "decline" | "retry" | "cancel" | "undo";
