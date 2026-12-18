// The + sheet's lists, each a page of its own [D86]: iOS's search field on top, sections as iOS's lists have them (a
// skill under the plugin it comes with), each row its name over its grey line, and words when nothing matches.
import { useState } from "react";
import { StyleSheet, Text, TextInput, View } from "react-native";
import { commandMatches, fuzzyMatch, uniqueById } from "../../../app/shared/menus";
import { KIND_HEADINGS } from "../../../app/shared/session/composer";
import { Search } from "../../../app/ui/src/icons/tab";
import { Card, ListRow } from "../sheets/group";
import { color } from "../theme";
import { CommandSymbol, MentionSymbol } from "./KindIcons";
import type { Command, Mention } from "./Menus";

/** A `/` kind's commands: what comes with a plugin (`/plugin:name`) in a section under its name, the rest first. */
export function CommandList({ kind, commands, onPick }: { kind: keyof typeof KIND_HEADINGS; commands: Command[]; onPick: (command: Command) => void }) {
  const [query, setQuery] = useState("");
  const q = query.trim();
  const shown = q ? commandMatches(commands, q) : uniqueById(commands).sort((a, b) => a.label.localeCompare(b.label));
  const sections = new Map<string, Command[]>();
  for (const command of shown) {
    const plugin = /^\/?([^:/\s]+):/.exec(command.label)?.[1] ?? "";
    sections.set(plugin, [...(sections.get(plugin) ?? []), command]);
  }
  const order = [...sections.keys()].sort((a, b) => (a === "" ? -1 : b === "" ? 1 : a.localeCompare(b)));
  return (
    <>
      <SearchField value={query} onChange={setQuery} placeholder={`Search ${KIND_HEADINGS[kind].replace(/^[A-Z][a-z]/, (start) => start.toLowerCase())}`} />
      {shown.length === 0 ? <None query={q} /> : null}
      {order.map((plugin) => (
        <View key={plugin} style={st.section}>
          {plugin ? <Text accessibilityRole="header" style={st.heading}>{plugin}</Text> : null}
          <Card>
            {sections.get(plugin)!.map((command) => (
              <ListRow key={command.id} icon={<CommandSymbol command={command} />} title={command.label.replace(/^\/?([^:/\s]+:)?/, "")} line={command.description} label={command.label} onPress={() => onPick(command)} />
            ))}
          </Card>
        </View>
      ))}
    </>
  );
}

/** The recent chats, the newest first, found by their titles. */
export function ChatList({ chats, onPick }: { chats: readonly Mention[]; onPick: (chat: Mention) => void }) {
  const [query, setQuery] = useState("");
  const q = query.trim();
  const shown = q ? chats.filter((chat) => fuzzyMatch(chat.label, q)) : chats;
  return (
    <>
      <SearchField value={query} onChange={setQuery} placeholder="Search chats" />
      {shown.length === 0 ? <None query={q} /> : <Card>{shown.map((chat) => <ListRow key={chat.id} icon={<MentionSymbol item={chat} />} title={chat.label} line={chat.hint ?? chat.detail} onPress={() => onPick(chat)} />)}</Card>}
    </>
  );
}

/** iOS's search field: a grey capsule, the magnifier, ✕ to clear. */
function SearchField({ value, onChange, placeholder }: { value: string; onChange: (text: string) => void; placeholder: string }) {
  return (
    <View style={st.search}>
      <Search width={17} height={17} color={color.mutedForeground} />
      <TextInput value={value} onChangeText={onChange} placeholder={placeholder} placeholderTextColor={color.placeholder} accessibilityLabel={placeholder} autoCorrect={false} autoCapitalize="none" spellCheck={false} returnKeyType="search" clearButtonMode="while-editing" style={st.field} />
    </View>
  );
}

const None = ({ query }: { query: string }) => <Text style={st.none}>{query ? `Nothing matches “${query}”` : "Nothing here yet"}</Text>;

const st = StyleSheet.create({
  search: { flexDirection: "row", alignItems: "center", gap: 8, height: 44, paddingHorizontal: 14, borderRadius: 22, backgroundColor: color.fill },
  field: { flex: 1, minWidth: 0, fontSize: 17, color: color.foreground, paddingVertical: 0 },
  section: { gap: 8 },
  // iOS 26's grouped list heading, as Settings' (settings/parts.tsx sectionTitle).
  heading: { fontSize: 17, fontWeight: "700", color: color.foreground, paddingHorizontal: 16 },
  none: { fontSize: 15, color: color.mutedForeground, textAlign: "center", paddingVertical: 32 },
});
