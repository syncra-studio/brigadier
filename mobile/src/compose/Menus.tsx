// The composer's `/`, `@` and + menus, as the desktop's composer/menus.tsx, kind-icons.tsx and tools.tsx: `/` and `@`
// a glass list as wide as the card just over it, in the rail's place: a few likely picks, then a row for each section,
// which a press opens. A pick is an icon, the name with the letters typed in bold, and its line in grey after it. The + is its own sheet (Plus.tsx).
import { Spinning } from "../Loader";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Pressable, ScrollView, type ScrollViewInstance, StyleSheet, Text, View } from "react-native";
import { cached, keep } from "../cache";
import { macNow, request } from "../link";
import { color, fontWeight, space, touch } from "../theme";
import { Glass } from "../Glass";
import { haptic } from "../haptics";
import { COMMAND_TONES, CommandSymbol, MentionSymbol, SectionSymbol } from "./KindIcons";
import { forMac } from "./state";
import { MENU_NOTES, NEW_SESSION_WORDS, matchedRuns, OVERNIGHT_WORDS, TOOL_LINES, WINDOWS_COMPUTER_TOOL_LINE } from "../../../app/shared/session/composer";
import { store } from "../../../app/shared/store";
import { type CommandKind, commandName, fuzzyMatch, type ListedCommand, listedCommand, type Mention, type MentionAnswer, type MentionGroup, mentionHint, type MentionSection, mentionView, type MenuRow as Row, type MenuView, pathLike, pickOf, slashView } from "../../../app/shared/menus";
import { ChevronLeft, ChevronRight } from "../../../app/ui/src/icons";
import { Search } from "../../../app/ui/src/icons/tab";
import { NOT_CONNECTED } from "../powers/powers";
import { isLinux, osOf } from "../pair/pair";
export { fuzzyMatch };
export type { Mention };

/** A `/` list row: the agent's command, or Brigadier's own; `run`, one the composer runs itself (/overnight). */
export type Command = { id: string; kind: CommandKind; label: string; /** Its name without its plugin's, and as its server writes it (listedCommand). */ title?: string; name?: string; plugin?: string; description?: string; instant: boolean; /** Its own icon from Rust: an SVG mark or an image. */ icon?: string | null; /** Its other names, which find it too. */ aliases?: readonly string[]; /** Another agent's, which runs there [D54]. */ from?: string; hint?: string; library?: boolean; chip?: string };

/** Brigadier's own tools, as the desktop's tools.tsx. */
const TOOLS: Command[] = TOOL_LINES.map(([id, line]): Command => ({ id, kind: "tool", label: `/${id}`, description: line, instant: false }));
/** Each computer's tools whose extension is off, as its `commands` reply last gave them. */
const offOf = store<ReadonlyMap<string, string[]>>(new Map());
const isOff = (id: string) => (offOf.get().get(macNow()) ?? cached<string[]>(macNow(), "toolsOff"))?.includes(id);
/** Those the computer signed in to has: computer use is macOS and Windows only (not Linux), worded for Windows there. */
export const tools = () => TOOLS.filter((tool) => !isOff(tool.id) && (tool.id !== "computer" || !isLinux())).map((tool) => (tool.id === "computer" && osOf() === "windows" ? { ...tool, description: WINDOWS_COMPUTER_TOOL_LINE } : tool));

/** The desktop's session/side.tsx NEW_SESSION and sessions/overnight.ts OVERNIGHT. */
export const NEW_SESSION: Command = { id: "new-session", kind: "command", ...NEW_SESSION_WORDS, instant: false };
export const OVERNIGHT: Command = { id: "overnight", kind: "command", ...OVERNIGHT_WORDS, instant: true };

/** The `/` or `@` menu a field has open: its trigger, what's typed after it, and where the trigger is. */
export type Menu = { kind: "/" | "@"; query: string; from: number };
/** The `/` and `@` menu state the session composer and New chat share; `opened` counts `/` menu openings, for useCommands. */
export function useMenu(words$: { current: string }) {
  const [menu, setMenu] = useState<Menu | null>(null);
  const [opened, setOpened] = useState(0);
  /** The `/` or `@` the caret is just after, at a word's start, and what's typed after it. */
  const look = (at: number) => {
    const hit = /(^|\s)([@/])([^\s@/]*)$/.exec(words$.current.slice(0, at));
    // A `/` menu opening asks for the commands again: Settings › Plugins may have changed since.
    if (hit?.[2] === "/" && menu?.kind !== "/") setOpened((times) => times + 1);
    setMenu(hit ? { kind: hit[2] as "/" | "@", query: hit[3]!, from: at - hit[3]!.length - 1 } : null);
  };
  /** The words with the trigger and what's typed up to `caret` given way to `put`, and the caret after it; the menu closes. None with no menu open. */
  const splice = (put: string, caret: number) => {
    if (!menu) return;
    setMenu(null);
    return { next: words$.current.slice(0, menu.from) + put + words$.current.slice(caret), at: menu.from + put.length };
  };
  return { menu, setMenu, opened, setOpened, look, splice };
}

