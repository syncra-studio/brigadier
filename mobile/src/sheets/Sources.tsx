// What the session drew on, as the desktop's panel/card-sources.tsx lists it, read only: the links its replies give, apart from
// them those it only opened or found (each opens in Brigadier's browser on the phone, D69), then the plugins it called; or one
// reply's pages (`turn`). Using a plugin or attaching is the composer's.
import { useMemo, useSyncExternalStore } from "react";
import { Text, View } from "react-native";
import { type PageSource, shownLink, siteOf, SOURCE_WORDS, sourcesOf } from "../../../app/shared/session/sources";
import { openLink } from "../browser/links";
import { thread } from "../mac/mac";
import { Link, Mcp, ToolsSkills } from "../../../app/ui/src/icons";
import { Card, group, icon } from "./group";
import { Line, Sheet, st } from "./Sheet";

export function Sources({ id, turn, onClose }: { id: string; turn?: string; onClose: () => void }) {
  const session = useSyncExternalStore(thread.subscribe, () => (thread.get()?.id === id ? thread.get()?.session : undefined));
  const items = session?.items;
  const turns = session?.turns;
  const { cited, others, plugins } = useMemo(() => {
    if (!turn) return sourcesOf(items ?? [], turns);
    const pages = turns?.find((each) => each.id === turn)?.sources ?? [];
    return { cited: pages.filter((page) => page.cited), others: pages.filter((page) => !page.cited), plugins: [] };
  }, [items, turns, turn]);
  const pages = (title: string, list: readonly PageSource[]) =>
    list.length > 0 && (
      <>
        {(turn || (cited.length > 0 && others.length > 0)) && <Text style={group.heading}>{title}</Text>}
        <Card>{list.map(({ url, title: name, snippet }) => (
          <Line key={url} icon={icon(Link)} label={name ?? url} onPress={() => openLink(url, id)}>
            <View>
              <Text style={st.lineText} numberOfLines={turn && name ? 2 : 1}>{(turn && name) || shownLink(url)}</Text>
              {turn && name ? <Text style={st.note} numberOfLines={1}>{siteOf(url)}</Text> : null}
              {turn && snippet ? <Text style={st.note} numberOfLines={2}>{snippet}</Text> : null}
            </View>
          </Line>
        ))}</Card>
      </>
    );
  return (
    <Sheet title={turn ? SOURCE_WORDS.reply : SOURCE_WORDS.title} description={cited.length + others.length + plugins.length === 0 ? "Nothing yet: links the agent reads and plugins it calls show here." : undefined} onClose={onClose}>
      {pages(turn ? SOURCE_WORDS.cited : SOURCE_WORDS.citedAll, cited)}
      {pages(turn ? SOURCE_WORDS.opened : SOURCE_WORDS.others, others)}
      {plugins.length > 0 && <Card>{plugins.map(({ kind, name }) => (
        <Line key={name} icon={icon(kind === "server" ? Mcp : ToolsSkills)}>
          <Text style={st.lineText} numberOfLines={1}>{name}</Text>
        </Line>
      ))}</Card>}
    </Sheet>
  );
}
