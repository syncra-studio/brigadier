// What a finished turn made and changed, under its answer, after the desktop's components/thread/made.tsx: a file opens read
// only, the changes on that turn.
import { type ReactNode, useContext, useSyncExternalStore } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { IMAGE_FILE } from "../../../../app/shared/files";
import { FIRST_RESULTS, type Made, MADE_WORDS, type Result, resultKey, resultKind, resultName, underAnswer } from "../../../../app/shared/session/made";
import { plural } from "../../../../app/shared/words";
import { FileDocument, FileImage, Globe } from "../../../../app/ui/src/icons";
import { Compare } from "../../../../app/ui/src/icons/review";
import { holdLink, openLink } from "../../browser/links";
import { DialogButton } from "../../Button";
import { haptic } from "../../haptics";
import { lists } from "../../mac/mac";
import { InlineImage, InlineImages, ReplyImages } from "../../powers/View";
import { sheet } from "../../sheets/open";
import { color, space, touch } from "../../theme";
import { useThreadSession } from "../session-context";
import { ViewImage } from "../view-image";
import { Counts } from "./file-change";
import { type IconType, RowIcon, s, useKept } from "./parts";

function MadeRow({ icon, name, end, onPress, onLongPress }: { icon: IconType; name: string; end: ReactNode; onPress?: () => void; onLongPress?: () => void }) {
  return (
    <Pressable accessibilityRole={onPress ? "button" : undefined} disabled={!onPress} onPress={() => (haptic.soft(), onPress?.())} onLongPress={onLongPress} style={({ pressed }) => [st.row, pressed && { backgroundColor: color.fill }]}>
      <RowIcon icon={icon} />
      <Text style={st.name} numberOfLines={1}>{name}</Text>
      {end}
    </Pressable>
  );
}

function ResultRow({ id, result }: { id: string; result: Result }) {
  const view = useContext(ViewImage);
  const name = resultName(result);
  const end = <Text style={s.small}>{resultKind(result)}</Text>;
  if (result.url !== undefined) {
    const { url } = result;
    return <MadeRow icon={Globe} name={name} end={end} onPress={() => openLink(url, id)} onLongPress={() => holdLink(url, id)} />;
  }
  // Read only, as a reply's link opens; the computer takes one in the checkout by its path there (remote/rows.rs).
  const { path, at = path, outside } = result;
  const open = view && (() => view(outside ? at : path));
  return <MadeRow icon={IMAGE_FILE.test(path) ? FileImage : FileDocument} name={name} end={end} onPress={open ?? undefined} />;
}

/** `keep`: its turn, whose results stay shown once asked for. */
export function MadeCard({ keep, made: { results: found, changes } }: { keep: string; made: Made }) {
  const { pictures, files } = underAnswer(found);
  const { id } = useThreadSession();
  const [all, setAll] = useKept(`${keep}:made`);
  // Changes reads a turn from its checkout: a chat in no project has none, nor one on a folder of repos.
  const opens = useSyncExternalStore(lists.subscribe, () => {
    const { rows, projects } = lists.get();
    const project = rows.find((row) => row.id === id)?.project;
    return Boolean(project) && projects.find((each) => each.id === project)?.kind !== "folder";
  });
  if (!pictures.length && !files.length && !changes) return null;
  const more = all ? 0 : files.length - FIRST_RESULTS;
  const [first] = pictures;
  return (
    <ReplyImages keep={`${keep}:made`}>
      {pictures.length > 1 ? <InlineImages pictures={pictures} /> : first && <InlineImage src={first.src} alt={first.alt ?? ""} fallback={null} />}
      {(files.length > 0 || changes) && <View accessibilityLabel={MADE_WORDS.results} style={st.frame}>
        {(more > 0 ? files.slice(0, FIRST_RESULTS) : files).map((result) => <ResultRow key={resultKey(result)} id={id} result={result} />)}
        {more > 0 && <View style={st.more}><DialogButton title={`Show ${more} more`} variant="link-blue" size="inline" onPress={() => setAll(true)} /></View>}
        {changes && (
          <MadeRow
            icon={Compare}
            name={`Changed ${plural(changes.files, "file")}`}
            end={changes.added !== null && changes.removed !== null && <Counts added={changes.added} removed={changes.removed} />}
            onPress={opens ? () => sheet.set({ id, kind: "changes", scope: changes.scope }) : undefined}
          />
        )}
      </View>}
    </ReplyImages>
  );
}

const st = StyleSheet.create({
  // A reply card's surface (ReplyCards.tsx).
  frame: { borderRadius: 14, backgroundColor: color.codeCard, overflow: "hidden" },
  row: { flexDirection: "row", alignItems: "center", gap: space(2), minHeight: touch, paddingHorizontal: space(4) },
  name: { flex: 1, fontSize: 15, color: color.foreground },
  more: { minHeight: touch, justifyContent: "center", alignItems: "flex-start", paddingHorizontal: space(4) },
});
