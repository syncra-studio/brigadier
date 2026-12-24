// Changed files, after the desktop's components/thread/file-change.tsx.
import { useSyncExternalStore } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { PendingApproval } from "../../../../app/shared/cards";
import type { FileChange, Item, Progress } from "../../../../app/shared/thread";
import { diffShown, fileChangeRowWords, fileName } from "../../../../app/shared/thread-rows";
import { lists } from "../../mac/mac";
import { useWash, type Wash, washEach } from "../Find";
import { useThreadSession } from "../session-context";
import { sheet } from "../../sheets/open";
import { color, mono, radius, space, text } from "../../theme";
import { Capped, Line, Opening, s, StepIcon, Words } from "./parts";
import { Allowed } from "./tool";

/** The thread's Changes on `change`'s file; none for a chat with no project, which has no checkout to review. */
function useReview() {
  const { id } = useThreadSession();
  const project = useSyncExternalStore(lists.subscribe, () => Boolean(lists.get().rows.find((row) => row.id === id)?.project));
  if (!id || !project) return undefined;
  return (change: FileChange) => sheet.set({ id, kind: "changes", file: { path: change.path, from: change.from ?? null, status: change.change, insertions: change.added ?? 0, deletions: change.removed ?? 0 } });
}

export function FileChangeItem({ item }: { item: Extract<Item, { kind: "fileChange" }> }) {
  const washes = washEach(item.changes.map((change) => change.path), useWash(item.id));
  return (
    <View style={{ gap: space(1) }}>
      {item.changes.map((change, at) => (
        <FileChangeRow key={at} wash={washes[at]!} keep={`${item.id}:${at}`} change={change} progress={item.progress} approval={at === 0 ? item.approval : undefined} />
      ))}
    </View>
  );
}

/**
 * One changed file: "Edited blocks.ts", then its counts (+7 −2, green and red) and a red dot for a deleted file. A
 * finished one opens to its diff. A declined change reads "Rejected".
 */
function FileChangeRow({ keep, wash, change, progress, approval }: { keep: string; wash: Wash | null; change: FileChange; progress: Progress; approval?: PendingApproval }) {
  const { added, removed } = change;
  const review = useReview();
  const { live, verb, what } = fileChangeRowWords(change, progress);
  const head = (
    <>
      <StepIcon kind="edit" />
      <Words verb={verb} object={what} live={progress === "running"} wash={wash} />
    </>
  );
  if (live) return <Line>{head}</Line>;
  const trail = (
    <>
      {added !== null && removed !== null && <Counts added={added} removed={removed} quiet />}
      {change.change === "deleted" && <View style={st.dot} />}
    </>
  );
  // Nothing to expand: the row opens the file's diff in Changes, the desktop's Review tab [D1038].
  if (change.diff === null) return progress === "cancelled" || !review ? <Line>{head}<View style={s.trail}>{trail}</View></Line> : <Pressable accessibilityRole="button" accessibilityLabel={`${verb} ${what}`} onPress={() => review(change)}><Line>{head}<View style={s.trail}>{trail}</View></Line></Pressable>;
  return (
    <Opening keep={keep} label={`${verb} ${what}`} trail={trail} detail={<>{approval && <Allowed approval={approval} />}<DiffCard keep={keep} change={change} diff={change.diff} /></>}>
      {head}
    </Opening>
  );
}

/** "+7 −2", always green and red, a zero grey [D98]. Quiet: the row's mono figures. */
export function Counts({ added, removed, quiet = false }: { added: number; removed: number; quiet?: boolean }) {
  return (
    <Text style={[st.counts, quiet ? { fontFamily: mono, color: color.rowForeground } : { color: color.mutedForeground }]}>
      <Text style={added ? { color: color.success } : null}>+{added}</Text> <Text style={removed ? { color: color.destructive } : null}>−{removed}</Text>
    </Text>
  );
}

const paint = (line: string) =>
  line.startsWith("+") ? { color: color.success } : line.startsWith("-") ? { color: color.destructive } : line.startsWith("@@") ? { color: color.mutedForeground } : undefined;

/** A file's diff, in the desktop's diff card: its name and counts over the lines, added green, removed red. */
function DiffCard({ keep, change, diff: words }: { keep: string; change: FileChange; diff: string }) {
  const { added, removed } = change;
  const { diff, empty } = diffShown(change, words);
  const review = useReview();
  return (
    <View style={st.card}>
      <View style={st.title}>
        {/* Its name opens the file's diff in Changes, as the desktop's in its Review tab [D1038]. */}
        <Text accessibilityRole={review ? "button" : undefined} accessibilityLabel={`Review ${change.path}`} onPress={review && (() => review(change))} style={[text.sm, st.name]} numberOfLines={1}>{fileName(change.path)}</Text>
        {added !== null && removed !== null && <Counts added={added} removed={removed} />}
      </View>
      {empty === null ? (
        <View style={st.pre}><Capped keep={`${keep}:diff`} text={diff} paint={paint} style={st.diff} /></View>
      ) : (
        <Text style={[text.sm, st.empty]}>{empty}</Text>
      )}
    </View>
  );
}

const st = StyleSheet.create({
  counts: { fontSize: 13, fontVariant: ["tabular-nums"] },
  dot: { width: space(1.5), height: space(1.5), borderRadius: radius.capsule, backgroundColor: color.destructive },
  card: { marginTop: space(1), borderRadius: radius.shell, borderWidth: 1, borderColor: color.border, overflow: "hidden" },
  title: { flexDirection: "row", alignItems: "center", gap: space(2), minHeight: space(8), paddingLeft: space(3), paddingRight: space(1), backgroundColor: color.fillSubtle },
  name: { flexShrink: 1, color: color.actionHover },
  pre: { paddingHorizontal: space(3) },
  diff: { ...text.diff },
  empty: { paddingHorizontal: space(3), paddingVertical: space(2), color: color.mutedForeground },
});
