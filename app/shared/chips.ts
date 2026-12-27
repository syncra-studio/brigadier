// The chips a message takes from the side panel (a diff comment, a Fix or Resolve with agent) or a Browser tab (a
// pick), for both apps [D58].

import type { Chip as DraftChip } from "./draft";
import { type Board, type BoardDesign, roundOf, roundOfDesign } from "./mockup";
import { store } from "./store";
import { peek } from "./markdown";
import { plural, sentAt } from "./words";

/** `on`: the diff it was made on (the Review tab, or a commit's), which alone draws it. */
/**
 * `agent`: a PR card's Fix or Resolve with agent [D1093, D1290]: the chip's face, what the agent reads, and `key`, what
 * made it, so it's added once (`pr`: the PR it came from, or none).
 */
export type Chip =
  | { kind: "comment"; id: string; on: string; comment: DiffComment }
  | { kind: "agent"; id: string; key: string; pr: number | null; chip: AgentChip; text: string }
  | { kind: "pick"; id: string; pick: PagePick }
  | { kind: "design"; id: string; comment: DesignComment };

/**
 * A comment on a spot of a mockup's design, waiting to go with the next message. It is sent whole, as a part of the
 * message (`draft.ts`), and Rust writes what the agent reads of it.
 */
export type DesignComment = {
  frame: string;
  /** The design's name, as its card shows it. */
  name: string;
  /** The spot, in CSS pixels from the page's top left, on the page as it was laid out then: `w` by `h`. */
  x: number;
  y: number;
  w: number;
  h: number;
  /** What the page says lies there. */
  under: string | null;
  text: string;
};

/**
 * A part of a Browser tab's page the user picked, an element or a box they drew, with their note: it goes with the next
 * message as words, and its crop as the image attached beside it (`attachment`, named `file`).
 */
export type PagePick = {
  /** The tab and page it was picked on, which show its pin while it waits. */
  tab: string;
  url: string;
  attachment: string;
  file: string;
  /** Its short name: the element's selector's last part, or "Area". */
  label: string;
  /** What the agent reads of it: the element's selector, text and styles, or the box's place. */
  text: string;
  note: string;
  /** Its box in the page, in CSS pixels from the page's top left, for its pin. */
  box: { x: number; y: number; width: number; height: number };
  /** A Design mode edit: what the user changed on the page, live, for the agent to make in the code. */
  designChanges?: DesignChange[];
};

/** One change of a Design mode edit: a style property, or `text` for the element's words, from what it was to what it is. */
export type DesignChange = { property: string; from: string; to: string };

/** A design edit's changes as the agent reads them, one a line. */
export const designLines = (changes: readonly DesignChange[]) =>
  changes.map((change) => (change.property === "text" ? `- text: "${change.from}" -> "${change.to}"` : `- ${change.property}: ${change.from || "(none)"} -> ${change.to || "(none)"}`)).join("\n");

/** A comment on a range of lines, waiting as a chip to go with the next message (D1040). */
export type DiffComment = {
  id: string;
  path: string;
  side: "additions" | "deletions";
  start: number;
  end: number;
  /** The range's first line, as the chip quotes it. */
  excerpt: string;
  text: string;
};

/**
 * What waits above the composer for the agent: a Resolve with agent or a failed run's Fix. Nothing is sent until the user
 * sends [D1019, D1027, D1044]. The composer carries it as an `agent` chip (panel/chips.ts). `quote`: words picked in a
 * reply, kept from before they went in the text.
 */
export type AgentChip =
  | { id: string; kind: "resolve"; conflicts: number; files: number; operation: "merging" | "rebasing" | "pulling"; onto: string }
  | { id: string; kind: "run"; run: string; failed: string }
  | { id: string; kind: "quote"; words: string };

/** An agent chip's tile words, for both apps. */
export const agentChipWords = (chip: AgentChip): { title: string; detail: string } =>
  chip.kind === "quote" ? { title: chip.words, detail: "Quote from a reply" } : chip.kind === "resolve" ? { title: `Resolve ${plural(chip.conflicts, "conflict")}`, detail: `${plural(chip.files, "file")} · ${chip.operation} ${chip.onto}` } : { title: `Fix ${chip.run}`, detail: chip.failed };

/** Words as a Markdown quote. */
export const quoted = (text: string) => text.trim().split("\n").map((line) => `> ${line}`).join("\n");

