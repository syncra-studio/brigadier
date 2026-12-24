// One note, read or written in: typing is kept as it goes, as the desktop's note tab (shell/note-tab.tsx) [D913].
import { File } from "expo-file-system";
import * as ImagePicker from "expo-image-picker";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { Alert, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { decoded, EMOJI, headOf, nameFor, NOTE_KINDS, NOTE_WORDS, splitNoteBody, UNTITLED_NOTE, written } from "../../../app/shared/notes";
import { failure } from "../../../app/shared/session/run";
import { Chat, ChevronLeft, ImageSquare } from "../../../app/ui/src/icons";
import { signed } from "../act/act";
import { pick as picker } from "../ask";
import { DialogButton } from "../Button";
import { forMac, newId } from "../compose/state";
import { Input } from "../kit";
import { macNow } from "../link";
import { Skeleton } from "../Loader";
import { computers, lists } from "../mac/mac";
import { Choice } from "../settings/parts";
import { color, fontWeight, opacity, radius, space, text, touch } from "../theme";
import { keepImage, ThreadImage } from "../thread/Image";
import { Markdown } from "../thread/Markdown";
import { AnswerRefs } from "../thread/Refs";
import { ErrorState } from "../thread/rows/parts";
import { group } from "./group";
import { contentOf, draftKey, dropDraft, keeping, keepMine, landed, push, type Read, readOf, seen, typed } from "./note-drafts";
import { st as sheet } from "./Sheet";

/** A note command on computer `mac` (the focused one), in `project`'s notes (the allowlist takes `--project` last). */
export const runIn = (project: string | undefined, mac?: string) => (args: string[]) => forMac(mac).run([...args, ...(project ? ["--project", project] : [])]);

type Content = ReturnType<typeof contentOf>;
const textOf = ({ emoji, title, body }: Content) => ({ head: headOf({ emoji, title: title.trim() }), body });

/** `onFoot`: gives its sheet's foot its Done while it's written in, over the keyboard however long the note. */
export function NotePage({ id, note, project, onFoot, onBack, onOpen, onChat }: { id: string; note: string; project?: string; onFoot: (foot: ReactNode) => void; onBack: () => void; onOpen: (note: string) => void; onChat: (note: string, name: string, chat: string | null) => void }) {
  // The computer it was opened on: the one in front may change under it.
  const [mac] = useState(macNow);
  const run = runIn(project, mac);
  const key = draftKey(mac, note);
  const { draft, error, conflict } = useSyncExternalStore(keeping.subscribe, () => keeping.get()[key]) ?? {};
  const ready = useSyncExternalStore(computers.subscribe, () => Boolean(computers.get()[mac]?.ready));
  const [read, setRead] = useState<Read | null>(null);
  const [unread, setUnread] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  // The fields while it's written in, as typed; else null, and it's drawn.
  const [edit, setEdit] = useState<Content | null>(null);
  const [adding, setAdding] = useState(false);
  const [copying, setCopying] = useState(false);
  const [history, setHistory] = useState<string[]>([]);
  const [selection, setSelection] = useState({ start: 0, end: 0 });
  useEffect(() => {
    let live = true;
    void run(["note", id, "chats"]).then((r) => live && r.ok && setHistory(r.chats));
    return () => {
      live = false;
    };
  }, [key, ready]); // eslint-disable-line react-hooks/exhaustive-deps
  // Read as it opens and once its computer is back; words waiting here go first, and are never read over.
  useEffect(() => {
    let live = true;
    void push(key);
    const at = landed.get();
    void run(["note", id, "read", note]).then((reply) => {
      if (!live) return;
      if (!reply.ok) return setUnread(failure(reply));
      // Read before a write that has landed since: read once more.
      if (at !== landed.get()) return setTries((n) => n + 1);
      setUnread(null);
      const next = readOf(reply);
      // Words still on their way are the note once they land, whatever this read saw.
      const waiting = keeping.get()[key]?.draft;
      if (waiting) return setRead({ ...next, head: waiting.head, body: waiting.body, title: contentOf(waiting).title || next.title });
      setRead(next);
      seen(key, next.revision);
      // A new note starts in its text, as the desktop's.
      setEdit((was) => (was || (!next.head && !next.body) ? contentOf(next) : null));
    });
    return () => {
      live = false;
    };
  }, [key, ready, tries]); // eslint-disable-line react-hooks/exhaustive-deps
  // Leaving it any way keeps what's typed at once.
  useEffect(() => () => void push(key), [key]);
  const editing = edit !== null;
  useLayoutEffect(() => {
    if (!editing) return;
    onFoot(<DialogButton title="Done" size="lg" onPress={() => (void push(key), setEdit(null))} />);
    return () => onFoot(null);
  }, [editing, key, onFoot]);
  // What's typed last, for what lands later (a photo): the fields, else the words waiting, else the note.
  const shown = draft ?? read;
  const content = edit ?? (shown ? contentOf(shown) : null);
  const latest = useRef(content);
  latest.current = content;
  if (!content) return unread ? <ErrorState summary={unread} onRetry={() => setTries((n) => n + 1)} /> : <Skeleton words="Reading note…" />;

  const at = { id, project, note };
  const change = (next: Partial<Content>) => {
    const now = { ...latest.current!, ...next };
    latest.current = now;
    setEdit((was) => was && now);
    const text = textOf(now);
    typed(key, at, text);
    // Drawn as typed once the words waiting have landed.
    setRead((was) => was && { ...was, ...text, title: now.title.trim() || was.title });
  };
  const again = () => (draft && typed(key, at, draft), void push(key));
  const theirs = () => {
    if (!conflict) return;
    dropDraft(key, conflict.revision);
    setRead(conflict);
    setEdit((was) => was && contentOf(conflict));
  };
  // Mine as a note of its own, then the other version here: neither is let go of till the copy is kept.
  const both = async () => {
    if (!conflict) return;
    setCopying(true);
    const copy = newId();
    const mine = latest.current!;
    const sent = textOf(mine);
    const { head, body } = textOf({ ...mine, title: mine.title.trim() ? `${mine.title.trim()} (copy)` : "" });
    const reply = await run(["note", id, "write", copy, head, body]);
    setCopying(false);
    if (!reply.ok) return Alert.alert("Couldn't keep both", failure(reply));
    // Typed in meanwhile: the copy lacks it, so the question stays.
    const now = textOf(latest.current!);
    if (now.head !== sent.head || now.body !== sent.body) return;
    theirs();
    onOpen(copy);
  };
  const name = content.title.trim() || read?.title || UNTITLED_NOTE;
  const owner = id === "@home" && project ? `@home:${project}` : id;
  const image = async () => {
    setAdding(true);
    await addImage(run, id, note, (md) => change({ body: `${latest.current!.body.trimEnd()}\n\n${md}\n` }), owner);
    setAdding(false);
  };
  const chat = read?.chat ?? null;
  const earlierChats = history.filter((c) => c !== chat);
  const earlier = () => picker({ title: "Earlier note chats", options: earlierChats.map((c) => lists.get().rows.find((r) => r.id === c)?.title || c), Icon: Chat }).then((at) => {
    if (at === null) return;
    const chat = earlierChats[at]; if (!chat) return;
    void signed(["note", id, "chat", note, chat, "--open", ...(project ? ["--project", project] : [])]).then((r) => r.ok ? onChat(note, name, chat) : Alert.alert(failure(r)));
  });
  const format = (before: string, after = "") => {
    const { body } = content;
    const start = Math.max(0, Math.min(selection.start, body.length));
    const end = Math.max(start, Math.min(selection.end, body.length));
    change({ body: body.slice(0, start) + before + body.slice(start, end) + after + body.slice(end) });
    setSelection({ start: start + before.length, end: end + before.length });
  };
  return (
    <>
      <View style={st.bar}>
        <Pressable accessibilityRole="button" onPress={onBack} style={({ pressed }) => [group.back, pressed && { opacity: opacity.dialogClose }]}>
          <ChevronLeft width={17} height={17} color={color.link} />
          <Text style={group.backText}>All notes</Text>
        </Pressable>
        <View style={st.grow} />
        {edit ? null : (
          <>
            {earlierChats.length ? <DialogButton title="History" size="sm" variant="soft" onPress={earlier} /> : null}
            <DialogButton title="Edit" variant="link-blue" size="lg" onPress={() => setEdit(content)} />
            <Pressable accessibilityRole="button" accessibilityLabel={NOTE_WORDS.chat} onPress={() => onChat(note, name, chat)} hitSlop={space(2)} style={({ pressed }) => [st.icon, pressed && { backgroundColor: color.fill }]}>
              <Chat width={20} height={20} color={color.link} />
            </Pressable>
          </>
        )}
      </View>
      {conflict ? (
        <View accessibilityRole="alert" style={st.banner}>
          <Text style={sheet.body}>{NOTE_WORDS.conflict}</Text>
          <View style={st.choices}>
            <DialogButton title={NOTE_WORDS.mine} variant="secondary" size="lg" disabled={copying} onPress={() => keepMine(key)} />
            <DialogButton title={NOTE_WORDS.theirs} variant="secondary" size="lg" disabled={copying} onPress={theirs} />
            <DialogButton title={NOTE_WORDS.both} variant="secondary" size="lg" busy={copying} onPress={() => void both()} />
          </View>
        </View>
      ) : null}
      {error ? <ErrorState summary={NOTE_WORDS.unsaved(error)} onRetry={again} /> : null}
      {edit ? (
        <View style={st.page}>
          <Choice label="Note emoji" value={edit.emoji ?? ""} options={[{value: "", label: "No emoji"}, ...EMOJI.map((value) => ({value, label: value}))]} onChange={(value) => change({ emoji: value || null })} />
          <Input label="Note name" textStyle={{ fontWeight: fontWeight.semibold }} placeholder={read?.title || UNTITLED_NOTE} value={edit.title} onChange={(title) => change({ title })} />
          <ScrollView horizontal keyboardShouldPersistTaps="handled" showsHorizontalScrollIndicator={false} contentContainerStyle={{gap: space(2)}}>{[["Heading", "\n## ", ""], ["Bold", "**", "**"], ["Italic", "_", "_"], ["List", "\n- ", ""], ["Checklist", "\n- [ ] ", ""], ["Quote", "\n> ", ""], ["Code", "`", "`"]].map(([label, before, after]) => <DialogButton key={label} title={label!} variant="soft" size="sm" onPress={() => format(before!, after)} />)}</ScrollView>
          <Input label={name} placeholder="" textStyle={{ minHeight: space(40) }} onSelectionChange={(e) => setSelection(e.nativeEvent.selection)} multiline autoFocus={!edit.body} value={edit.body} onChange={(body) => change({ body })} />
          <View style={st.buttons}>
            <Pressable accessibilityRole="button" accessibilityLabel="Add an image" accessibilityState={{ disabled: adding }} disabled={adding} onPress={() => void image()} hitSlop={space(2)} style={({ pressed }) => [st.icon, pressed && { backgroundColor: color.fill }]}>
              <ImageSquare width={20} height={20} color={color.link} />
            </Pressable>
            <Text style={[group.detail, st.grow]}>{NOTE_WORDS.asYouType}</Text>
          </View>
        </View>
      ) : (
        <View style={st.page}>
          {content.emoji || content.title || !content.body ? (
            <Text style={st.title}>{content.emoji ? `${content.emoji} ` : ""}{content.title || (!content.body ? UNTITLED_NOTE : "")}</Text>
          ) : null}
          <NoteBody id={owner} body={content.body} />
        </View>
      )}
    </>
  );
}

/**
 * A note's text drawn as an answer's, its own images whole between the words around them.
 * shortcut: an image splits the Markdown it sits in (a list, a table), so one inside a list ends that list; draw images inline in Markdown.tsx if notes put many there.
 */
function NoteBody({ id, body }: { id: string; body: string }) {
  const pieces = splitNoteBody(body);
  return (
    <AnswerRefs text={body} done>
      {pieces.map((piece, index) =>
        typeof piece === "string" ? (
          piece.trim() ? <Markdown key={index} text={piece.trim()} keep={`note:${index}`} /> : null
        ) : (
          <ThreadImage key={index} owner={id} attachment={`${piece.note}.images/${decoded(piece.path)}`} mime={mimeOf(piece.path)} label={piece.alt || "Image"} style={st.image} whole />
        ),
      )}
    </AnswerRefs>
  );
}

const mimeOf = (path: string) => Object.keys(NOTE_KINDS).find((mime) => path.toLowerCase().endsWith(`.${NOTE_KINDS[mime]}`)) ?? (/\.jpeg$/i.test(path) ? "image/jpeg" : "image/png");

/** A photo into the note's images folder, then its Markdown to the edit; the Mac checks it is an image. */
async function addImage(run: ReturnType<typeof runIn>, id: string, note: string, onAdded: (markdown: string) => void, cacheOwner = id) {
  const got = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ["images"], preferredAssetRepresentationMode: ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Compatible }).catch(() => null);
  const asset = got && !got.canceled ? got.assets[0] : null;
  if (!asset) return;
  const kind = asset.mimeType ? NOTE_KINDS[asset.mimeType] : undefined;
  if (!kind) return Alert.alert(NOTE_WORDS.kinds);
  const stem = (asset.fileName ?? "image").replace(/\.[^.]*$/, "");
  const path = nameFor(stem, kind);
  try {
    const data = await new File(asset.uri).base64();
    const reply = await run(["note", id, "image", note, path, "--data", data]);
    if (!reply.ok) return Alert.alert("Couldn't add this image", failure(reply));
    keepImage(cacheOwner, `${note}.images/${path}`, `data:${asset.mimeType};base64,${data}`);
    onAdded(written({ note, path, alt: stem, title: "" }));
  } catch {
    Alert.alert("Couldn't read this image");
  }
}

const st = StyleSheet.create({
  bar: { flexDirection: "row", alignItems: "center", gap: space(2) },
  icon: { width: touch, height: touch, alignItems: "center", justifyContent: "center", borderRadius: radius.capsule },
  grow: { flex: 1 },
  page: { gap: space(3) },
  title: { ...text.base, fontSize: space(6), lineHeight: space(8), fontWeight: fontWeight.semibold, color: color.foreground },
  image: { width: "100%", height: space(50), borderRadius: 12 },
  banner: { gap: space(2), padding: space(4), borderRadius: 12, backgroundColor: color.warningWash },
  choices: { gap: space(2) },
  buttons: { flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: space(2) },
});
