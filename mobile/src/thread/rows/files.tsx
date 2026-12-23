// The files a turn made that aren't code, over its pictures and its reply, after the desktop's components/thread/files.tsx.
// Phone-only: no Finder here, so a file opens as one a reply names does (ReplyImages: its viewer, its sheet or QuickLook,
// which shares it), and a folder in Files at it.
import { useContext, useEffect, useState, useSyncExternalStore } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { baseName, madeWords, sizeWords } from "../../../../app/shared/files";
import type { MadeFile, MadeFolder, Turn } from "../../../../app/shared/thread";
import { ChevronRight, Folder } from "../../../../app/ui/src/icons";
import { FileIcon } from "../../../../app/ui/src/icons/file-types";
import { DialogButton } from "../../Button";
import { haptic } from "../../haptics";
import { lists } from "../../mac/mac";
import { ReplyImages } from "../../powers/View";
import { sheet } from "../../sheets/open";
import { color, radius, space, text } from "../../theme";
import { askPaths, type Hit } from "../Refs";
import { useThreadSession } from "../session-context";
import { ViewImage } from "../view-image";
import { Line, RowIcon, s, StepIcon } from "./parts";

/** The most the computer sends a phone of one file: `MOST` (crates/daemon/src/remote/files.rs). */
const MOST = 10 << 20;

type Found = Record<string, Hit>;
/** What each row's paths last came to, so one scrolled back shows it at once. */
const seen = new Map<string, Found>();

/** Which of `made` the computer has now, asked again as a turn ends or it comes back; none until it has answered. */
function useFound(made: readonly { path: string; root: string }[]) {
  const { id, mac } = useThreadSession();
  const ready = useSyncExternalStore(lists.subscribe, () => lists.get().ready);
  const running = useSyncExternalStore(lists.subscribe, () => lists.get().rows.find((row) => row.id === id)?.running === true);
  const all = [...new Set(made.flatMap(({ path, root }) => [path, root]))].join("\0");
  const key = `${mac}\n${id}\n${all}`;
  const [, answered] = useState<Found>();
  useEffect(() => {
    if (!id || !ready) return;
    let live = true;
    void askPaths(id, all.split("\0"), () => live).then((reply) => {
      if (!reply?.ok) return;
      seen.set(key, reply.found);
      if (live) answered(reply.found);
    }, () => undefined);
    return () => void (live = false);
  }, [key, ready, running]);
  return seen.get(key);
}

/** Deleted since; never one whose whole checkout went. */
const isGone = (found: Found | undefined, { path, root }: { path: string; root: string }) => Boolean(found?.[root] && !found[path]);

/** A chip each, then a line for a folder of many; `keep`, the row's id. */
export function Files({ keep, files, folders }: { keep: string } & NonNullable<Turn["made"]>) {
  const found = useFound([...files, ...folders]);
  return (
    <View accessibilityLabel="Files" style={{ gap: space(2) }}>
      {files.length > 0 && (
        <ReplyImages keep={keep}>
          <View style={st.chips}>
            {files.map((file) => <FileChip key={file.path} file={file} hit={found?.[file.path]} gone={isGone(found, file)} />)}
          </View>
        </ReplyImages>
      )}
      {folders.map((folder) => <FolderLine key={`${folder.path} ${folder.kind}`} folder={folder} hit={found?.[folder.path]} gone={isGone(found, folder)} />)}
    </View>
  );
}

/** A file's name and size; a tap opens it where the computer has it and can send it. */
function FileChip({ file, hit, gone }: { file: MadeFile; hit: Hit | undefined; gone: boolean }) {
  const view = useContext(ViewImage);
  const name = baseName(file.path);
  const detail = gone ? "Deleted" : sizeWords(file.bytes);
  const open = view && hit && file.bytes <= MOST ? () => (haptic.soft(), view(hit.at ?? hit.path)) : undefined;
  return (
    <Pressable accessible accessibilityRole={open ? "button" : undefined} accessibilityLabel={`${name}, ${detail}`} disabled={!open} onPress={open} hitSlop={space(1)} style={({ pressed }) => [st.chip, !gone && { backgroundColor: pressed ? color.fill : color.fillSubtle }]}>
      <FileIcon name={name} className={gone ? "opacity-disabled" : undefined} />
      <Text style={[text.sm, s.shrink, gone ? st.gone : { color: color.foreground }]} numberOfLines={1} ellipsizeMode="middle">{name}</Text>
      <Text style={st.detail}>{detail}</Text>
      {open ? <RowIcon icon={ChevronRight} size={11} /> : null}
    </Pressable>
  );
}

/** "240 screenshots in a folder", opening in Files where that lists it: a project's own checkout, not a chat's of many or none. */
function FolderLine({ folder, hit, gone }: { folder: MadeFolder; hit: Hit | undefined; gone: boolean }) {
  const { id } = useThreadSession();
  const listed = useSyncExternalStore(lists.subscribe, () => {
    const { rows, projects } = lists.get();
    const project = rows.find((row) => row.id === id)?.project;
    return projects.some((each) => each.id === project && each.kind !== "folder");
  });
  // The checkout itself comes back as outside it.
  const at = !hit || !listed ? undefined : !hit.outside ? (hit.opens ? hit.path.replace(/\/+$/, "") : undefined) : folder.path === folder.root ? "" : undefined;
  return (
    <Line>
      <StepIcon icon={Folder} />
      <Text style={[s.row, s.shrink, gone && st.gone]} numberOfLines={1}>{madeWords(folder)}</Text>
      {gone ? <Text style={s.small}>Deleted</Text> : null}
      {at !== undefined ? <DialogButton title="Show in Files" variant="link-blue" size="inline" onPress={() => sheet.set({ id, kind: "files", at })} /> : null}
    </Line>
  );
}

const st = StyleSheet.create({
  chips: { flexDirection: "row", flexWrap: "wrap", gap: space(2) },
  chip: { flexDirection: "row", alignItems: "center", gap: space(2), minHeight: space(9), maxWidth: "100%", paddingHorizontal: space(2.5), borderRadius: radius.surface, borderWidth: 1, borderColor: color.border },
  detail: { ...text.xs, color: color.mutedForeground, fontVariant: ["tabular-nums"] },
  gone: { color: color.faintForeground, textDecorationLine: "line-through" },
});