/** `text`, picked in the agent's reply `from`, as a chip in the message's text: the agent reads which reply it's from, then the words, quoted. */
export function quoteChip(text: string, from: { text: string; sentAt?: number }): Extract<DraftChip, { kind: "quote" }> {
  const start = peek(from.text);
  const which = `your reply${from.sentAt === undefined ? "" : ` at ${sentAt(from.sentAt)}`}${start && `, which starts “${start.length > 80 ? `${start.slice(0, 80).trimEnd()}…` : start}”`}`;
  return quoteOf(text, which);
}

/** `text`, picked on the web page in browser tab `tab`, as a chip: the agent reads which page and tab, and the words as the page's, never the user's. */
export const pageQuoteChip = (text: string, page: { tab: string; url: string; title: string }) => ({ ...quoteOf(text, page.title || page.url), tab: page.tab, url: page.url });

function quoteOf(text: string, from: string): Extract<DraftChip, { kind: "quote" }> {
  const words = text.trim();
  // In quote marks, so the phone's field, which finds a chip by its label, never takes a word typed there for it.
  const line = [...words.replace(/\s+/g, " ")];
  return { kind: "quote", id: crypto.randomUUID(), label: `“${line.length > 40 ? `${line.slice(0, 40).join("").trimEnd()}…` : line.join("")}”`, from, text: words };
}

/** Where a diff comment is: "auth.ts:12" or "auth.ts:12–14". */
export const commentAt = (comment: DiffComment) => `${comment.path.slice(comment.path.lastIndexOf("/") + 1)}:${comment.start === comment.end ? comment.start : `${comment.start}–${comment.end}`}`;

/** "line 19", "lines 29–31". */
const commentLines = (start: number, end: number) => (start === end ? `line ${start}` : `lines ${start}–${end}`);

/** The Review tab's comment words, for both apps. */
export const COMMENT_WORDS = {
  box: (start: number, end: number) => `Comment on ${commentLines(start, end)}`,
  mine: (start: number, end: number) => `You · ${commentLines(start, end)}`,
  comment: "Comment",
  cancel: "Cancel",
  delete: "Delete comment",
  remove: "Remove comment",
};

/** The lines picked for a comment, one side's: a pick across both sides keeps its end's line. */
export type CommentRange = { start: number; end: number; side?: "additions" | "deletions"; endSide?: "additions" | "deletions" };
export const commentPick = (range: CommentRange): CommentRange => (range.endSide && range.endSide !== range.side ? { start: range.end, end: range.end, side: range.endSide } : range);

/** A new comment on `range` of `path`, its excerpt the picked lines of that side's whole text. */
export function newComment(path: string, range: CommentRange, sides: { before: string; after: string }, text: string): DiffComment {
  const side = range.side ?? "additions";
  const start = Math.min(range.start, range.end);
  const end = Math.max(range.start, range.end);
  const excerpt = (side === "additions" ? sides.after : sides.before).split("\n").slice(start - 1, end).join("\n");
  return { id: crypto.randomUUID(), path, side, start, end, excerpt, text };
}

/** Each session's chip writes, one at a time and in order: the daemon runs each on its own thread. `written`: once those so far are in. */
export function chipWrites(run: (args: string[]) => Promise<Record<string, any>>) {
  const chains = new Map<string, Promise<Record<string, any>>>();
  const tell = (session: string, args: string[]) => {
    const next = (chains.get(session) ?? Promise.resolve({})).then(() => run(["chips", session, ...args]));
    chains.set(session, next);
    return next;
  };
  return { tell, written: (session: string) => chains.get(session) ?? Promise.resolve({}) };
}

/**
 * What waits above each session's composer for the agent, as Rust keeps it (`chips <id>`), for both apps [D1019,
 * D1174]: added here at once (a refusal takes it away again), dropped by hand, taken by a message, given back with
 * one. `held`: the chips of a message kept here unsettled (uncertain.ts), which a read leaves to it. `resync`: chips
 * shown here that Rust lacks are told again (the desktop's); else (the phone's) a read keeps only those still being added.
 */