/** Where the caret was moved to, held till the field reports it there or 300 ms pass: one already there never reports [D175]. */
export function usePlaced() {
  const [placed, setPlaced] = useState<number>();
  useEffect(() => { if (placed === undefined) return; const done = setTimeout(() => setPlaced(undefined), 300); return () => clearTimeout(done); }, [placed]);
  return [placed, setPlaced] as const;
}

/** A chip's colour in the text: a command's kind's; a note's orange; any other mention blue. */
export const chipTone = (chip: { kind: string; type?: string }) => (chip.kind === "command" ? COMMAND_TONES[chip.type as Command["kind"]] : chip.type === "note" ? color.warning : color.link);

/** A row's name, the letters the query matched in bold. */
export function MatchedText({ words, query }: { words: string; query: string }) {
  const runs = matchedRuns(words, query);
  if (!runs) return <>{words}</>;
  return <>{runs.map((each) => <Text key={each.from} style={each.hit && { fontWeight: fontWeight.semibold }}>{each.text}</Text>)}</>;
}

/** Each session's `/` list as its composer last read it, for the chips its answers draw, as the desktop's listedOf [D251]. */
export const listedOf = store<ReadonlyMap<string, Command[]>>(new Map());
const NONE: Command[] = [];

/**
 * The agent's commands from Rust and this session's chats, for the `/` and + menus, asked as the thread opens, again as
 * a turn starts or ends (`fresh`) and as a menu opens (`opened`); null while not read yet. `home`: Home's draft's agent
 * and project, as the desktop's useComposerCommands asks them: its backend undefined till known (loading), null none to ask [D178].
 */
export function useCommands(id: string, fresh: unknown, opened: number, home?: { backend?: string | null; project?: string }) {
  const { run } = forMac();
  const pk = macNow();
  // Home's list is kept by what it was asked for: another agent's or project's never reads as this one's.
  const key = home ? `${id} ${home.backend} ${home.project}` : id;
  // Till its composer reads it, the list as this computer last gave it, on the device [D98].
  const all = useSyncExternalStore(listedOf.subscribe, () => (home && !home.backend ? (home.backend === null ? NONE : null) : (listedOf.get().get(key) ?? cached<Record<string, Command[]>>(pk, "commands")?.[key] ?? null)));
  // An older computer still lists /compact, which is never offered.
  const listed = useMemo(() => all && all.filter((each) => each.label !== "/compact"), [all]);
  // None till the computer answers, so the + sheet waits rather than says there are none.
  const [chats, setChats] = useState<Mention[] | null>(null);
  useEffect(() => {
    let live = true;
    // Home with no agent asks no commands, but still its chats.
    if (!home || home.backend) void run(["commands", id, ...(home ? ["--backend", home.backend!, ...(home.project ? ["--project", home.project] : [])] : [])]).then((reply) => {
      if (!live) return;
      const list: (ListedCommand & { icon?: string | null })[] = reply.ok ? (reply.commands ?? []) : [];
      const commands = list.map((each) => ({ ...listedCommand(each), icon: each.icon }));
      // Before the list, whose change redraws the menus.
      if (Array.isArray(reply.tools_off)) (keep(pk, "toolsOff", reply.tools_off), offOf.set(new Map(offOf.get()).set(pk, reply.tools_off)));
      listedOf.set(new Map(listedOf.get()).set(key, commands));
      if (reply.ok && Array.isArray(reply.picks)) setPicks(pk, reply.picks);
      // shortcut: the newest 20 sessions' lists only, by when they were read; enough for the threads the cache keeps.
      if (reply.ok) keep(pk, "commands", Object.fromEntries([...Object.entries(cached<Record<string, Command[]>>(pk, "commands") ?? {}).filter(([each]) => each !== key).slice(-19), [key, commands]]));
    });
    try {
      request({ op: "mention", owner: id, q: "", ...(home?.project ? { project: home.project } : {}) }, (reply) => {
        if (live) setChats(reply.ok && Array.isArray(reply.groups) ? reply.groups.flatMap((group: MentionGroup) => (group.items ?? []).filter((item) => item.type === "chat")) : []);
      });
    } catch {
      // Not connected: no chats in the + menu.
      setChats([]);
    }
    return () => void (live = false);
  }, [key, fresh, opened]);
  return { listed, chats };
}

