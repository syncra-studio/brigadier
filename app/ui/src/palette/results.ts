// What ⌘K lists and in what order: empty, where the user last was; typed, the best match whatever its kind.
import type { Candidate } from "../projects/adding";
import type { Project } from "../projects/projects";
import type { SessionRow } from "../sidebar/words";
import { ADD_WORDS } from "../../../shared/projects";
import type { Hit } from "../../../shared/rows";
import type { Command } from "./commands";
import { ranKey, type Visit, worth } from "./visits";

/** Where the typed letters are in a name. */
export type Spans = [number, number][];
/** `key`: its id in the user's visits. */
export type Result = { key: string; at?: Spans } & (
  | { kind: "project"; id: string; project: Project; count: number }
  | { kind: "session"; id: string; row: SessionRow; hit?: Hit }
  | { kind: "command"; id: string; command: Command }
  | { kind: "add"; id: string; candidate: Candidate }
);
export type Group = { value: "Recent" | "Commands" | "Go to" | "Results" | "In messages" | typeof ADD_WORDS.notAdded; items: Result[] };

const MAX = 50;
const RECENT = 8;
const IN_MESSAGES = 5;
/** Empty, the commands listed: what's done most, and the chat in front's own. */
const MAIN = new Set(["new-chat", "next-waiting", "archive", "rename", "new-schedule", "add-project"]);

const WORD = /[\p{L}\p{N}]+/gu;
const fold = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** `text` with case and accents aside, and where each of its letters is in `text`. */
function folded(text: string): { name: string; where: (at: number) => number } {
  const name = fold(text);
  if (name.length === text.length) return { name, where: (at) => at };
  const from = [...text.matchAll(/./gsu)].flatMap((char) => [...fold(char[0])].flatMap((each) => Array<number>(each.length).fill(char.index)));
  return { name, where: (at) => from[at] ?? text.length };
}

/** `at`: the letters found in the name; `rank` first, then `late` among those the user opens alike. */
type Match = { rank: number; late: number; at: Spans };

/**
 * How `text` matches `query`, best first: the whole name; each word at a word's start; the starts of words in a row
 * ("nc" is New chat); inside a word; by its other words (`also`); every letter in order with small gaps. Null: it doesn't.
 */
function matchOf(text: string, query: string, also = ""): Match | null {
  const typed = fold(query.trim());
  const words = typed.match(WORD);
  if (!words) return null;
  const { name, where } = folded(text);
  const starts = [...name.matchAll(WORD)].map((word) => word.index);
  const found = (rank: number, parts: [at: number, length: number][], late = 0): Match => ({ rank, late, at: parts.map(([at, length]) => [where(at), where(at + length)]) });

  if (name === typed) return found(0, [[0, name.length]]);
  const begins = words.map((word) => [starts.find((start) => name.startsWith(word, start)) ?? -1, word.length] as [number, number]);
  if (begins.every(([at]) => at >= 0)) return found(1, begins, name.startsWith(typed) ? 0 : 1);

  const letters = words.join("");
  // Each search's dead ends, by place and letters taken: a name of repeated letters would be tried without end.
  const ended = new Set<string>();
  // One letter is inside nearly every name.
  if (letters.length > 1) {
    const inRow = (word: number, taken: number): [number, number][] | null => {
      if (taken === letters.length) return [];
      const start = starts[word];
      if (start === undefined || ended.has(`row ${word} ${taken}`)) return null;
      let length = 0;
      while (taken + length < letters.length && name[start + length] === letters[taken + length]) length++;
      for (; length > 0; length--) {
        const rest = inRow(word + 1, taken + length);
        if (rest) return [[start, length], ...rest];
      }
      ended.add(`row ${word} ${taken}`);
      return null;
    };
    for (let word = 0; word < starts.length; word++) {
      const row = inRow(word, 0);
      if (row) return found(2, row);
    }
    const inside = words.map((word) => [name.indexOf(word), word.length] as [number, number]);
    if (inside.every(([at]) => at >= 0)) return found(3, inside);
  }
  const others = fold(also).match(WORD) ?? [];
  if (words.every((word, at) => begins[at]![0] >= 0 || others.some((other) => other.startsWith(word)))) return found(4, begins.filter(([at]) => at >= 0));

  if (letters.length < 4) return null;
  const near = (from: number, taken: number): [number, number][] | null => {
    if (taken === letters.length) return [];
    if (ended.has(`near ${from} ${taken}`)) return null;
    for (let at = from; at <= from + 2; at++) {
      const rest = name[at] === letters[taken] ? near(at + 1, taken + 1) : null;
      if (rest) return [[at, 1], ...rest];
    }
    ended.add(`near ${from} ${taken}`);
    return null;
  };
  for (const start of starts) {
    const rest = name[start] === letters[0] ? near(start + 1, 1) : null;
    if (rest) return found(5, [[start, 1], ...rest]);
  }
  return null;
}

/** The user's own chat: not a worker, reviewer, scheduled run or schedule's setup; theirs come before the others. */
const isOwn = (row: SessionRow) => !row.worker && !row.schedule && !row.scheduling;

