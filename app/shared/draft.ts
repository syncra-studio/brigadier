import { type Chip as PanelChip, type DesignComment, designCommentWords, type PagePick, pickWords, withChips } from "./chips";

/**
 * A message being written, as the composer's props carry it: one shape for saving and restoring a draft,
 * sending it, recalling a sent prompt with ↑ and editing a queued message. Rust stores it; the field only
 * shows it. PROPOSED to the owning runs (msgs/w08-fields-1.md).
 */

/**
 * A chip in the text. A mention keeps what it names (`label`: the path or title it shows; a note's as it was sent,
 * Rust's own `kept`, so one put back is sent as that), a command, tool, skill,
 * MCP server or prompt its id and its `/name`; an image or a long paste keeps its stored attachment's id. Taking a chip out of the text never deletes that attachment:
 * it goes when the draft holding it is sent or cleared, so undo can bring the chip back. An element is one of a frame's page on
 * the Mockups board, by its name there; an empty selector is the whole frame.
 */
export type Chip =
  | { kind: "mention"; id: string; type: "file" | "folder" | "chat" | "worker" | "tab" | "note" | "plugin"; label: string }
  | { kind: "command"; id: string; type: "command" | "tool" | "skill" | "mcp" | "prompt"; label: string }
  | { kind: "element"; frame: string; selector: string; label: string }
  /** A comment on a spot of a design, sent from its chip above the field; `label`, its place and words. */
  | ({ kind: "design"; id: string; label: string } & DesignComment)
  | PickPart
  | (PickPart & { attachmentId: string })
  /** Words picked in a reply, whole; `from`, which reply, as the agent reads it; `label`, the first of them. Words picked
   * on a web page have its `url` and its browser `tab`, `from` its title: never read as the user's own. */
  | { kind: "quote"; id: string; label: string; from: string; text: string; tab?: string; url?: string }
  | { kind: "image"; attachmentId: string }
  /** `preview`: the paste's first words, for its chip. */
  | { kind: "paste"; attachmentId: string; preview?: string };

/** A part of a web page picked in a Browser tab: `name`, its short name; `text`, what the agent reads of it; `note`, the
 * user's words on it; `label`, name and note. `attachmentId`, its crop, where that could attach. */
type PickPart = { kind: "pick"; id: string; label: string; name: string; text: string; note: string };
export const pickPart = (id: string, pick: PagePick): Chip => ({ kind: "pick", id, label: pickWords(pick), name: pick.label, text: pick.text, note: pick.note, ...(pick.attachment && { attachmentId: pick.attachment }) });

/** The text with its chips in place, and the files attached beside it (shown as tiles, not in the text). */
export type Draft = {
  parts: (string | Chip)[];
  attachmentIds: string[];
  /** The `!` command whose report this is, as the agent got it. */
  shell?: string;
  /** A drawing's answer, as the agent got it. */
  drawing?: unknown;
  /** The words that wake an agent whose browser tab the user handed back: its handoff row shows them, no bubble. */
  handoff?: true;
};

export const EMPTY_DRAFT: Draft = { parts: [], attachmentIds: [] };

/** Nothing to send: no attachment, no chip, only blank text. */
export function isEmpty(draft: Draft): boolean {
  return draft.attachmentIds.length === 0 && draft.parts.every((part) => typeof part === "string" && part.trim() === "");
}

/** A chip in plain text: a quote whole, any other as its label; an image or a paste as nothing. */
export const chipText = (chip: Chip): string => (chip.kind === "quote" ? (chip.url === undefined ? `“${chip.text}”` : `[from the web page ${chip.from}: “${chip.text}”]`) : "label" in chip ? chip.label : "");

/** A draft's words as plain text, its chips as `chipText` gives them. */
export function plainText(parts: Draft["parts"]): string {
  return parts.map((part) => (typeof part === "string" ? part : chipText(part))).join("");
}

/** The files a draft's chips hold in its text (an image, a long paste): words read as nothing for them. */
export const inlineFiles = (parts: Draft["parts"]): string[] => parts.flatMap((part) => (typeof part !== "string" && "attachmentId" in part ? [part.attachmentId] : []));

/** `parts` with the words `was` in them now `now`, nothing left of them when that's empty; null when they aren't there. */
export function swapWords(parts: Draft["parts"], was: string, now: string): Draft["parts"] | null {
  const at = parts.findIndex((part) => typeof part === "string" && part.includes(was));
  if (at < 0) return null;
  const part = parts[at] as string;
  const from = part.indexOf(was);
  const after = part.slice(from + was.length);
  const next = part.slice(0, from) + now + (now ? after : after.replace(/^\n+/, ""));
  return parts.with(at, now || after.trim() ? next : next.trimEnd());
}

/** A command of the agent's own is in the draft: it never steers in, it waits for the turn's end [D54]. */
export const picksCommand = (parts: Draft["parts"]) =>
  parts.some((part) => typeof part !== "string" && part.kind === "command" && ["command", "skill", "prompt"].includes(part.type) && part.id.includes(":") && !part.id.startsWith("run:"));

/** The draft as Rust takes it, when it holds more than words; none for plain text [D109]. */
export const payload = (parts: Draft["parts"], tiles: readonly string[]): string | undefined =>
  parts.some((part) => typeof part !== "string") || tiles.length > 0 ? JSON.stringify({ parts, attachmentIds: tiles }) : undefined;
/** A message's parts with what waited above the field after them: the chips as words, then each page pick and design comment as a part of its own. */
const withSent = (parts: Draft["parts"], sent: readonly PanelChip[]): Draft["parts"] => {
  const words = withChips("", sent.filter((chip) => chip.kind !== "design" && chip.kind !== "pick"));
  const own = sent.flatMap((chip): Chip[] => (chip.kind === "design" ? [{ kind: "design", id: chip.id, label: designCommentWords(chip.comment), ...chip.comment }] : chip.kind === "pick" ? [pickPart(chip.id, chip.pick)] : []));
  const typed = !isEmpty({ parts, attachmentIds: [] });
  return [...parts, ...(words ? [`${typed ? "\n\n" : ""}${words}`] : []), ...own.flatMap((part, at) => (typed || words || at > 0 ? ["\n\n", part] : [part]))];
};
/** A message as it goes, with what waited above the field: a pick's crop is its pick's, not one of the files beside the text. */
export const sentDraft = (parts: Draft["parts"], tiles: readonly string[], sent: readonly PanelChip[]): Draft => {
  const crops = new Set(sent.flatMap((chip) => (chip.kind === "pick" ? [chip.pick.attachment] : [])));
  return { parts: withSent(parts, sent), attachmentIds: tiles.filter((id) => !crops.has(id)) };
};
/** That message for Rust, which builds the agent's words from its parts. */
export const body = (parts: Draft["parts"], tiles: readonly string[], sent: readonly PanelChip[]) => {
  const draft = sentDraft(parts, tiles, sent);
  return payload(draft.parts, draft.attachmentIds);
};