/** Each computer's latest picks, newest first, as its `commands` reply last gave them. */
const picksOf = store<ReadonlyMap<string, string[]>>(new Map());
const NO_PICKS: string[] = [];
const setPicks = (pk: string, picks: string[]) => (keep(pk, "picks", picks), picksOf.set(new Map(picksOf.get()).set(pk, picks)));
function usePicks() {
  const pk = macNow();
  return useSyncExternalStore(picksOf.subscribe, () => picksOf.get().get(pk) ?? cached<string[]>(pk, "picks") ?? NO_PICKS);
}
/** A row picked in `id`'s menu: first of the likely ones at once, and kept by the computer. An older one refuses it, which loses nothing. */
function keepPick(id: string, row: Step) {
  const pick = pickOf(row);
  if (!pick) return;
  const pk = macNow();
  setPicks(pk, [pick, ...(picksOf.get().get(pk) ?? cached<string[]>(pk, "picks") ?? []).filter((each) => each !== pick)]);
  void forMac().run(["commands", id, "picked", pick]);
}

type Step = Row<Command>;
/** What a menu draws, for the query and section it answers. */
type Drawn = { view: MenuView<Command>; query: string; at: string | null };

/** Waiting longer than a moment: a reply that comes within it shows with nothing drawn before it, as the desktop's step-menu.tsx. */
function useSlow(waiting: boolean) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    setSlow(false);
    if (!waiting) return;
    const timer = setTimeout(() => setSlow(true), 150);
    return () => clearTimeout(timer);
  }, [waiting]);
  return slow;
}

/**
 * A menu's view, as the desktop's step-menu.tsx by touch: a press on a section opens it, the row on top goes back.
 * `now`: the view for what's typed, null till it's answered; the last one stays till then. `onErase` takes away what's typed.
 */
function StepMenu({ now, query, at, setAt, waitWords, onPick, onErase }: { now: MenuView<Command> | null; query: string; at: string | null; setAt: (at: string | null) => void; waitWords: string; onPick: (row: Step) => void; onErase: () => void }) {
  const kept = useRef<Drawn | null>(null);
  const ready = !!now && !now.waiting;
  if (ready) kept.current = { view: now, query, at };
  const slow = useSlow(!ready);
  const waits = slow && !ready && (!kept.current || !!now);
  const drawn: Drawn | null = waits ? { view: { blocks: [], section: now?.section, waiting: true }, query, at } : kept.current;
  const list = useRef<ScrollViewInstance>(null);
  // Another view, or other words, start at the top; rows that come in later move nothing.
  useLayoutEffect(() => list.current?.scrollTo({ y: 0, animated: false }), [drawn?.query, drawn?.at]);
  if (!drawn) return null;
  const { blocks, section } = drawn.view;
  const press = (row: Step) => {
    if (row.type === "everywhere") return setAt(null);
    if (row.type !== "section") return onPick(row);
    // Found by its own name: what's typed named the section, and searches nothing in it.
    if (row.named && query) onErase();
    setAt(row.id);
  };
  return (
    <Glass style={st.panel}>
      {section ? (
        <Pressable accessibilityRole="button" accessibilityLabel={`Back from ${section.title}`} onPress={() => (haptic.select(), setAt(null))} style={({ pressed }) => [st.row, st.back, pressed && { backgroundColor: color.fill }]}>
          <View style={st.icon}><ChevronLeft width={20} height={20} color={color.mutedForeground} /></View>
          <Text style={[st.title, { fontWeight: fontWeight.semibold }]} numberOfLines={1}>{section.title}</Text>
          <Text style={st.detail}>{section.count}</Text>
        </Pressable>
      ) : null}
      <ScrollView ref={list} style={{ flexGrow: 0 }} contentContainerStyle={st.gutter} keyboardShouldPersistTaps="always">
        {waits ? <Spinning words={waitWords} /> : null}
        {blocks.map((block, index) => (
          <View key={block.title ?? `block-${index}`}>
            {block.title ? <Text accessibilityRole="header" style={st.heading}>{block.title}</Text> : null}
            {block.note ? <View style={st.note}><Text style={st.noteText}>{block.note}</Text></View> : null}
            {block.rows.map((row) => <StepRow key={row.key} row={row} query={drawn.query} onPress={() => press(row)} />)}
          </View>
        ))}
      </ScrollView>
    </Glass>
  );
}

