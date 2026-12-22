// How the composer's `/` and `@` menus match what is typed, for both apps [D58].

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
  hint?: string;
};

/** A part of the `@` menu: its heading, rows and a grey note under them. PROPOSED. */
export type MentionGroup = { title: string | null; items: Mention[]; note?: string };

/** A `/` command's kind, the order the menu lists them in. */
export type CommandKind = "command" | "tool" | "skill" | "mcp" | "prompt";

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
type Ranked = { id: string; label: string; kind: CommandKind; library?: boolean; aliases?: readonly string[] | null; from?: string };

/** A row's group: the agent's own skills, its plugins' too, are among its commands; the library's skills and servers
 * group apart [D6, D58]. */
export const commandGroup = (command: { kind: CommandKind; library?: boolean }) => (command.kind === "skill" && !command.library ? "command" : command.kind);

/** Each id once, its first: rows are keyed by id, and a key twice leaves stray rows behind. */
export function uniqueById<T extends { id: string }>(list: readonly T[]): T[] {
  const seen = new Set<string>();
  return list.filter((each) => !seen.has(each.id) && !!seen.add(each.id));
}

/** Commands matching `query`: a name typed whole first, then best first within each kind, the kinds in order so no heading repeats; another agent's last, by agent [D54]. */
export function commandMatches<T extends Ranked>(all: readonly T[], query: string): T[] {
  const commands = uniqueById(all);
  const order = { command: 0, tool: 1, skill: 2, mcp: 3, prompt: 4 };
  const group = (command: T) => (command.from ? `5 ${command.from}` : `${order[commandGroup(command)]}`);
  // By its names without their `/`, so a name's start counts as one; never by its id, whose `command:` holds nearly any letter.
  const bare = (name: string) => name.toLowerCase().replace(/^\//, "");
  const want = bare(query);
  const names = (command: T) => [command.label, ...(command.aliases ?? [])].map(bare);
  // Its other names aren't on its row, so their start counts only while no row's own name holds the query: `/co` never lists `/usage` for its `/cost`.
  const rank = (command: T) => {
    const own = fuzzyMatch(bare(command.label), want)?.rank ?? 4;
    if (own < 2) return own;
    return names(command).some((name) => name.startsWith(want)) ? 2 : own + 1;
  };
  // A name typed whole comes first, its group with it so no heading repeats: `/review` never picks `/ultrareview`.
  const exact = (command: T) => (names(command).includes(want) ? 0 : 1);
  const found = commands.filter((command) => exact(command) === 0).map(group);
  const first = (command: T) => (found.includes(group(command)) ? 0 : 1);
  const ranked = commands.map((command) => ({ command, rank: rank(command), exact: exact(command) }));
  // Letters only in order are no match while a name holds the query as typed, as in the `@` menu. A name typed whole always is.
  const worst = Math.max(1, Math.min(3, ...ranked.map(({ rank }) => rank)));
  return ranked
    .filter(({ rank, exact }) => rank <= worst || exact === 0)
    .sort((a, b) => first(a.command) - first(b.command) || group(a.command).localeCompare(group(b.command)) || a.exact - b.exact || a.rank - b.rank)
    .map(({ command }) => command);
}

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
  return { id, kind, label: `/${each.name}`, description: each.description || undefined, hint, aliases: each.aliases ?? undefined, from: each.from, instant: each.instant, library: each.library, chip };
}
