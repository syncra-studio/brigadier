// A project's notes as both apps show them [D913 D921]: a note as `note list` gives it, its `# ` line's emoji and
// title, its images' Markdown form (the form Rust reads too, crates/core/src/message/notes.rs), and their words.
import type { Project, Row } from "./rows";
import { dayDiff, timeWords } from "./scheduled";
import { latestOf, type ModelChoice, type ModelGroup, type ModelPicks, type ModelRow, reconcileEffort, startModel } from "./session/model";

/** A note as `note list` gives it: its name as shown and whole (what a rename starts from), its `# ` line, the line under the name, and the line a search matched. */
export type Listed = { id: string; title: string; name: string; head: string; preview: string; at: number; pinned: boolean; match: string | null };

/** Notes of one day or month, under `label`; `older` than this month, so out of sight at first. */
export type NoteGroup<N> = { label: string; older: boolean; notes: N[] };

/** `notes`, the newest first, as the Notes page lists them: today's, yesterday's, the rest of this month's, then each month's. */
export function noteGroups<N extends { at: number }>(notes: readonly N[], now = Date.now()): NoteGroup<N>[] {
  const groups: NoteGroup<N>[] = [];
  const today = new Date(now);
  for (const note of notes) {
    const [days, date] = [dayDiff(note.at, now), new Date(note.at)];
    const sameYear = date.getFullYear() === today.getFullYear();
    const older = days < -1 && !(sameYear && date.getMonth() === today.getMonth());
    const month = () => date.toLocaleDateString(undefined, { month: "long", ...(!sameYear && { year: "numeric" }) });
    const label = days >= 0 ? "Today" : days === -1 ? "Yesterday" : older ? month() : `Earlier in ${month()}`;
    const last = groups.at(-1);
    if (last?.label === label) last.notes.push(note);
    else groups.push({ label, older, notes: [note] });
  }
  return groups;
}

/** When a note was last changed, at its row's end: "10:00" today and yesterday, else "18 Dec". */
export const noteTime = (at: number, now = Date.now()) => (dayDiff(at, now) >= -1 ? timeWords(at) : new Date(at).toLocaleDateString(undefined, { day: "numeric", month: "short" }));

/** What a note with nothing written yet is called, by its tab and the New tab. */
export const UNTITLED_NOTE = "Untitled note";

export const EMOJI = [
  "📝", "📄", "📌", "📎", "📚", "📖", "🗒️", "🗂️",
  "💡", "✅", "☑️", "⭐", "🔥", "🚀", "🎯", "🏁",
  "🐛", "🔧", "🛠️", "⚙️", "🧪", "🧭", "🧩", "🔒",
  "📈", "📊", "🗓️", "⏰", "💬", "❓", "❗", "⚠️",
  "🎨", "🖼️", "🎵", "🌱", "🌍", "🏠", "❤️", "🙂",
];

function leadingEmoji(trimmed: string): string | null {
  if (!trimmed) return null;
  const picked = EMOJI.find((each) => trimmed === each || trimmed.startsWith(`${each} `));
  if (picked) return picked;
  const space = trimmed.search(/\s/);
  const first = space === -1 ? trimmed : trimmed.slice(0, space);
  // Matches Rust `names::split_head`: non-ASCII, non-alphanumeric single grapheme before whitespace.
  if (/^[\x00-\x7F]/.test(first) || /^[\p{L}\p{N}]/u.test(first)) return null;
  if (typeof Intl !== "undefined" && "Segmenter" in Intl) {
    let count = 0;
    for (const _ of new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(first)) {
      if ((count += 1) > 1) return null;
    }
    return count === 1 ? first : null;
  }
  return /^\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic})*$/u.test(first) ? first : null;
}

/** A note's `# ` line as its leading emoji (one grapheme before a space) and its title. */
export function splitHead(head: string): { emoji: string | null; title: string } {
  const trimmed = head.trim();
  const emoji = leadingEmoji(trimmed);
  return { emoji, title: emoji ? trimmed.slice(emoji.length).trim() : trimmed };
}
export const headOf = (content: { emoji: string | null; title: string }) => [content.emoji, content.title].filter(Boolean).join(" ");

