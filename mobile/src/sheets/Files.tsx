// The session's project's files, as the desktop's Files (files/views.tsx, tree.tsx): git's listing of its checkout,
// the filename search, a file opened read only in the sheet's place (FileBody), an image in its viewer. Phone-only: a
// folder opens in the list's place, with a way back, rather than under its row; no change letters (Changes has them);
// what git ignores isn't listed (D115: git's listing alone), nor a folder chat's repos (one it hasn't claimed is the
// project's own folder), which stay the Mac's.
// And This Mac: its folders outside the project (`browse`, power (e)), a file or folder from them put in the message by
// its path, a file attached from there, a folder started in or added as a project; each of those signed with no prompt
// over its path as the Mac resolved it (crates/daemon/src/remote/paths.rs).
import { Button as UIButton, foregroundStyle, Host, Image, Menu, RNHostView } from "../menu";
import { useNavigation } from "@react-navigation/native";
import { type ReactNode, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Alert, Pressable, StyleSheet, Text, View } from "react-native";
import { baseName, buildTree, dirName, type FileList, FILES_WORDS, folderIn } from "../../../app/shared/files";
import { newProjectId } from "../../../app/shared/rows";
import { Chat, ChevronLeft, ComposeEditSquare, Desktop, DotsHorizontal, Folder, FolderPlus, MagnifyingGlassSmSearch, Paperclip } from "../../../app/ui/src/icons";
import { FileIcon } from "../../../app/ui/src/icons/file-types";
import { signed } from "../act/act";
import { chipInto, forMac, newId } from "../compose/state";
import { macNow } from "../link";
import { readView } from "../site/read";
import { Skeleton, Spinning } from "../Loader";
import { Input } from "../kit";
import { computers } from "../mac/mac";
import { refusal } from "../powers/powers";
import { color, opacity, radius, space, spacing, text } from "../theme";
import { ErrorState } from "../thread/rows/parts";
import { DeskLabel } from "../desk";
import { FileBody, useFileFind } from "./FileBody";
import { chevron, Card, group, icon } from "./group";
import { Line, MenuItem, MenuSheet, Sheet, st as sheet } from "./Sheet";

/** Waits this long after typing before the search is asked, as Notes' does. */
const SEARCH_AFTER_MS = 120;
const NO_MARKS = { files: {}, folders: {} };

/** Counts up each time computer `pk` signs in again, so what was read before is read afresh; or by hand, its second. */
type Again = readonly [number, () => void];
function useAgain(pk: string): Again {
  const ready = useSyncExternalStore(computers.subscribe, () => computers.get()[pk]?.ready ?? false);
  const [tick, setTick] = useState(0);
  const was = useRef(ready);
  useEffect(() => {
    if (ready && !was.current) setTick((n) => n + 1);
    was.current = ready;
  }, [ready]);
  return [tick, () => setTick((n) => n + 1)];
}

/** Each session's last listing by its computer, shown at once while it's read again: the last 8, as the desktop's. */
const kept = new Map<string, FileList>();
/** Session `id`'s listing, read each time it's `shown`; a failed read keeps the last one beside its error. */
function useListing(id: string, pk: string, tick: number, shown: boolean) {
  const key = `${pk} ${id}`;
  const [list, setList] = useState(() => kept.get(key) ?? null);
  const [error, setError] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  useEffect(() => {
    if (!shown) return;
    let live = true;
    setReading(true);
    void readView(["source", id, "files"], pk).then((reply) => {
      if (reply.ok) {
        kept.delete(key);
        kept.set(key, reply.list);
        if (kept.size > 8) kept.delete(kept.keys().next().value!);
      }
      if (!live) return;
      setReading(false);
      setError(reply.ok ? null : refusal(reply));
      if (reply.ok) setList(reply.list);
    });
    return () => void (live = false);
  }, [id, pk, tick, shown]);
  return { list, error, reading };
}

