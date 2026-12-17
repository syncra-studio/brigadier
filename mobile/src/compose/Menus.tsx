// The composer's `/`, `@` and + menus, as the desktop's composer/menus.tsx, kind-icons.tsx and tools.tsx: `/` and `@`
// a glass list as wide as the card just over it, in the rail's place, headed by kind, each row an icon, the name with
// the letters typed in bold, and its line in grey after it. The + is its own sheet (Plus.tsx).
import { Spinning } from "../Loader";
import { type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { cached, keep } from "../cache";
import { macNow, request } from "../link";
import { color, fontWeight, mono, opacity, space, touch } from "../theme";
import { Glass } from "../Glass";
import { haptic } from "../haptics";
import { COMMAND_TONES, CommandSymbol, MentionSymbol } from "./KindIcons";
import { forMac } from "./state";
import { commandHeading, MENU_NOTES, NEW_SESSION_WORDS, OVERNIGHT_WORDS, TOOL_LINES } from "../../../app/shared/session/composer";
import { store } from "../../../app/shared/store";
import { commandMatches, type CommandKind, fuzzyMatch, type ListedCommand, listedCommand, type Mention, type MentionGroup } from "../../../app/shared/menus";
import { isLinux } from "../pair/pair";
export { fuzzyMatch };
export type { Mention };

/** A `/` list row: the agent's command, or Brigadier's own; `run`, one the composer runs itself (/overnight). */
export type Command = { id: string; kind: CommandKind; label: string; description?: string; instant: boolean; /** Its own icon from Rust: an SVG mark or an image. */ icon?: string | null; /** Its other names, which find it too. */ aliases?: readonly string[]; /** Another agent's, which runs there [D54]. */ from?: string; hint?: string; library?: boolean; chip?: string };

/** Brigadier's own tools, as the desktop's tools.tsx. */
const TOOLS: Command[] = TOOL_LINES.map(([id, line]): Command => ({ id, kind: "tool", label: `/${id}`, description: line, instant: false }));
/** Those the computer signed in to has: computer use is macOS and Windows only (not Linux). */
export const tools = () => TOOLS.filter((tool) => tool.id !== "computer" || !isLinux());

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
export const chipTone = (chip: { kind: string; type: string }) => (chip.kind === "command" ? COMMAND_TONES[chip.type as Command["kind"]] : chip.type === "note" ? color.warning : color.link);

/** A row's name, the letters the query matched in bold. */
export function MatchedText({ words, query }: { words: string; query: string }) {
  const match = query ? fuzzyMatch(words, query) : null;
  if (!match) return <>{words}</>;
  const hit = new Set(match.at);
  const runs: { from: number; words: string; hit: boolean }[] = [];
  Array.from(words).forEach((letter, index) => {
    const last = runs[runs.length - 1];
    if (last && last.hit === hit.has(index)) last.words += letter;
    else runs.push({ from: index, words: letter, hit: hit.has(index) });
  });
  return <>{runs.map((each) => <Text key={each.from} style={each.hit && { fontWeight: fontWeight.semibold }}>{each.words}</Text>)}</>;
}

/** The panel: glass over the card, as wide as it; it scrolls past about seven rows' worth. */
export function Panel({ children }: { children: ReactNode }) {
  return (
    <Glass style={st.panel}>
      <ScrollView style={{ flexGrow: 0 }} contentContainerStyle={st.gutter} keyboardShouldPersistTaps="always">
        {children}
      </ScrollView>
    </Glass>
  );
}
export const MenuHeading = ({ children }: { children: string }) => <Text style={st.heading}>{children}</Text>;
export const MenuNote = ({ children }: { children: string }) => (
  <View style={st.note}>
    <Text style={st.noteText}>{children}</Text>
  </View>
);

/**
 * One row, as the desktop's itemClasses with its MenuRow: icon, name, its line in grey after it, a hint at its end
 * (`mono`: a worker's); as tall as a finger needs.
 */
export function MenuRow({ icon, title, detail, hint, mono: code = false, disabled, onPress }: { icon?: ReactNode; title: ReactNode; detail?: string; hint?: string; mono?: boolean; disabled?: boolean; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ disabled }} disabled={disabled} onPress={() => (haptic.select(), onPress())} style={({ pressed }) => [st.row, pressed && { backgroundColor: color.fill }, disabled && { opacity: opacity.disabled }]}>
      {icon !== undefined ? <View style={st.icon}>{icon}</View> : null}
      <Text style={[st.title, detail ? { flexShrink: 1 } : { flex: 1 }]} numberOfLines={1}>{title}</Text>
      {detail ? <Text style={[st.detail, { flex: 1 }]} numberOfLines={1}>{detail}</Text> : null}
      {hint ? <Text style={[st.hint, code && { fontFamily: mono }]} numberOfLines={1}>{hint}</Text> : null}
    </Pressable>
  );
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
  const listed = useSyncExternalStore(listedOf.subscribe, () => (home && !home.backend ? (home.backend === null ? NONE : null) : (listedOf.get().get(key) ?? cached<Record<string, Command[]>>(pk, "commands")?.[key] ?? null)));
  // None till the computer answers, so the + sheet waits rather than says there are none.
  const [chats, setChats] = useState<Mention[] | null>(null);
  useEffect(() => {
    let live = true;
    // Home with no agent asks no commands, but still its chats.
    if (!home || home.backend) void run(["commands", id, ...(home ? ["--backend", home.backend!, ...(home.project ? ["--project", home.project] : [])] : [])]).then((reply) => {
      if (!live) return;
      const list: (ListedCommand & { icon?: string | null })[] = reply.ok ? (reply.commands ?? []) : [];
      const commands = list.map((each) => ({ ...listedCommand(each), icon: each.icon }));
      listedOf.set(new Map(listedOf.get()).set(key, commands));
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

/** The `/` menu: Brigadier's tools first, then the agent's commands and `extra`, under their kinds' headings. */
export function Commands({ listed, extra, query, onPick }: { listed: Command[] | null; extra: Command[]; query: string; onPick: (command: Command) => void }) {
  const shown = listed ? commandMatches([...tools(), ...listed, ...extra], query) : [];
  return (
    <Panel>
      {shown.map((each, at) => (
        <View key={each.id}>
          {at === 0 || commandHeading(shown[at - 1]) !== commandHeading(each) ? <MenuHeading>{commandHeading(each)}</MenuHeading> : null}
          <MenuRow icon={<CommandSymbol command={each} />} title={<MatchedText words={each.label} query={query} />} detail={each.description} hint={each.hint} onPress={() => onPick(each)} />
        </View>
      ))}
      {shown.length === 0 ? listed ? <MenuNote>{MENU_NOTES.noCommands}</MenuNote> : <Spinning words={MENU_NOTES.loading} /> : null}
    </Panel>
  );
}

/** The `@` menu: the Mac's groups for the query, only the last asked shown [D127]; `onDirect`, a Message directly row. */
export function Mentions({ id, project, query, onPick, onDirect }: { id: string; /** Home's draft's project. */ project?: string; query: string; onPick: (item: Mention) => void; onDirect?: (worker: Mention) => void }) {
  const [found, setFound] = useState<{ query: string; groups: MentionGroup[] } | null>(null);
  const asked = useRef(query);
  useEffect(() => {
    asked.current = query;
    const go = () => {
      try {
        request({ op: "mention", owner: id, q: query, ...(project ? { project } : {}) }, (reply) => {
          if (reply.ok && reply.query === asked.current) setFound({ query: reply.query, groups: reply.groups });
        });
      } catch {
        // Not connected: the menu stays as it was.
      }
    };
    if (!query) return void go();
    const timer = setTimeout(go, 150);
    return () => clearTimeout(timer);
  }, [id, project, query]);
  const answered = found?.query === query;
  // Files and folders are the session's checkout's, as git lists them (the Mac keeps out any other); Message directly only where it goes.
  const groups = (found?.groups ?? []).map((group) => ({ ...group, items: group.items.filter((item) => item.type !== "direct" || onDirect) }));
  const empty = groups.every((group) => group.items.length === 0 && !group.note);
  return (
    <Panel>
      {groups.map((group, at) =>
        group.items.length === 0 && !group.note ? null : (
          <View key={group.title ?? `results-${at}`}>
            {group.title ? <MenuHeading>{group.title}</MenuHeading> : null}
            {group.items.map((item) => (
              <MenuRow
                key={`${group.title}:${item.id}`}
                icon={<MentionSymbol item={item} />}
                title={<MatchedText words={item.name ?? item.label} query={query} />}
                detail={item.detail}
                hint={item.type === "chat" ? "Chat" : item.hint}
                mono={item.type === "worker"}
                onPress={() => (item.type === "direct" ? onDirect?.(item) : onPick(item))}
              />
            ))}
            {group.note ? <MenuNote>{group.note}</MenuNote> : null}
          </View>
        ),
      )}
      {!answered ? <Spinning words={MENU_NOTES.searching} /> : empty ? <MenuNote>{MENU_NOTES.noResults}</MenuNote> : null}
    </Panel>
  );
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
  icon: { width: 24, alignItems: "center", justifyContent: "center" },
  title: { fontSize: 17, color: color.foreground },
  detail: { fontSize: 15, color: color.mutedForeground },
  // A long hint (a usage line) shrinks before the name does.
  hint: { fontSize: 13, color: color.mutedForeground, flexShrink: 1, maxWidth: "40%", marginStart: "auto" },
});