export function chipState(held: (session: string) => ReadonlySet<string>, run: (args: string[]) => Promise<Record<string, any>>, resync = true) {
  const chips = store<ReadonlyMap<string, readonly Chip[]>>(new Map());
  const { tell, written } = chipWrites(run);
  // Taken by a message or dropped by hand while the app runs: a read doesn't bring them back.
  const gone = new Set<string>();
  // Of those, the ones dropped by hand: a read that still finds one tells Rust again.
  const dropped = new Set<string>();
  // Added here, Rust's answer still to come: a read asked before it doesn't take it away.
  const adding = new Set<string>();
  // Rust's chips a read held back for a message kept here: they wait again if Rust gave it back.
  const withheld = new Map<string, readonly Chip[]>();
  const of = (session: string) => chips.get().get(session) ?? NO_CHIPS;
  const put = (session: string, list: readonly Chip[]) => chips.set(new Map(chips.get()).set(session, list));
  /** Rust's chips, with those made here it doesn't have yet told again; `also` sees the reply first (the comment being written). */
  const load = (session: string, also?: (reply: Record<string, any>) => void) =>
    void tell(session, []).then((reply) => {
      if (!reply.ok) return;
      also?.(reply);
      const now = of(session);
      // A tool pill saved before tools were chips in the text (kind "tool") goes.
      const saved = reply.chips as (Chip | { kind: "tool"; id: string })[];
      const theirs = saved.filter((chip): chip is Chip => chip.kind !== "tool");
      const keep = held(session);
      withheld.set(session, theirs.filter((chip) => keep.has(chip.id)));
      const mine = resync ? now : now.filter((chip) => adding.has(chip.id));
      put(session, [...theirs.filter((chip) => !gone.has(chip.id) && !keep.has(chip.id) && !mine.some((each) => each.id === chip.id)), ...mine]);
      if (resync) for (const chip of now) if (!adding.has(chip.id) && !theirs.some((each) => each.id === chip.id)) void tell(session, ["add", JSON.stringify(chip)]);
      const stale = saved.filter((chip) => chip.kind === "tool" || dropped.has(chip.id)).map((chip) => chip.id);
      if (stale.length > 0) void tell(session, ["drop", ...stale]);
    });
  const add = (session: string, chip: Chip) => {
    adding.add(chip.id);
    put(session, [...of(session), chip]);
    return tell(session, ["add", JSON.stringify(chip)]).then((reply) => {
      adding.delete(chip.id);
      if (!reply.ok) put(session, of(session).filter((each) => each.id !== chip.id));
      return reply;
    });
  };
  const drop = (session: string, ids: readonly string[]) => {
    for (const id of ids) {
      gone.add(id);
      dropped.add(id);
    }
    put(session, of(session).filter((chip) => !ids.includes(chip.id)));
    void tell(session, ["drop", ...ids]);
  };
  /** Chips a message took leave the composer. */
  const leave = (session: string, sent: readonly Chip[]) => {
    for (const chip of sent) gone.add(chip.id);
    put(session, of(session).filter((chip) => !sent.some((each) => each.id === chip.id)));
  };
  /** Chips waiting again, before any added since: Rust has them back already; `ids`, a given-back message's chips a read held back. */
  const back = (session: string, given: readonly Chip[], ids: readonly string[] = []) => {
    const again = chipsBack(given, withheld.get(session) ?? NO_CHIPS, ids);
    if (again.length === 0) return;
    for (const chip of again) gone.delete(chip.id);
    put(session, [...again, ...of(session).filter((chip) => !again.some((each) => each.id === chip.id))]);
  };
  /**
   * Saved now, after the writes on their way, before Rust takes a refused new chat back [C80]: each chip shown here is
   * added again (one Rust has is no change), so a write that failed fails here; without `resync`, only the writes on
   * their way (a refused one took its chip away). `also`: more writes with them.
   */
  const flush = async (session: string, also: Promise<Record<string, any>>[] = []) => {
    await written(session);
    const writes = [...(resync ? of(session).map((chip) => tell(session, ["add", JSON.stringify(chip)])) : []), ...also];
    return (await Promise.all(writes)).find((reply) => reply.ok === false) ?? {};
  };
  return { chips, of, load, add, drop, leave, back, tell, written, flush };
}
const NO_CHIPS: readonly Chip[] = [];

/** Chips waiting again: those given back, then those a read held back (`held`) that a given-back message names in `ids`. */
export const chipsBack = (given: readonly Chip[], held: readonly Chip[], ids: readonly string[]): Chip[] => [
  ...given,
  ...held.filter((chip) => ids.includes(chip.id) && !given.some((each) => each.id === chip.id)),
];

/**
 * The chips as the agent reads them, after the user's own words: each comment's place (on a removed line, the old
 * file's; on a commit's diff, that commit's), the lines it's on, quoted, then what it says after a blank line, so it
 * isn't read as part of the quote.
 */