/** An image in a note's Markdown, `![alt](<note>.images/<path>)`: `path` as written, in `<>` where it holds spaces, `title` with its space and quotes.
 *  `width`, in CSS pixels, is kept after its alt as `![alt|320](…)` (Obsidian's form), and an inline chip as `![alt|chip](…)`: plain Markdown still shows the image. */
export type Picture = { note: string; path: string; alt: string; title: string; width?: number; chip?: boolean };

export const decoded = (path: string) => {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
};
export const written = ({ note, path, alt, title, width, chip }: Picture) => {
  const to = `${note}.images/${path}`;
  const mark = chip ? "|chip" : width ? `|${width}` : "";
  return `![${alt.replace(/[\r\n]+/g, " ").replace(/[\\[\]|]/g, "\\$&")}${mark}](${/[\s()]/.test(path) ? `<${to}>` : to}${title})`;
};

const NOTE = /(?:\.\/)?([A-Za-z0-9_][A-Za-z0-9_-]{0,127})\.images\//.source;
const KIND = /\.(?:png|jpe?g|gif|webp)/.source;
/** A note's image in its Markdown: [, alt, plain note, plain path, angled note, angled path, title]. */
export const NOTE_IMAGE = new RegExp(`(?<!\\\\)!\\[((?:\\\\.|[^[\\]\\\\])*)\\]\\((?:${NOTE}([^()<>.\\s/\\\\][^()\\s/\\\\]*${KIND})|<${NOTE}([^.<>/\\\\][^<>/\\\\]*${KIND})>)(\\s+"[^"()]*")?\\)`, "i");
const isAsciiPunct = (c: number) => (c >= 33 && c <= 47) || (c >= 58 && c <= 64) || (c >= 91 && c <= 96) || (c >= 123 && c <= 126);

/** A match of NOTE_IMAGE as the picture it names; unescapes ASCII punctuation to match Rust `message::notes::image`. */
export function pictureOf([, raw = "", plain, plainPath, angled = "", angledPath = "", title = ""]: string[]): Picture {
  const [, alt = raw, mark] = /^((?:\\.|[^\\])*)\|(chip|\d{1,5})$/s.exec(raw) ?? [];
  const chip = mark === "chip";
  const width = !chip && Number(mark) > 0 ? Number(mark) : undefined;
  return {
    note: plain ?? angled,
    path: plainPath ?? angledPath,
    title,
    alt: alt.replace(/\\(.)/g, (whole, ch: string) => (isAsciiPunct(ch.charCodeAt(0)) ? ch : whole)),
    ...(chip && { chip: true }),
    ...(width && { width }),
  };
}

/** Splits a note's Markdown body into text chunks and `Picture` matches, skipping fenced code blocks and inline code spans. */
export function splitNoteBody(body: string): (string | Picture)[] {
  const pieces: (string | Picture)[] = [];
  const pushText = (chunk: string) => {
    if (!chunk) return;
    if (pieces.length > 0 && typeof pieces[pieces.length - 1] === "string") pieces[pieces.length - 1] += chunk;
    else pieces.push(chunk);
  };
  const lines = body.match(/[^\n]*\n|[^\n]+/g) ?? [];
  let fence: { char: string; len: number } | null = null;
  const imgRe = new RegExp(NOTE_IMAGE.source, "gi");
  for (const line of lines) {
    const trimmed = line.trim();
    const mark = trimmed[0] === "`" || trimmed[0] === "~" ? trimmed[0] : "";
    let ticks = 0;
    if (mark) while (trimmed[ticks] === mark) ticks += 1;
    if (fence) {
      pushText(line);
      if (mark === fence.char && ticks >= fence.len && trimmed.length === ticks) fence = null;
      continue;
    }
    if (mark && ticks >= 3 && !(mark === "`" && trimmed.slice(ticks).includes("`"))) {
      fence = { char: mark, len: ticks };
      pushText(line);
      continue;
    }
    let pos = 0;
    while (pos < line.length) {
      const codeAt = line.indexOf("`", pos);
      let segmentEnd = line.length;
      let nextPos = line.length;
      if (codeAt !== -1) {
        let run = 1;
        while (line[codeAt + run] === "`") run += 1;
        const delim = "`".repeat(run);
        let close = line.indexOf(delim, codeAt + run);
        while (close !== -1 && (line[close - 1] === "`" || line[close + run] === "`")) {
          close = line.indexOf(delim, close + 1);
        }
        if (close !== -1) {
          segmentEnd = codeAt;
          nextPos = close + run;
        }
      }
      const chunk = line.slice(pos, segmentEnd);
      imgRe.lastIndex = 0;
      let at = 0;
      for (const match of chunk.matchAll(imgRe)) {
        pushText(chunk.slice(at, match.index));
        pieces.push(pictureOf(match));
        at = match.index + match[0].length;
      }
      pushText(chunk.slice(at));
      if (segmentEnd < nextPos) pushText(line.slice(segmentEnd, nextPos));
      pos = nextPos;
    }
  }
  return pieces;
}