/** `file`, `at`, `mac`: a file, a checkout folder or a Mac folder opened from the start (a sample screen, a reply's ref). */
export function Files({ id, file: first, at: start, mac: folder, onClose }: { id: string; file?: string; at?: string; mac?: string; onClose: () => void }) {
  const [file, setFile] = useState<string | null>(first ?? null);
  const [at, setAt] = useState(first ? dirName(first) : (start ?? ""));
  // The Mac folder shown (`~` to start), or none: the project's.
  const [mac, setMac] = useState<string | null>(folder ?? null);
  // The computer it was opened on, whichever is in front later.
  const [pk] = useState(macNow);
  const again = useAgain(pk);
  const listed = mac === null && !file;
  const listing = useListing(id, pk, again[0], listed);
  const [pulled, setPulled] = useState(false);
  useEffect(() => void (!listing.reading && setPulled(false)), [listing.reading]);
  const find = useFileFind();
  return (
    <Sheet
      title={file ? baseName(file) : mac !== null ? "This computer" : "Files"}
      description={file ?? (mac === null ? at || undefined : undefined)}
      pin
      footer={find.bar}
      refresh={file && mac === null ? undefined : { busy: listed && pulled, run: () => (setPulled(listed), again[1]()) }}
      onClose={onClose}
    >
      <View style={st.tab}>
        {mac !== null ? (
          <MacFiles id={id} pk={pk} again={again} path={mac} onPath={setMac} onBack={folder === undefined ? () => setMac(null) : undefined} onDone={onClose} />
        ) : file ? (
          <>
            <Back title={at || "All files"} onPress={() => (find.close(), setFile(null))} />
            <FileBody id={id} pk={pk} path={file} find={find} onClose={onClose} />
          </>
        ) : (
          <ProjectFiles id={id} pk={pk} again={again} listing={listing} at={at} onAt={setAt} onOpen={setFile} onMac={() => setMac("~")} />
        )}
      </View>
    </Sheet>
  );
}

/** The way back, iOS's ‹ and where it goes, in blue. */
export function Back({ title, onPress }: { title: string; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => [group.back, pressed && { opacity: opacity.dialogClose }]}>
      <ChevronLeft width={17} height={17} color={color.link} />
      <Text style={group.backText} numberOfLines={1}>{title}</Text>
    </Pressable>
  );
}

/** A folder's row: its name and a chevron; `onPress` none for one that can't open. */
export function FolderRow({ name, onPress }: { name: string; onPress?: () => void }) {
  return (
    <Line icon={icon(Folder, color.link)} end={onPress ? chevron : undefined} onPress={onPress} label={name}>
      <Text style={sheet.lineText} numberOfLines={1}>{name}</Text>
    </Line>
  );
}

export function FileRow({ path, detail, onPress }: { path: string; detail?: string; onPress?: () => void }) {
  return (
    <Line icon={<FileIcon name={path} />} onPress={onPress} label={path}>
      <Text style={sheet.lineText} numberOfLines={1}>
        {baseName(path)}
        {detail ? <Text style={st.detail}>{`  ${detail}`}</Text> : null}
      </Text>
    </Line>
  );
}

function ProjectFiles({ id, pk, again: [tick, retry], listing: { list, error }, at, onAt, onOpen, onMac }: { id: string; pk: string; again: Again; listing: ReturnType<typeof useListing>; at: string; onAt: (path: string) => void; onOpen: (path: string) => void; onMac: () => void }) {
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<string[] | { error: string } | null>(null);
  const [searching, setSearching] = useState(false);
  useEffect(() => {
    const q = query.trim();
    if (!q) return (setFound(null), setSearching(false));
    setSearching(true);
    let live = true;
    const timer = setTimeout(() => void readView(["source", id, "find", q], pk).then((reply) => live && (setFound(reply.ok ? reply.found : { error: refusal(reply) }), setSearching(false))), SEARCH_AFTER_MS);
    return () => ((live = false), clearTimeout(timer));
  }, [id, pk, query, tick]);
  const tree = useMemo(() => (list ? buildTree(list, NO_MARKS, {}) : null), [list]);
  const failed = error ? <ErrorState summary={FILES_WORDS.couldntList(error)} onRetry={retry} /> : null;
  if (!list && failed) return failed;
  const folder = tree ? (at ? folderIn(tree.root, at) : tree.root) : null;
  const under = (name: string) => (at ? `${at}/${name}` : name);
  const names = folder ? [...folder.folders.keys()] : [];
  return (
    <>
      <Input label="Filter files" placeholder={FILES_WORDS.filter} icon={<MagnifyingGlassSmSearch width={17} height={17} color={color.mutedForeground} />} value={query} onChange={setQuery} autoCapitalize="none" autoCorrect={false} />
      {searching && <Spinning words="Searching files…" />}
      {found && "error" in found ? (
        <ErrorState summary={`Couldn't search the files: ${found.error}`} onRetry={retry} />
      ) : found ? (
        found.length === 0 ? <Text style={group.empty}>{FILES_WORDS.noMatch}</Text> : <Card>{found.map((path) => <FileRow key={path} path={path} detail={dirName(path)} onPress={() => onOpen(path)} />)}</Card>
      ) : !list ? <Skeleton words="Reading files…" /> : !folder ? null : (
        <>
          {failed}
          {at ? (
            <Back title={dirName(at) || "All files"} onPress={() => onAt(dirName(at))} />
          ) : (
            <Card>
              <Line icon={icon(Desktop)} end={chevron} onPress={onMac} label="This computer">
                <Text style={sheet.lineText}>This computer</Text>
              </Line>
            </Card>
          )}
          {names.length + folder.files.length === 0 ? (
            <Text style={group.empty}>{FILES_WORDS.none}</Text>
          ) : (
            <Card>
              {names.sort((a, b) => a.localeCompare(b)).map((name) => <FolderRow key={name} name={name} onPress={() => onAt(under(name))} />)}
              {[...folder.files].sort((a, b) => baseName(a).localeCompare(baseName(b))).map((path) => <FileRow key={path} path={path} onPress={() => onOpen(path)} />)}
            </Card>
          )}
          {list.truncated ? <Text style={sheet.note}>{FILES_WORDS.truncated(list.files.length)}</Text> : null}
        </>
      )}
    </>
  );
}