const ofChat = (row: SessionRow) => ({ key: `session:${row.id}`, kind: "session" as const, id: row.id, row });
const ofCommand = (command: Command) => ({ key: command.id, kind: "command" as const, id: command.id, command });
const ofProject = (project: Project, rows: SessionRow[]) => ({ key: `project:${project.id}`, kind: "project" as const, id: project.id, project, count: rows.filter((row) => row.project === project.id).length });
const ofAdd = (candidate: Candidate) => ({ key: `add:${candidate.key}`, kind: "add" as const, id: candidate.key, candidate });

/** `rows`: none archived. `here`: where the user is, a visit's key. `only`: commands and places alone, ⇧⌘P. */
type Listed = { rows: SessionRow[]; projects: Project[]; commands: Command[]; visits: Visit[]; here: string | null; only: boolean };

/** Nothing typed: where the user last was, newest first, filled up with their latest chats, then the main commands; ⇧⌘P every command and place. */
function untyped({ rows, projects, commands, visits, here, only }: Listed): Group[] {
  const open = commands.filter((command) => !command.typed);
  if (only) return [
    { value: "Commands", items: open.filter((command) => !command.place).map(ofCommand) },
    { value: "Go to", items: open.filter((command) => command.place).map(ofCommand) },
  ];
  const latest = rows
    .filter((row) => isOwn(row) && row.state !== "stopped" && !(row as { noteChat?: boolean }).noteChat)
    .toSorted((a, b) => (b.updated ?? b.sent) - (a.updated ?? a.sent));
  // One gone or archived since is in none of these, so it drops out.
  const places = new Map<string, Result>([
    ...projects.map((project) => ofProject(project, rows)),
    ...rows.map(ofChat),
    ...commands.filter((command) => command.place).map(ofCommand),
  ].map((each) => [each.key, each]));
  const keys = new Set([...visits.map((each) => each.key), ...latest.map((row) => `session:${row.id}`)]);
  return [
    { value: "Recent", items: [...keys].flatMap((key) => (key !== here && places.get(key)) || []).slice(0, RECENT) },
    { value: "Commands", items: commands.filter((command) => MAIN.has(command.id)).map(ofCommand) },
  ];
}

/** Every kind by name in one list, the best match first, and what the user opens often and lately first among matches alike. */
function named({ rows, projects, commands, visits, only }: Listed, query: string): Result[] {
  const now = Date.now();
  const often = new Map(visits.map((each) => [each.key, worth(each, now)]));
  const found = <T,>(each: T, name: string, result: (each: T) => Result, also?: string) => {
    const match = matchOf(name, query, also);
    if (!match) return [];
    const it = { ...result(each), at: match.at };
    return [{ ...match, it, often: (often.get(it.key) ?? 0) + (often.get(ranKey(it.key)) ?? 0) }];
  };
  const chats = rows.toSorted((a, b) => Number(!isOwn(a)) - Number(!isOwn(b)) || b.sent - a.sent);
  return [
    ...(only ? [] : projects.flatMap((each) => found(each, each.name, (project) => ofProject(project, rows)))),
    ...commands.flatMap((each) => found(each, each.title, ofCommand, each.also)),
    ...(only ? [] : chats.flatMap((each) => found(each, each.title, ofChat))),
  ]
    .toSorted((a, b) => a.rank - b.rank || b.often - a.often || a.late - b.late)
    .slice(0, MAX)
    .map(({ it }) => it);
}

/** What ⌘K lists for `query`: typed, those found by name, then `adds`, the projects not added yet, then chats by message text (`hits`). */
export function results(listed: Listed, query: string, adds: Candidate[], hits: Hit[]): Group[] {
  if (!query) return untyped(listed).filter((group) => group.items.length > 0);
  const items = named(listed, query);
  const shown = new Set(items.map((each) => each.key));
  const byId = new Map(listed.rows.map((row) => [row.id, row]));
  const texted = hits.flatMap((hit) => {
    const row = byId.get(hit.id);
    return row && !shown.has(`session:${hit.id}`) ? [{ ...ofChat(row), hit }] : [];
  });
  const groups: Group[] = [
    { value: "Results", items },
    { value: ADD_WORDS.notAdded, items: adds.map(ofAdd) },
    { value: "In messages", items: texted.toSorted((a, b) => Number(!isOwn(a.row)) - Number(!isOwn(b.row))).slice(0, IN_MESSAGES) },
  ];
  return groups.filter((group) => group.items.length > 0);
}

/**
 * `groups` with each row where it was: `order` keeps every row shown for this query, and one that lands late (a list of
 * notes, a tab) goes after them, so none moves under the user. Message matches come once, below them all.
 */
export function steady(groups: Group[], order: Map<string, number>): Group[] {
  return groups.map((group) => {
    if (group.value === "In messages") return group;
    const items = group.items.toSorted((a, b) => (order.get(a.key) ?? order.size) - (order.get(b.key) ?? order.size));
    for (const { key } of items) if (!order.has(key)) order.set(key, order.size);
    return { ...group, items };
  });
}
