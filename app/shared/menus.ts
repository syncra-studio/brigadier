// How the composer's `/` and `@` menus match what is typed, for both apps [D58].

import { ago } from "./prs";
import { tookWords } from "./scheduled";

/**
 * A row of the `@` menu: what a mention names. `label` is what its chip keeps (a path, a chat's title, a worker's
 * name). A `direct` row is no mention: picking it sends the next message to that worker alone. PROPOSED.
 */
export type Mention = {
  id: string;
  type: "file" | "folder" | "chat" | "worker" | "direct" | "tab" | "note" | "plugin";
  label: string;
  /** The row's name, when it isn't the label (a file's name for its path). */
  name?: string;
  /** Grey text after the name (a file's folder). */
  detail?: string;
  /** Grey text at the row's end. */
  hint?: string | null;
  /** When it was last touched, a worker's when it started or ended. */
  at?: number | null;
  /** Its heading inside its own section: "Working", "Finished". */
  part?: string;
  /** How well it matches what's typed: -1 the whole name, 0 its start, 1 inside it, 2 letters only in order. */
  rank?: number;
};

/** A part of the `@` list as the + menu and the phone ask for it: its heading, rows and a grey note under them. PROPOSED. */
export type MentionGroup = { title: string | null; items: Mention[]; note?: string };

/** A section of Rust's parted `mention` reply: its best rows, how many match (`total`) and how many it holds (`of`; null, not known). */
export type MentionSection = { id: string; title: string; items: Mention[]; total: number; of: number | null };
/** Rust's reply to `mention` with `part`; `likely`, with nothing typed: rows, and commands by their id alone. */
export type MentionAnswer = { query: string; groups: MentionSection[]; likely?: (Mention | { id: string; type: "command" })[] };

/** A `/` command's kind, the order the menu lists them in. */
export type CommandKind = "command" | "tool" | "skill" | "mcp" | "prompt";
/** The `/` and + menus' headings by kind. */
export const KIND_HEADINGS: Record<CommandKind, string> = { command: "Commands", tool: "Tools", skill: "Skills", mcp: "MCP servers", prompt: "MCP prompts" };

/**
 * Where `query` matches `text`, as the menus match: at its start, anywhere in it, or letter by letter in order.
 * The matched letters' positions and how good the match is (0 start, 1 anywhere, 2 in order); null: no match.
 */
export function fuzzyMatch(text: string, query: string): { rank: 0 | 1 | 2; at: number[] } | null {
  const lower = text.toLowerCase();
  const want = query.toLowerCase();
  const run = (from: number) => Array.from(want, (_, index) => from + index);
  if (lower.startsWith(want)) return { rank: 0, at: run(0) };
  const inside = lower.indexOf(want);
  if (inside >= 0) return { rank: 1, at: run(inside) };
  const at: number[] = [];
  let from = 0;
  for (const letter of want) {
    const found = lower.indexOf(letter, from);
    if (found < 0) return null;
    at.push(found);
    from = found + 1;
  }
  return { rank: 2, at };
}

/** What the `/` menu ranks a command by: its kind, its other names (Claude's `/review` for `/code-review`), and `from`, another agent's that runs there. */
type Ranked = { id: string; label: string; title?: string; kind: CommandKind; library?: boolean; aliases?: readonly string[] | null; from?: string };

/** Each id once, its first: rows are keyed by id, and a key twice leaves stray rows behind. */
export function uniqueById<T extends { id: string }>(list: readonly T[]): T[] {
  const seen = new Set<string>();
  return list.filter((each) => !seen.has(each.id) && !!seen.add(each.id));
}