/** The image kinds a note takes, by type, as their extension. */
export const NOTE_KINDS: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp" };

/** A name of its own in the note's folder, after the file's, plain in a path and in Markdown. */
export const nameFor = (name: string, extension: string) =>
  `${name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "image"}-${crypto.randomUUID().slice(0, 8)}.${extension}`;

/** The note a draft in a reply opens as: by its words, so it's the same one each time and on each device. */
export const draftNote = (session: string, text: string) => {
  let hash = 0;
  for (const char of text) hash = (Math.imul(hash, 31) + char.codePointAt(0)!) | 0;
  return `draft-${session}-${(hash >>> 0).toString(36)}-${text.length}`;
};

export const NOTE_WORDS = {
  search: "Search notes",
  new: "New note",
  noMatch: "No notes match.",
  save: "Save as note",
  /** On a finished draft in a reply. */
  edit: "Edit in Notes",
  chat: "Chat about this note",
  deleteTitle: "Delete this note?",
  /** After the note's name, in quotes. */
  deleted: "is removed with its chat. This can't be undone.",
  conflict: "This note changed elsewhere. Which version do you want to keep?",
  mine: "Keep mine",
  theirs: "Use theirs",
  both: "Keep both",
  unsaved: (error: string) => `Your last changes aren't saved yet: ${error}. They're kept here and saved with your next edit.`,
  kinds: "Notes take PNG, JPEG, GIF and WebP images.",
  // The Notes page's, on both apps.
  all: "All projects",
  newIn: "New note in",
  /** Under a new note's name in the list. */
  asYouType: "Saved as you type",
  recents: "Recents",
  noProjects: "Add a project to keep notes.",
  first: "Start your first note",
  firstLine: "Pick a blank page or one that's laid out already. You can change everything after.",
};

/** The Notes page's starters while there are no notes yet: a blank note or one laid out already. */
export const NOTE_STARTERS = [
  { name: "Blank note", line: "An empty page", head: "", body: "" },
  { name: "Checklist", line: "Steps to tick off", head: "✅ Checklist", body: "- [ ] First thing\n- [ ] Next thing\n" },
  { name: "Meeting notes", line: "Who, what, what's next", head: "🗓️ Meeting notes", body: "## Who\n\n## What we said\n\n## Next steps\n- " },
  { name: "Bug report", line: "What broke and how to see it", head: "🐛 Bug report", body: "## What happens\n\n## Steps\n1. \n\n## Expected\n" },
] as const;

/**
 * What a note's new chat in `project` ("" none) starts on, both apps' [D287]: the project's own model, else the last
 * picked there (Rust's), else its last session's, else the first `groups` offers.
 */
export function noteChatModel(project: string, projects: readonly Project[] | null | undefined, picks: ModelPicks | null | undefined, rows: readonly Row[], groups: readonly ModelGroup[]): ModelChoice | null {
  const p = projects?.find((each) => each.id === project);
  const own = p?.default_agent && p.default_model ? { provider: p.default_agent, model: p.default_model, effort: p.default_effort ?? null } : null;
  return reconcileEffort(startModel(own ?? picks?.[project], latestOf(rows as ModelRow[], project || null), groups, false), groups, () => false);
}

/** A new chat's model as `note … chat` takes it. */
export const modelArgs = (model: ModelChoice) => ["--backend", model.provider, "--model", model.model, ...(model.effort ? ["--effort", model.effort] : [])];
