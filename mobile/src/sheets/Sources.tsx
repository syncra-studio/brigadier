// What the session drew on, as the desktop's panel/card-sources.tsx lists it, read only: the links its replies give, apart from
// them those it only opened or found (each opens in Brigadier's browser on the phone, D69), then the plugins it called; or one
// reply's pages (`reply`, handed over: the reply may be a worker's, whose thread isn't the one held here). Using a plugin or attaching is the composer's.
import { useMemo, useSyncExternalStore } from "react";
import { Text, View } from "react-native";
import { type PageSource, shownLink, siteOf, SOURCE_WORDS, sourcesOf } from "../../../app/shared/session/sources";
import { openLink } from "../browser/links";
import { thread } from "../mac/mac";
import { Link, Mcp, ToolsSkills } from "../../../app/ui/src/icons";
import { Card, group, icon } from "./group";
import { Line, Sheet, st } from "./Sheet";

export function Sources({ id, reply, onClose }: { id: string; reply?: readonly PageSource[]; onClose: () => void }) {
  const session = useSyncExternalStore(thread.subscribe, () => (thread.get()?.id === id ? thread.get()?.session : undefined));
  const items = session?.items;
  const turns = session?.turns;
  const { cited, others, plugins } = useMemo(() => {
    if (!reply) return sourcesOf(items ?? [], turns);
    return { cited: reply.filter((page) => page.cited), others: reply.filter((page) => !page.cited), plugins: [] };
  }, [items, turns, reply]);
  const pages = (title: string, list: readonly PageSource[]) =>
    list.length > 0 && (
      <>
        {(reply || (cited.length > 0 && others.length > 0)) && <Text style={group.heading}>{title}</Text>}
        <Card>{list.map(({ url, title: name, snippet }) => (
          <Line key={url} icon={icon(Link)} label={name ?? url} onPress={() => openLink(url, id)}>
            <View>
              <Text style={st.lineText} numberOfLines={reply && name ? 2 : 1}>{(reply && name) || shownLink(url)}</Text>
              {reply && name ? <Text style={st.note} numberOfLines={1}>{siteOf(url)}</Text> : null}
              {reply && snippet ? <Text style={st.note} numberOfLines={2}>{snippet}</Text> : null}
            </View>
          </Line>
        ))}</Card>
      </>
    );
  return (
    <Sheet title={reply ? SOURCE_WORDS.reply : SOURCE_WORDS.title} description={cited.length + others.length + plugins.length === 0 ? "Nothing yet: links the agent reads and plugins it calls show here." : undefined} onClose={onClose}>
      {pages(reply ? SOURCE_WORDS.cited : SOURCE_WORDS.citedAll, cited)}
      {pages(reply ? SOURCE_WORDS.opened : SOURCE_WORDS.others, others)}
      {plugins.length > 0 && <Card>{plugins.map(({ kind, name }) => (
        <Line key={name} icon={icon(kind === "server" ? Mcp : ToolsSkills)}>
          <Text style={st.lineText} numberOfLines={1}>{name}</Text>
        </Line>
      ))}</Card>}
    </Sheet>
  );
}