export function withChips(message: string, sent: readonly Chip[]): string {
  const blocks = sent.map((chip) => {
    if (chip.kind === "agent") return chip.text;
    if (chip.kind === "pick") {
      const { text, file, note, designChanges } = chip.pick;
      const changes = designChanges?.length ? `\nRequested design changes, previewed live on the page (make them in the code):\n${designLines(designChanges)}` : "";
      return `${designChanges?.length ? "Design edit" : "Pick"} ${pickNumber(sent, chip.id)}: ${text}${changes}\n- its crop: the attached image ${file}${note ? `\n\n${note}` : ""}`;
    }
    if (chip.kind === "design") return designCommentWords(chip.comment);
    const { on, comment } = chip;
    const lines = comment.start === comment.end ? `${comment.start}` : `${comment.start}-${comment.end}`;
    const where = [on !== "review" && `in commit ${on.slice(0, 12)}`, comment.side === "deletions" && "before the change"].filter(Boolean).join(", ");
    return `${comment.path}:${lines}${where ? ` (${where})` : ""}\n${comment.excerpt.split("\n").map((line) => `> ${line}`).join("\n")}\n\n${comment.text}`;
  });
  return [message.trim(), ...blocks].filter(Boolean).join("\n\n");
}

/** Where a design comment is, for its chip on both apps: "Calm · Pick a plan", by the nearest words in `under` (`button "Pick a plan" in …`). */
export function designCommentAt({ name, under }: DesignComment): string {
  // The page wrote it, so it may be anything: never parsed.
  const words = under && /"((?:[^"\\]|\\.)+)"/.exec(under)?.[1]?.replace(/\\(.)/g, "$1");
  return words ? `${name} · ${words}` : name;
}
/** A design comment as plain words, where a message shows no chips. */
export const designCommentWords = (comment: DesignComment) => `${designCommentAt(comment)}: ${comment.text}`;

/** A comment's pin on a design, its spot as parts of the design's width and height. `chip`: still waiting in the composer, by its chip's id. */
export type DesignPin = { n: number; x: number; y: number; text: string; chip?: string };

/** A design's pins, sent ones still to be dealt with (once one is, its design is drawn again) then those waiting in the composer, and the number the next one gets. */
export function designPins(board: Board, design: BoardDesign, chips: readonly Chip[]): { pins: DesignPin[]; next: number } {
  const last = Math.max(0, ...[board, ...(board.more ?? [])].flatMap((each) => each.pins.map((pin) => pin.n)));
  const waiting = chips.filter((chip) => chip.kind === "design");
  // A design being drawn has an id as a draft and one as shown: its comments are on either.
  const named = (name: string) => name.toLowerCase() === design.name.toLowerCase();
  const same = board.frames.filter((each) => named(each.name));
  // Another round's design may have the same name.
  const round = roundOfDesign(board, design);
  const ids = [design.frame, ...same.filter((each) => roundOf(each) === round).map((each) => each.id)];
  // One made on a draft that is gone goes by its name, as Rust has it: to the last one of that name to change.
  const newest = Math.max(0, ...same.map((each) => each.at));
  const latest = !same.length || same.some((each) => each.at === newest && roundOf(each) === round);
  const there = [board, ...(board.more ?? [])].flatMap(({ frames }) => frames.map((each) => each.id));
  const isOn = ({ frame, name }: DesignComment) => ids.includes(frame) || (latest && !there.includes(frame) && named(name));
  return {
    pins: [
      ...board.pins.filter((pin) => ids.includes(pin.frame) && pin.state !== "done").map(({ n, x, y, w, h, text }) => ({ n, x: x / (w || design.w || 1), y: y / (h || design.h || 1), text })),
      ...waiting.flatMap(({ id, comment }, at) => (isOn(comment) ? [{ n: last + at + 1, x: comment.x / (comment.w || 1), y: comment.y / (comment.h || 1), text: comment.text, chip: id }] : [])),
    ],
    next: last + waiting.length + 1,
  };
}

/** A pick's title on its tile, the same on both apps: its note, else what Design mode changed, else that it has none. */
export function pickChipLabel(pick: PagePick): string {
  const n = pick.designChanges?.length ?? 0;
  return pick.note || (n > 0 ? `${n} design ${n === 1 ? "change" : "changes"}` : "No note");
}

/** A pick's number among the picks waiting, from 1, as its tile and its pin show it. */
export const pickNumber = (chips: readonly Chip[], id: string) => chips.filter((chip) => chip.kind === "pick").findIndex((chip) => chip.id === id) + 1;

/** The composer's pasted text: the label that opens editable while it's still the draft's. */
export const PASTE_LABEL = "Pasted text";
/** A chip that asks to repair a PR: its sent message is a "PR fix" [D171]. */
export const PR_FIX = /^(Merge conflicts|Review comments) – PR #\d+$|^\d+ failing checks? · /;