/** One row, as tall as a finger needs: a pick's icon, name, its line in grey and a hint at its end; a section's name, count and ›. */
function StepRow({ row, query, onPress }: { row: Step; query: string; onPress: () => void }) {
  const shared = { accessibilityRole: "button" as const, onPress: () => (haptic.select(), onPress()), style: ({ pressed }: { pressed: boolean }) => [st.row, pressed && { backgroundColor: color.fill }] };
  if (row.type === "section" || row.type === "everywhere") {
    const more = row.type === "section" && row.more;
    const label = row.type === "section" ? row.label : "Search everywhere";
    return (
      <Pressable {...shared} accessibilityLabel={row.count === undefined ? label : `${label}, ${row.count}`}>
        {more ? null : <View style={st.icon}>{row.type === "section" ? <SectionSymbol id={row.id} /> : <Search width={20} height={20} color={color.mutedForeground} />}</View>}
        <Text style={[st.title, { flexShrink: 1 }, more && { color: color.mutedForeground }]} numberOfLines={1}>{label}</Text>
        <Text style={[st.detail, { flex: 1 }]}>{row.count}</Text>
        <ChevronRight width={13} height={13} color={color.mutedForeground} />
      </Pressable>
    );
  }
  const [symbol, name, detail, hint] = row.type === "mention"
    ? [<MentionSymbol item={row.item} />, row.item.name ?? row.item.label, row.item.detail, mentionHint(row.item, Date.now())]
    : [<CommandSymbol command={row.command} />, commandName(row.command), row.command.description, row.command.plugin ?? row.command.hint];
  return (
    <Pressable {...shared}>
      <View style={st.icon}>{symbol}</View>
      <Text style={[st.title, detail ? { flexShrink: 1 } : { flex: 1 }]} numberOfLines={1}><MatchedText words={name} query={query} /></Text>
      {detail ? <Text style={[st.detail, { flex: 1 }]} numberOfLines={1}>{detail}</Text> : null}
      {hint ? <Text style={st.hint} numberOfLines={1}>{hint}</Text> : null}
    </Pressable>
  );
}

/** The `/` menu: Brigadier's tools, the agent's commands and `extra`. `id`: whose, for its picks. Keyed by where its trigger is, so it opens on its first view. */
export function Commands({ id, listed, extra, query, onPick, onErase }: { id: string; listed: Command[] | null; extra: Command[]; query: string; onPick: (command: Command) => void; onErase: () => void }) {
  const [at, setAt] = useState<string | null>(null);
  const picks = usePicks();
  const pick = (row: Step) => {
    if (row.type !== "command") return;
    onPick(row.command);
    keepPick(id, row);
  };
  return <StepMenu now={listed && slashView([...tools(), ...listed, ...extra], picks, at, query)} query={query} at={at} setAt={setAt} waitWords={MENU_NOTES.loading} onPick={pick} onErase={onErase} />;
}

/** The sections an older computer's groups, which have no ids, make: one for each kind of row it sent. */
const OLD_SECTIONS: [Mention["type"], string][] = [["note", "Notes"], ["chat", "Chats"], ["worker", "Workers"], ["direct", "Message directly"], ["tab", "Browser tabs"], ["file", "Files"], ["folder", "Folders"]];
function oldAnswer(query: string, groups: MentionGroup[], paths: boolean): MentionAnswer {
  // By its name or its label (a path whole); one found by neither holds the words in a note's text, which the row doesn't carry.
  const rank = (item: Mention) => Math.min(...[item.name ?? item.label, item.label].map((text) => fuzzyMatch(text, query)?.rank ?? 9));
  const all = groups.flatMap((group) => group.items ?? []).map((item) => ({ ...item, rank: rank(item) === 9 ? 1 : rank(item) }));
  return {
    query,
    groups: OLD_SECTIONS.filter(([type]) => (type === "file" || type === "folder") === paths).map(([type, title]) => {
      const items = all.filter((item) => item.type === type);
      // It sends only what matches: how many there are is known with nothing typed.
      return { id: type, title, items, total: items.length, of: query ? null : items.length };
    }),
  };
}

/** What the computer answered for `query`: `files` null while it still lists them; `failed`, why it answered nothing. */
type Found = { query: string; rest: MentionAnswer; files: MentionAnswer | null; failed?: string };