/** Commands matching `query`, as `commandMatches` lists them, each with its `rank`: -1 a name typed whole, -0.5 a plugin's by its own name alone, 0 a name's start, 1 inside it, 1.5 another name's start, 2 letters only in order. */
function rankedCommands<T extends Ranked>(all: readonly T[], query: string): { command: T; rank: number }[] {
  const commands = uniqueById(all);
  const order = { command: 0, tool: 1, skill: 2, mcp: 3, prompt: 4 };
  const group = (command: T) => (command.from ? `5 ${command.from}` : `${order[command.kind]}`);
  // By its names without their `/`, so a name's start counts as one; never by its id, whose `command:` holds nearly any letter.
  const bare = (name: string) => name.toLowerCase().replace(/^\//, "");
  const want = bare(query);
  const names = (command: T) => [command.label, command.title ?? command.label, ...(command.aliases ?? [])].map(bare);
  // Its other names aren't on its row, so their start counts only while no row's own name holds the query: `/co` never lists `/usage` for its `/cost`.
  const rank = (command: T) => {
    const own = Math.min(...[command.label, command.title ?? command.label].map((name) => fuzzyMatch(bare(name), want)?.rank ?? 9));
    if (own < 2) return own;
    return names(command).some((name) => name.startsWith(want)) ? 1.5 : own;
  };
  // A name typed whole comes first, its group with it so no heading repeats: `/review` never picks `/ultrareview`.
  const exact = (command: T) => names(command).includes(want);
  const found = commands.filter(exact).map(group);
  const first = (command: T) => (found.includes(group(command)) ? 0 : 1);
  const ranked = commands.map((command) => ({ command, rank: rank(command) }));
  // Letters only in order are no match while a name holds the query as typed, as in the `@` menu. A name typed whole always is.
  const worst = Math.max(1, Math.min(2, ...ranked.map((each) => each.rank)));
  return ranked
    // `/browser` is Brigadier's before a plugin's `/plugin:browser`, as when a space ends it.
    .map((each) => (exact(each.command) ? { ...each, rank: [each.command.label, ...(each.command.aliases ?? [])].map(bare).includes(want) ? -1 : -0.5 } : each))
    .filter((each) => each.rank <= worst)
    .sort((a, b) => first(a.command) - first(b.command) || group(a.command).localeCompare(group(b.command)) || a.rank - b.rank || Number(!a.command.library) - Number(!b.command.library));
}

/** Commands matching `query`: a name typed whole first, then best first within each kind, the library's before the agent's own, the kinds in order so no heading repeats; another agent's last, by agent [D54]. */
export const commandMatches = <T extends Ranked>(all: readonly T[], query: string): T[] => rankedCommands(all, query).map(({ command }) => command);

/** What a `/` or `@` menu's row is: a pick, a section to step into (`named`: found by its own name, so what's typed goes), or the way back out to every section. */
export type MenuRow<C> = { key: string } & ({ type: "mention"; item: Mention } | { type: "command"; command: C } | { type: "section"; id: string; label: string; count?: number; more?: boolean; named?: boolean } | { type: "everywhere"; count: number });
/** Rows under one heading, `note` in grey before them. */
export type MenuBlock<C> = { title?: string; note?: string; rows: MenuRow<C>[] };
/** What a menu draws: `section`, the one stepped into, with how many of its rows match; `waiting`, nothing to show until the files come. */
export type MenuView<C> = { blocks: MenuBlock<C>[]; section?: { title: string; count: string }; waiting: boolean };

/** A section's matches: `of` null, not known yet. */
type Section<C> = { id: string; title: string; found: { row: MenuRow<C>; rank: number; part?: string }[]; total: number; of: number | null };

const LIKELY = 5;
const SHOWN = 5;
/** Files and folders are the last thing looked for by a plain word: few rows, after every other section. */
const SHOWN_PATHS = 3;
const PATHS = ["file", "folder"];
const FINISHED = "Finished";
/** What's typed looks like a path: it holds a `/`, or ends as a file's name does (`menus.tsx`). */
export const pathLike = (query: string) => /\/|\.[a-z]\w*$/i.test(query);

const commandRow = <C extends Ranked>(command: C): MenuRow<C> => ({ key: command.id, type: "command", command });
const mentionRow = <C>(item: Mention): MenuRow<C> => ({ key: `${item.type}:${item.id}`, type: "mention", item });
/** A row's name as the menus write it, without its `/`. */
export const commandName = (command: { label: string; title?: string; name?: string }) => command.name ?? (command.title ?? command.label).replace(/^\//, "");

const COMMAND_SECTIONS: readonly CommandKind[] = ["command", "skill", "tool", "mcp", "prompt"];
function commandSections<C extends Ranked>(all: readonly C[], query: string, kinds: readonly CommandKind[] = COMMAND_SECTIONS): Section<C>[] {
  const own = all.filter((command) => !command.from);
  const agents = [...new Set(all.flatMap((command) => command.from ?? []))];
  const matches = rankedCommands(kinds === COMMAND_SECTIONS ? all : own.filter((command) => kinds.includes(command.kind)), query);
  const section = (id: string, title: string, holds: (command: C) => boolean): Section<C> => {
    const found = matches.filter(({ command }) => holds(command)).map(({ command, rank }) => ({ row: commandRow(command), rank }));
    return { id, title, found, total: found.length, of: all.filter(holds).length };
  };
  return [
    ...kinds.map((kind) => section(kind, KIND_HEADINGS[kind], (command) => !command.from && command.kind === kind)),
    ...(kinds === COMMAND_SECTIONS ? agents.map((from) => section(`from:${from}`, `${from} · runs there`, (command) => command.from === from)) : []),
  ];
}

/** The `/` menu for what's typed, `at` the section stepped into. `picks`: the user's latest, newest first (Rust's `commands` reply). */
export function slashView<C extends Ranked>(all: readonly C[], picks: readonly string[], at: string | null, query: string): MenuView<C> {
  const commands = uniqueById(all);
  const picked = picks.flatMap((id) => commands.find((command) => command.id === id) ?? []);
  const likely = (picked.length ? picked : commandMatches(commands, "")).slice(0, LIKELY).map(commandRow);
  return menuView(commandSections(commands, query), likely, at, query, false);
}

/**
 * The `@` menu: Rust's `rest` (notes, chats, workers, tabs) and `files` (null: still listing) with the `/` list's own
 * skills, servers and tools (null: not listed yet), in one fixed order.
 */
export function mentionView<C extends Ranked>(rest: MentionAnswer, files: MentionAnswer | null, commands: readonly C[] | null, at: string | null, query: string): MenuView<C> {
  const found = (group: MentionSection): Section<C> => ({ ...group, found: group.items.map((item) => ({ row: mentionRow(item), rank: item.rank ?? 0, part: item.part })) });
  const own = commandSections(commands ?? [], query, ["skill", "mcp", "tool"]);
  const [ahead, after] = [["note", "chat"], ["worker", "direct", "tab"]].map((ids) => ids.flatMap((id) => rest.groups.filter((group) => group.id === id).map(found)));
  const paths = files ? files.groups.map(found) : [{ id: "file", title: "Files" }, { id: "folder", title: "Folders" }].map((each) => ({ ...each, found: [], total: 0, of: null }));
  let sections = [...ahead!, ...own, ...after!, ...paths];
  // Each of the sources left out its own loose matches; here, those of one while another holds the words as typed.
  const holds = sections.some((section) => section.found.some(({ rank }) => rank < 2));
  // While the files are still coming they may hold them, so loose ones wait; never those of the section stepped into.
  if (query && (!files || holds)) sections = sections.map((section) => (section.id === at || section.found.some(({ rank }) => rank < 2) ? section : { ...section, found: [], total: 0 }));
  const likely = (rest.likely ?? []).flatMap((pick) => {
    if (pick.type !== "command") return mentionRow<C>(pick);
    const command = commands?.find((each) => each.id === pick.id && !each.from && ["skill", "mcp", "tool"].includes(each.kind));
    return command ? commandRow(command) : [];
  });
  const once = likely.filter((row, index) => likely.findIndex((each) => each.key === row.key) === index);
  return menuView(sections, once.slice(0, LIKELY), at, query, files === null);
}

function menuView<C>(all: Section<C>[], likely: MenuRow<C>[], at: string | null, query: string, pending: boolean): MenuView<C> {
  const sections = all.filter((section) => section.of !== 0);
  const section = sections.find((each) => each.id === at);
  const open = (each: Section<C>): MenuRow<C> => ({ key: `in:${each.id}`, type: "section", id: each.id, label: each.title, count: each.of ?? undefined });
  const listing = (each: Section<C>) => pending && PATHS.includes(each.id);
  if (!section && !query) {
    const blocks = [
      { title: "Likely picks", rows: likely },
      { title: "Browse", rows: sections.map(open) },
    ].filter((block) => block.rows.length);
    return { blocks, waiting: false };
  }
  // Message directly lists the live workers again: a typed name finds each only once, under Workers.
  const everywhere = sections.filter((each) => each.id !== "direct");
  if (section) {
    // Under their own headings (Working, Finished) in the order they first come, Finished last.
    const parts = new Map<string, MenuBlock<C>>();
    for (const { row, part = "" } of [...section.found.filter((each) => each.part !== FINISHED), ...section.found.filter((each) => each.part === FINISHED)]) {
      const block = parts.get(part) ?? { title: part || undefined, rows: [] };
      parts.set(part, block);
      block.rows.push(row);
    }
    const blocks = [...parts.values()];
    const elsewhere = query ? everywhere.reduce((sum, each) => sum + (each === section ? 0 : each.total), 0) : 0;
    const waiting = listing(section);
    if (!section.found.length && !waiting) blocks.push({ rows: [], note: elsewhere ? `No results in ${section.title}` : "No results" });
    if (section.found.length < section.total) blocks.push({ rows: [], note: "Type to find the rest" });
    if (elsewhere) blocks.push({ rows: [{ key: "everywhere", type: "everywhere", count: elsewhere }] });
    const count = section.of === null ? "" : query ? `${section.total} of ${section.of}` : `${section.of}`;
    return { blocks, section: { title: section.title, count }, waiting: waiting && !blocks.length };
  }
  const path = pathLike(query);
  const tier = (each: Section<C>) => (PATHS.includes(each.id) ? (path ? 0 : 2) : 1);
  const best = (each: Section<C>) => Math.min(...each.found.map(({ rank }) => rank));
  const blocks: MenuBlock<C>[] = [];
  const add = (each: Section<C>, title: string, found: Section<C>["found"], total: number) => {
    if (!found.length) return;
    // One row more is shown rather than hidden behind a row of its own; never of files.
    const most = PATHS.includes(each.id) ? SHOWN_PATHS : total > SHOWN + 1 ? SHOWN : total;
    const rows = found.slice(0, most).map(({ row }) => row);
    if (rows.length < total) rows.push({ key: `more:${title}`, type: "section", id: each.id, label: `All matches in ${each.title}`, count: each.total, more: true });
    blocks.push({ title, rows });
  };
  const groups = everywhere
    .map((each) => ({ ...each, found: each.found.filter(({ part }) => part !== FINISHED) }))
    .sort((a, b) => tier(a) - tier(b) || (tier(a) === 1 ? best(a) - best(b) || 0 : 0));
  if (path && pending) blocks.push({ title: "Files", rows: [], note: "Searching…" });
  const list = (last: boolean) => groups.filter((each) => (tier(each) === 2) === last).forEach((each) => add(each, each.title, each.found, each.id === "worker" ? each.found.length : each.total));
  list(false);
  // A section by its own name: "message" steps into Message directly.
  const named = query.length > 1 ? sections.filter((each) => each.title.toLowerCase().split(" ").some((word) => word.startsWith(query.toLowerCase()))) : [];
  if (named.length) blocks.push({ title: "Sections", rows: named.map((each) => ({ ...open(each), named: true })) });
  list(true);
  const workers = everywhere.find((each) => each.id === "worker");
  const finished = workers?.found.filter(({ part }) => part === FINISHED) ?? [];
  if (workers) add(workers, "Finished workers", finished, finished.length);
  const waiting = pending && !blocks.some((block) => block.rows.length);
  if (!blocks.length && !waiting) blocks.push({ rows: [], note: "No results" });
  return { blocks, waiting };
}

/** What a row of the `@` menu says at its end: how a worker stands or how long it has worked, else when it was last touched. */
export const mentionHint = (item: Mention, now: number): string | undefined => item.hint || (!item.at ? undefined : item.part && item.part !== FINISHED ? tookWords(now - item.at) : ago(item.at, now));

/** What Rust keeps of a pick for the likely ones (`commands <owner> picked <pick>`); none of a file, or of who a message goes to. */
export const pickOf = (row: MenuRow<Ranked>): string | null => (row.type === "command" ? row.command.id : row.type === "mention" && row.item.type !== "direct" && !PATHS.includes(row.item.type) ? row.key : null);

/** A listed command typed whole as the message's first word and sent without picking it: its chip, so it runs and
 * never goes as dead text [D54]. A row that runs at once (Brigadier's own) is `ownTyped`'s. */
export function typedChip<T extends { id: string; label: string; kind: CommandKind; instant: boolean }>(text: string, commands: readonly T[]) {
  const word = /^\s*(\/\S+)/.exec(text)?.[1];
  const command = word ? commands.find((each) => !each.instant && each.label === word) : undefined;
  return command ? { kind: "command" as const, id: command.id, type: command.kind, label: command.label } : null;
}

/** A row of Rust's `commands` reply: `on`/`from`, another agent's (its name, its label) that runs there [D54, D60]. */
export type ListedCommand = { name: string; description?: string; hint?: string | null; aliases?: string[] | null; kind: CommandKind; instant: boolean; on?: string; from?: string; library?: boolean; title?: string; state?: string; through?: string | null };

/** A library server's hint: its sign-in as last known, or the agent that reaches it [D58]. */
const SERVER_HINTS: Record<string, string> = { signed_in: "Signed in", needs_sign_in: "Not signed in", cant_reach: "Can't reach" };
const serverHint = (each: ListedCommand) => (each.state === "through" ? `Through ${each.through ?? "your agents"}` : SERVER_HINTS[each.state ?? ""]);

/** A command as the `/` menu lists it, from Rust's `commands` reply; another agent's is a `run:<agent>:<name>` chip. */
export function listedCommand(each: ListedCommand) {
  // A prompt kept as Claude listed it before prompts had a kind of their own ("mcp", a server's); library names have no `_`.
  const kind = each.kind === "mcp" && each.name.startsWith("mcp__") ? "prompt" : each.kind;
  const id = each.on ? `run:${each.on}:${each.name}` : `${kind}:${each.name}`;
  // A library server's chip asks for it by its name: "Use Slack" [D58].
  const server = kind === "mcp" && !each.on;
  const hint = (server ? serverHint(each) : each.hint) || undefined;
  const chip = server ? `Use ${each.title || each.name}` : undefined;
  // A plugin's (`figma:figma-use`) by its own name, the plugin at the row's end; one named only by an id says none.
  const [, plugin, own] = (kind === "command" || kind === "skill") ? (/^([^:]+):(.+)$/.exec(each.name) ?? []) : [];
  return { id, kind, label: `/${each.name}`, name: server ? each.title || each.name : undefined, title: own && `/${own}`, plugin: plugin && !/^app-(\d|[a-f]){16,}$/.test(plugin) ? plugin : undefined, description: each.description || undefined, hint, aliases: each.aliases ?? undefined, from: each.from, instant: each.instant, library: each.library, chip };
}