/** Home's listing, asked as + is touched so This computer opens with its rows, not empty while the computer answers [phone-polish D65]. */
const browseHome = () => readView(["browse", "~"]);
let warm: { pk: string; at: number; reply: ReturnType<typeof browseHome> } | null = null;
const WARM_MS = 30_000;
export function warmHome() {
  if (warm?.pk === macNow() && Date.now() - warm.at < WARM_MS) return;
  const at = Date.now();
  const reply = browseHome();
  warm = { pk: macNow(), at, reply };
}

/** A Mac folder's entry as `browse` gives it: `path`, its own resolved form (a link's, where it leads). */
type Entry = { name: string; folder: boolean; path: string };
type Browsed = { path: string; up: string | null; entries: Entry[]; truncated: boolean };
const ICON = "size-icon-md text-muted-foreground";

/** This Mac's folder `path` (`~`: home), its folders opening in its place; a file's tap and a folder's ⋯ say what to do with it. */
export function MacFiles({ id, pk: opened, again, path, onPath, onBack, onDone, stacked }: { id: string; /** The computer in front as it opens, by default. */ pk?: string; /** Its sheet's, which a pull counts up too. */ again?: Again; path: string; onPath: (path: string) => void; /** None: opened here, so the top has no way back. */ onBack?: () => void; onDone: () => void; /** A page of the + sheet, its way back the sheet's ‹ [D86]. */ stacked?: boolean }) {
  const [pk] = useState(() => opened ?? macNow());
  const { files } = forMac(pk);
  const navigation = useNavigation<{ popToTop: () => void; navigate: (screen: "start", params: { folder: string; name: string }) => void }>();
  const mine = useAgain(pk);
  const [tick, retry] = again ?? mine;
  const [read, setRead] = useState<(Browsed & { asked: string }) | { error: string } | null>(null);
  // The same folder read again and not had: what was listed stays.
  const [stale, setStale] = useState<string | null>(null);
  const [reading, setReading] = useState(true);
  const [menu, setMenu] = useState<Entry | null>(null);
  const [next, setNext] = useState<(() => void) | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setReading(true);
    // Taken once: a later open, or one signed in again, asks afresh.
    const early = path === "~" && warm?.pk === pk && Date.now() - warm.at < WARM_MS ? warm.reply : null;
    if (early) warm = null;
    void (early ?? readView(["browse", path], pk)).then((reply) => {
      if (!live) return;
      setRead((last) => (reply.ok ? { ...(reply as Browsed), asked: path } : last && "asked" in last && last.asked === path ? last : { error: refusal(reply) }));
      setStale(reply.ok ? null : refusal(reply));
      setReading(false);
    });
    return () => void (live = false);
  }, [path, pk, tick]);
  const pick = (then: () => void) => setNext(() => then);
  const mention = (entry: Entry) => {
    chipInto.set({ id, chip: { kind: "mention", type: entry.folder ? "folder" : "file", id: entry.path, label: entry.path } });
    onDone();
  };
  const attach = (entry: Entry) => {
    const file = newId();
    const ready = files.of(id).tiles.filter((each) => files.of(id).all.get(each)?.state === "ready");
    // Rust keeps it by a name with no folder in it, not hidden, never read as a flag.
    const name = entry.name.replace(/\//g, "_").replace(/^[.-]+/, "") || "File";
    const args = ["attach", id, "add", file, name, ...(ready.length > 0 ? ["--in", ready.join(",")] : []), "--path", entry.path];
    setError(null);
    void signed(args, undefined, pk).then((reply) => (reply.ok ? (files.restore(id, [file]), onDone()) : setError(refusal(reply))));
  };
  const addProject = (entry: Entry) => {
    setError(null);
    void signed(["projects", "add", entry.path, "--id", newProjectId()], undefined, pk).then((reply) => (reply.ok ? Alert.alert(`Added ${reply.project?.name ?? entry.name}`) : setError(refusal(reply))));
  };
  const newChat = (entry: Entry) => {
    onDone();
    // From the sessions list, as New chat opens: the thread goes, and the new one takes Start's place.
    navigation.popToTop();
    navigation.navigate("start", { folder: entry.path, name: entry.name });
  };
  if (!read) return <Skeleton words="Reading folder…" />;
  if ("error" in read) {
    return (
      <>
        {onBack ? <Back title="Files" onPress={onBack} /> : null}
        <ErrorState summary={read.error} onRetry={retry} />
      </>
    );
  }
  const choices = (entry: Entry) => [
    { title: "Add to message", Icon: Chat, asset: "Chat", run: () => mention(entry) },
    ...(entry.folder
      ? [{ title: "New chat here", Icon: ComposeEditSquare, asset: "ComposeEditSquare", run: () => newChat(entry) }, { title: "Add as project", Icon: FolderPlus, asset: "FolderPlus", run: () => addProject(entry) }]
      : [{ title: "Attach to message", Icon: Paperclip, asset: "Paperclip", run: () => attach(entry) }]),
  ];
  // In the + sheet a row's choices pull down from it, as Files' ⋯ does: a sheet over that sheet would close it [D86].
  const pullDown = (entry: Entry, label: ReactNode, row?: boolean) => (
    <Host matchContents={row ? { vertical: true } : true}>
      <Menu label={label}>{choices(entry).map((each) => <UIButton key={each.title} onPress={each.run}><DeskLabel title={each.title} icon={each.asset} /></UIButton>)}</Menu>
    </Host>
  );
  return (
    <>
      {stacked ? null : read.up ? <Back title={baseName(read.up) || "/"} onPress={() => onPath(read.up!)} /> : onBack ? <Back title="Files" onPress={onBack} /> : null}
      <Text selectable style={group.heading}>{read.path}</Text>
      {reading && <Spinning words="Reading folder…" />}
      {stale ? <ErrorState summary={stale} onRetry={retry} /> : null}
      {error ? <Text accessibilityRole="alert" style={sheet.error}>{error}</Text> : null}
      {read.entries.length === 0 ? <Text style={group.empty}>{FILES_WORDS.none}</Text> : null}
      {read.entries.length > 0 ? <Card>{read.entries.map((entry) =>
        entry.folder ? (
          <Line
            key={entry.path}
            icon={icon(Folder, color.link)}
            onPress={() => onPath(entry.path)}
            label={entry.name}
            end={stacked ? (
              // Takes the touch so the row under it doesn't open the folder too.
              <View onStartShouldSetResponder={() => true}>{pullDown(entry, <Image assetName="Desk/DotsHorizontal" modifiers={[foregroundStyle(color.mutedForeground)]} />)}</View>
            ) :
              <Pressable accessibilityRole="button" accessibilityLabel="More" onPress={() => (setNext(null), setMenu(entry))} hitSlop={space(2)} style={({ pressed }) => [st.more, pressed && { backgroundColor: color.fill }]}>
                {icon(DotsHorizontal)}
              </Pressable>
            }
          >
            <Text style={sheet.lineText} numberOfLines={1}>{entry.name}</Text>
          </Line>
        ) : (
          stacked ? (
            <View key={entry.path}>{pullDown(entry, <RNHostView matchContents={{ vertical: true }} boundedByHost><FileRow path={entry.path} /></RNHostView>, true)}</View>
          ) : <FileRow key={entry.path} path={entry.path} onPress={() => (setNext(null), setMenu(entry))} />
        ),
      )}</Card> : null}
      {read.truncated ? <Text style={sheet.note}>Only the first {read.entries.length.toLocaleString()} are listed.</Text> : null}
      {menu ? (
        // A pick acts once the menu has gone: iOS shows one at a time.
        <MenuSheet visible={next === null} onClose={() => setMenu(null)} onDismiss={() => (next?.(), setMenu(null))}>
          {choices(menu).map((each) => <MenuItem key={each.title} icon={icon(each.Icon)} title={each.title} onPress={() => pick(each.run)} />)}
        </MenuSheet>
      ) : null}
    </>
  );
}

const st = StyleSheet.create({
  tab: { gap: 16, minHeight: space(60) },
  detail: { fontSize: 15, color: color.mutedForeground },
  more: { width: spacing.controlSm, height: spacing.controlSm, alignItems: "center", justifyContent: "center", borderRadius: radius.capsule },
});