/** The `@` menu: the computer's sections for the query, only the last asked shown [D127], with `listed`'s skills, servers and tools; `onDirect`, Message directly. */
export function Mentions({ id, project, listed, query, onPick, onCommand, onDirect, onErase }: { id: string; /** Home's draft's project. */ project?: string; listed: Command[] | null; query: string; onPick: (item: Mention) => void; onCommand: (command: Command) => void; onDirect?: (worker: Mention) => void; onErase: () => void }) {
  const [at, setAt] = useState<string | null>(null);
  const [found, setFound] = useState<Found | null>(null);
  useEffect(() => {
    let live = true;
    let rest: MentionAnswer | null = null;
    let files: MentionAnswer | null = null;
    const none: MentionAnswer = { query, groups: [] };
    const show = () => rest && setFound({ query, rest, files });
    const fail = (failed: string) => setFound({ query, rest: none, files: none, failed });
    const ask = (part: "rest" | "paths" | null, answered: (reply: Record<string, any>) => void) => {
      try {
        request({ op: "mention", owner: id, q: query, ...(part && { part }), ...(project ? { project } : {}) }, (reply) => { if (live) answered(reply); });
      } catch {
        fail(NOT_CONNECTED);
      }
    };
    const parted = (reply: Record<string, any>) => reply.ok && Array.isArray(reply.groups) && reply.groups.every((group: Partial<MentionSection>) => group.id);
    const go = () => {
      ask("rest", (reply) => {
        if (parted(reply)) return (rest = reply as MentionAnswer), show();
        // An older computer knows no parts: everything in one answer.
        ask(null, (whole) => {
          if (!whole.ok || !Array.isArray(whole.groups)) return fail(whole.error ?? NOT_CONNECTED);
          rest = oldAnswer(query, whole.groups, false);
          files = oldAnswer(query, whole.groups, true);
          show();
        });
      });
      // Files that can't be listed are none; never over an older computer's, which came with the rest.
      ask("paths", (reply) => ((files = parted(reply) ? (reply as MentionAnswer) : (files ?? none)), show()));
    };
    const timer = setTimeout(go, query ? 150 : 0);
    return () => { live = false; clearTimeout(timer); };
  }, [id, project, query]);
  const results = found?.query === query ? found : null;
  // A path is looked for among the files: a moment for them to come first, so they land above nothing already read.
  const holding = useSlow(!!results && !results.files && pathLike(query));
  const view = (): MenuView<Command> | null => {
    if (!results || (!results.files && pathLike(query) && !holding)) return null;
    if (results.failed) return { blocks: [{ rows: [], note: results.failed }], waiting: false };
    // Message directly only where it goes.
    const rest = onDirect ? results.rest : { ...results.rest, groups: results.rest.groups.filter((group) => group.id !== "direct") };
    return mentionView(rest, results.files, listed && [...tools(), ...listed], at, query);
  };
  const pick = (row: Step) => {
    if (row.type === "command") onCommand(row.command);
    else if (row.type === "mention") row.item.type === "direct" ? onDirect?.(row.item) : onPick(row.item);
    keepPick(id, row);
  };
  return <StepMenu now={view()} query={query} at={at} setAt={setAt} waitWords={MENU_NOTES.searching} onPick={pick} onErase={onErase} />;
}

// iOS's own list in a menu: 17 pt rows a finger tall, a 13 pt grey heading over each group, no borders, on glass.
const st = StyleSheet.create({
  // 4 over the card: the column's gap, less 4.
  panel: { maxHeight: touch * 7.5, marginBottom: -space(1), borderRadius: 22, overflow: "hidden" },
  gutter: { paddingVertical: space(1.5) },
  heading: { fontSize: 13, lineHeight: 18, color: color.mutedForeground, paddingHorizontal: 16, paddingTop: space(2), paddingBottom: space(1) },
  note: { minHeight: touch, justifyContent: "center", paddingHorizontal: 16 },
  noteText: { fontSize: 15, color: color.mutedForeground },
  row: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: touch, paddingHorizontal: 16 },
  back: { borderBottomWidth: 1, borderBottomColor: color.border },
  icon: { width: 24, alignItems: "center", justifyContent: "center" },
  title: { fontSize: 17, color: color.foreground },
  detail: { fontSize: 15, color: color.mutedForeground },
  // A long hint (a usage line) shrinks before the name does.
  hint: { fontSize: 13, color: color.mutedForeground, flexShrink: 1, maxWidth: "40%", marginStart: "auto" },
});
