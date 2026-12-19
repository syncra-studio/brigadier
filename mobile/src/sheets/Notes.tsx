// Project notes, Markdown edits kept on their revision, starters and earlier note chats.
import { askText, confirm, pick as picker } from "../ask";
import { Skeleton } from "../Loader";
import { File } from "expo-file-system";
import * as ImagePicker from "expo-image-picker";
import { createContext, Fragment, useContext, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Alert, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { decoded, EMOJI, headOf, type Listed, nameFor, NOTE_KINDS, NOTE_STARTERS, NOTE_WORDS, splitHead, splitNoteBody, UNTITLED_NOTE, written, modelArgs, noteChatModel } from "../../../app/shared/notes";
import { asGroups } from "../../../app/shared/session/model";
import { type Project } from "../../../app/shared/rows";
import { failure } from "../../../app/shared/session/run";
import { Bug, Chat, Chats, ChevronDown, ChevronLeft, ChevronRight, DotsHorizontal, EditPencil, ImageSquare, ListBullets, MagnifyingGlassSmSearch, Pin, Plus, StickyNote, Trash, Unpin } from "../../../app/ui/src/icons";
import { DialogButton } from "../Button";
import { Input } from "../kit";
import { signed } from "../act/act";
import { macNow } from "../link";
import { computers, lists } from "../mac/mac";
import { Choice } from "../settings/parts";
import { forMac, newId } from "../compose/state";
import { keepImage, ThreadImage } from "../thread/Image";
import { Markdown } from "../thread/Markdown";
import { AnswerRefs } from "../thread/Refs";
import { color, fontWeight, opacity, radius, space, text, touch } from "../theme";
import { Card, group, icon, ListRow } from "./group";
import { ProjectBadge } from "../lists/rows";
import { Line, MenuItem, MenuSheet, Sheet, st as sheet } from "./Sheet";
import { ErrorState } from "../thread/rows/parts";

/** Waits this long after typing before the search is asked, as the desktop's. */
const SEARCH_AFTER_MS = 120;
type Read = { head: string; body: string; revision: string; title: string; chat: string | null };

const ProjectScope = createContext<string | undefined>(undefined);
function useNoteRun() {
  const project = useContext(ProjectScope);
  return {run: runIn(project), project};
}
/** A note command on the focused computer, in `project`'s notes (the allowlist takes `--project` last). */
const runIn = (project: string | undefined) => (args: string[]) => forMac().run([...args, ...(project ? ["--project", project] : [])]);

// Home's Notes are the desktop's Notes page (app/ui/src/notes): every project's notes or one's, the pick kept, Pinned
// and Recents each folded or not, a row wearing its project's badge with All projects, where New note asks which.
// The phone also keeps the notes of chats in no project ("", Rust's own notes folder), as it did [phone D42].
// Outside a project id's characters (core check_id), so no project is taken for it.
const ALL = "*";
const kept = <T,>(key: string, none: T): T => {
  try {
    const value = localStorage.getItem(key);
    return value === null ? none : (JSON.parse(value) as T);
  } catch {
    return none;
  }
};
const keepAs = (key: string, value: unknown) => localStorage.setItem(key, JSON.stringify(value));
type Open = { project: string; note: string };
type NoteRow = Listed & { project: string };
const byNewest = (a: NoteRow, b: NoteRow) => Number(b.pinned) - Number(a.pinned) || b.at - a.at;
const STARTER_ICONS = [StickyNote, ListBullets, Chats, Bug];

/** `note`: one opened from the start (Save as note); `onChat`: its chat, made (signed) when it has none. */
export function Notes({ id, note: first, onChat, onOpen, onClose }: { id: string; note?: string; onChat?: (note: string, name: string, chat: string | null) => void; onOpen?: (id: string, title: string) => void; onClose: () => void }) {
  const home = id === "@home";
  const [open, setOpen] = useState<Open | null>(first ? { project: "", note: first } : null);
  const projects = useSyncExternalStore(lists.subscribe, () => lists.get().projects);
  const ready = useSyncExternalStore(lists.subscribe, () => lists.get().ready);
  const [saved, setSaved] = useState(() => kept("notes.project", ALL));
  // All when the kept one is gone (the project removed).
  const project = saved === "" || projects.some((each) => each.id === saved) ? saved : ALL;
  // null: the computer hasn't said its projects yet.
  const ids = !home || project === "" ? [""] : project !== ALL ? [project] : ready ? [...projects.map((each) => each.id), ""] : null;
  const chat = async (note: string, name: string, had: string | null) => {
    if (onChat) return onChat(note, name, had);
    if (had) {onClose(); onOpen?.(had, name); return;}
    const computer = macNow();
    const where = open?.project ? ["--project", open.project] : [];
    // As desktop's: a chat's note runs on its chat's model; Home's on the project's own, else the pick kept there,
    // else its last chat's, else the first offered.
    let pick: string[] = [];
    if (home) {
      const reply = await forMac().run(["models", ...where, "--older"]);
      if (macNow() !== computer) return Alert.alert("The computer changed. Open the note again.");
      const now = lists.get();
      const model = reply.ok ? noteChatModel(open?.project ?? "", now.projects, computers.get()[computer]?.picks, now.rows, asGroups(reply.groups ?? [])) : null;
      if (!model) return Alert.alert("No model is available on this computer.");
      pick = modelArgs(model);
    }
    const result = await signed(["note", id, "chat", note, newId(), ...pick, ...where]);
    if (!result.ok) return Alert.alert(failure(result));
    onClose(); onOpen?.(String(result.chat), name);
  };
  // In one project New note makes it there; with All projects it asks which (or goes to no project when none exist).
  const into = (then: (project: string) => void) => {
    // A chat's notes are in its own scope: no project is named.
    if (!home || project !== ALL) return then(home ? project : "");
    if (!projects.length) return then("");
    const choices = [...projects.map((each) => ({ id: each.id, name: each.name })), { id: "", name: "Chats without a project" }];
    void picker({ title: NOTE_WORDS.newIn, options: choices.map((each) => each.name) }).then((at) => at !== null && choices[at] && then(choices[at].id));
  };
  const dirtyRef = useRef(false);
  const close = () => {
    if (!dirtyRef.current) return onClose();
    void confirm({ title: "Discard changes?", body: "Your unsaved edits will be lost.", confirm: "Discard", destructive: true }).then((ok) => {
      if (ok) {
        dirtyRef.current = false;
        onClose();
      }
    });
  };
  return <ProjectScope.Provider value={open?.project || undefined}>
    <Sheet title="Notes" onClose={close}>
      <View style={st.tab}>
        {home && !open ? <Choice label="Project" value={project} options={[{value: ALL, label: NOTE_WORDS.all}, ...projects.map((p) => ({value: p.id, label: p.name})), {value: "", label: "Chats without a project"}]} onChange={(next) => (keepAs("notes.project", next), setSaved(next))} /> : null}
        {open ? <NotePage key={`${open.project}/${open.note}`} id={id} note={open.note} dirtyRef={dirtyRef} onBack={() => (dirtyRef.current = false, setOpen(null))} onChat={(...args) => void chat(...args)} /> : <NoteList key={project} id={id} ids={ids} badges={home && project === ALL ? projects : null} templates={!home} into={into} onOpen={(project, note) => setOpen({ project, note })} />}
      </View>
    </Sheet>
  </ProjectScope.Provider>;
}

/** `ids`' notes, pinned first then the newest; `badges`, the projects whose badge each row wears; `templates`, New note
 *  offers the starters (a chat's notes, which has no starter cards once it has a note). */
function NoteList({ id, ids, badges, templates, into, onOpen }: { id: string; ids: string[] | null; badges: Project[] | null; templates: boolean; into: (then: (project: string) => void) => void; onOpen: (project: string, note: string) => void }) {
  const [notes, setNotes] = useState<NoteRow[] | null>(null);
  // A refused read is said, with Try again, never taken for "No notes".
  const [failed, setFailed] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [version, setVersion] = useState(0);
  const [menu, setMenu] = useState<NoteRow | null>(null);
  const [next, setNext] = useState<(() => void) | null>(null);
  const [folded, setFolded] = useState(() => kept<string[]>("notes.folded", []));
  useEffect(() => {
    let live = true;
    const q = query.trim();
    // Its projects not known yet, Rust's own notes are asked only so a computer that can't be reached says so.
    const timer = setTimeout(() => void Promise.all((ids ?? [""]).map((project) => runIn(project)(["note", id, "list", ...(q ? ["--q", q] : [])]).then((reply) => ({ project, reply })))).then((replies) => {
      if (!live) return;
      const bad = replies.find((each) => !each.reply.ok);
      setFailed(bad ? failure(bad.reply) : null);
      if (ids) setNotes(replies.flatMap(({ project, reply }) => (reply.ok && Array.isArray(reply.notes) ? (reply.notes as Listed[]).map((note) => ({ ...note, project })) : [])).sort(byNewest));
    }), q ? SEARCH_AFTER_MS : 0);
    return () => ((live = false), clearTimeout(timer));
  }, [id, query, version, ids?.join("/")]); // eslint-disable-line react-hooks/exhaustive-deps
  const act = (row: NoteRow, args: string[]) => void runIn(row.project)(["note", id, ...args]).then((reply) => (reply.ok ? setVersion((n) => n + 1) : Alert.alert(failure(reply))));
  // A laid-out note being written: a second tap waits for it, not a second note.
  const writing = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const start = (head: string, body: string) => into((project) => {
    const note = newId();
    if (!head) return onOpen(project, note);
    if (writing.current) return;
    writing.current = true;
    void runIn(project)(["note", id, "write", note, head, body])
      .then((r) => {
        if (!mounted.current) return;
        if (r.ok) onOpen(project, note);
        else Alert.alert(failure(r));
      })
      .finally(() => {
        writing.current = false;
      });
  });
  const create = () => (templates ? void picker({ title: NOTE_WORDS.new, options: NOTE_STARTERS.map((each) => each.name) }).then((at) => at !== null && NOTE_STARTERS[at] && start(NOTE_STARTERS[at].head, NOTE_STARTERS[at].body)) : start("", ""));
  const pick = (then: () => void) => setNext(() => then);
  const rename = (row: NoteRow) =>
    askText("Rename note", row.name).then((name) => name?.trim() && name.trim() !== row.name && act(row, ["rename", row.id, name.trim()]));
  const remove = (row: NoteRow) =>
    void confirm({ title: NOTE_WORDS.deleteTitle, body: `“${row.title || UNTITLED_NOTE}” ${NOTE_WORDS.deleted}`, confirm: "Delete", destructive: true }).then((ok) => ok && act(row, ["delete", row.id]));
  const line = (row: NoteRow) => {
    const { emoji } = splitHead(row.head);
    return (
      <Line
        key={`${row.project}/${row.id}`}
        label={`${row.title || UNTITLED_NOTE}${row.pinned ? ", pinned" : ""}`}
        onPress={() => onOpen(row.project, row.id)}
        icon={emoji ? <Text style={sheet.lineText}>{emoji}</Text> : icon(StickyNote)}
        end={
          <>
            {badges ? <ProjectBadge project={badges.find((each) => each.id === row.project)} /> : null}
            <Pressable accessibilityRole="button" accessibilityLabel="More" onPress={() => (setNext(null), setMenu(row))} hitSlop={space(2)} style={({ pressed }) => [st.icon, pressed && { backgroundColor: color.fill }]}>
              {icon(DotsHorizontal)}
            </Pressable>
          </>
        }
      >
        <Text style={sheet.lineText} numberOfLines={1}>{row.title || UNTITLED_NOTE}</Text>
        {row.match ? <Text style={st.match} numberOfLines={1}>{row.match}</Text> : null}
      </Line>
    );
  };
  const section = (key: string, title: string, rows: NoteRow[]) => {
    if (!rows.length) return null;
    const shut = folded.includes(key);
    const fold = () => {
      const now = shut ? folded.filter((each) => each !== key) : [...folded, key];
      keepAs("notes.folded", now);
      setFolded(now);
    };
    return (
      <Fragment key={key}>
        <Pressable accessibilityRole="button" accessibilityState={{ expanded: !shut }} onPress={fold} hitSlop={space(2)} style={st.fold}>
          <Text style={[group.heading, st.foldText]}>{title}</Text>
          {shut ? <ChevronRight width={11} height={11} color={color.quietForeground} /> : <ChevronDown width={11} height={11} color={color.quietForeground} />}
        </Pressable>
        {shut ? null : <Card>{rows.map(line)}</Card>}
      </Fragment>
    );
  };
  return (
    <>
      <View style={st.bar}>
        <Input label={NOTE_WORDS.search} icon={<MagnifyingGlassSmSearch width={17} height={17} color={color.mutedForeground} />} value={query} onChange={setQuery} style={st.grow} />
        <Pressable accessibilityRole="button" accessibilityLabel={NOTE_WORDS.new} accessibilityState={{ disabled: !ids?.length }} disabled={!ids?.length} onPress={create} hitSlop={space(2)} style={({ pressed }) => [st.icon, pressed && { backgroundColor: color.fill }]}>
          <Plus width={20} height={20} color={ids?.length ? color.link : color.faintForeground} />
        </Pressable>
      </View>
      {failed ? <ErrorState summary={failed} onRetry={() => setVersion((n) => n + 1)} /> : null}
      {!notes && !failed ? <Skeleton words="Reading notes…" /> : null}
      {notes && !notes.length && !failed ? (
        !ids?.length ? <Text style={group.empty}>{NOTE_WORDS.noProjects}</Text>
        : query ? <Text style={group.empty}>{NOTE_WORDS.noMatch}</Text>
        : (
          // No notes yet: a blank note or one laid out already, as the desktop's main area offers.
          <>
            <View style={st.first}>
              <Text accessibilityRole="header" style={st.title}>{NOTE_WORDS.first}</Text>
              <Text style={group.detail}>{NOTE_WORDS.firstLine}</Text>
            </View>
            <Card>{NOTE_STARTERS.map((each, at) => <ListRow key={each.name} icon={icon(STARTER_ICONS[at]!)} title={each.name} line={each.line} onPress={() => start(each.head, each.body)} />)}</Card>
          </>
        )
      ) : null}
      {notes ? [section("pinned", NOTE_WORDS.pinned, notes.filter((each) => each.pinned)), section("recents", NOTE_WORDS.recents, notes.filter((each) => !each.pinned))] : null}
      {menu ? (
        // A pick acts once the menu has gone: iOS shows one at a time.
        <MenuSheet visible={next === null} onClose={() => setMenu(null)} onDismiss={() => (next?.(), setMenu(null))}>
          <MenuItem icon={icon(EditPencil)} title="Rename" onPress={() => pick(() => rename(menu))} />
          <MenuItem icon={icon(menu.pinned ? Unpin : Pin)} title={menu.pinned ? "Unpin" : "Pin"} onPress={() => pick(() => act(menu, ["pin", menu.id, menu.pinned ? "off" : "on"]))} />
          <MenuItem icon={icon(Trash)} title="Delete" onPress={() => pick(() => remove(menu))} />
        </MenuSheet>
      ) : null}
    </>
  );
}

function NotePage({ id, note, dirtyRef, onBack, onChat }: { id: string; note: string; dirtyRef: { current: boolean }; onBack: () => void; onChat: (note: string, name: string, chat: string | null) => void }) {
  const { run, project } = useNoteRun();
  const [read, setRead] = useState<Read | { error: string } | null>(null);
  const [edit, setEdit] = useState<{ title: string; body: string; emoji?: string } | null>(null);
  const [conflict, setConflict] = useState<Read | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [history, setHistory] = useState<string[]>([]);
  const [selection, setSelection] = useState({ start: 0, end: 0 });
  useEffect(() => {
    let live = true;
    void run(["note", id, "chats"]).then((r) => live && r.ok && setHistory(r.chats));
    return () => {
      live = false;
    };
  }, [id, note, project]); // eslint-disable-line react-hooks/exhaustive-deps
  const take = (reply: Record<string, any>): Read => ({ head: reply.head, body: reply.body, revision: reply.revision, title: reply.title, chat: reply.chat ?? null });
  useEffect(() => {
    let live = true;
    void run(["note", id, "read", note]).then((reply) => {
      if (!live) return;
      setRead(reply.ok ? take(reply) : { error: failure(reply) });
      // A new note starts in its text, as the desktop's.
      if (reply.ok && !reply.head && !reply.body) setEdit({ title: "", body: "" });
    });
    return () => {
      live = false;
    };
  }, [id, note, project]); // eslint-disable-line react-hooks/exhaustive-deps
  const { emoji, title } = read && !("error" in read) ? splitHead(read.head) : { emoji: null, title: "" };
  const dirty = Boolean(
    edit &&
      read &&
      !("error" in read) &&
      (edit.body !== read.body || edit.title.trim() !== title || (edit.emoji ?? emoji ?? "") !== (emoji ?? "")),
  );
  dirtyRef.current = dirty;
  useEffect(() => () => { dirtyRef.current = false; }, [dirtyRef]);
  if (!read) return <Skeleton words="Reading note…" />;
  if ("error" in read) return <Text accessibilityRole="alert" style={sheet.error}>{read.error}</Text>;
  const name = read.title || UNTITLED_NOTE;
  const confirmDiscard = (then: () => void) => {
    if (!dirty) return then();
    void confirm({ title: "Discard changes?", body: "Your unsaved edits will be lost.", confirm: "Discard", destructive: true }).then((ok) => ok && then());
  };
  // Kept on `base`; refused when the note changed since, with what it holds now.
  const save = async (base: string | null, mine = edit) => {
    if (!mine) return;
    setBusy(true);
    setError(null);
    const nextHead = headOf({ emoji: mine.emoji ?? emoji, title: mine.title.trim() });
    const reply = await run(["note", id, "write", note, nextHead, mine.body, ...(base ? ["--base", base] : [])]);
    setBusy(false);
    if (reply.conflict) return setConflict(take(reply));
    if (!reply.ok) return setError(failure(reply));
    setConflict(null);
    setEdit(null);
    dirtyRef.current = false;
    // Emptying a note removes it on disk: navigate back to the list.
    if (!nextHead.trim() && !mine.body.trim()) {
      onBack();
      return;
    }
    setRead({ ...read, head: nextHead, body: mine.body, revision: reply.revision, title: reply.title });
  };
  const theirs = (their: Read) => (setConflict(null), setRead(their), setEdit(null));
  // Typing waits while a save or an image is under way, so neither lands on words it didn't see.
  const image = async () => {
    setBusy(true);
    await addImage(run, id, note, (md) => setEdit((was) => was && { ...was, body: `${was.body.trimEnd()}\n\n${md}\n` }), id === "@home" && project ? `@home:${project}` : id);
    setBusy(false);
  };
  const earlierChats = history.filter((c) => c !== read.chat);
  const earlier = () => picker({ title: "Earlier note chats", options: earlierChats.map((c) => lists.get().rows.find((r) => r.id === c)?.title || c), Icon: Chat }).then((at) => {
    if (at === null) return;
    const chat = earlierChats[at]; if (!chat) return;
    void signed(["note", id, "chat", note, chat, "--open", ...(project ? ["--project", project] : [])]).then((r) => r.ok ? onChat(note, name, chat) : Alert.alert(failure(r)));
  });
  const format = (before: string, after = "") => {
    if (!edit) return;
    const len = edit.body.length;
    const start = Math.max(0, Math.min(selection.start, len));
    const end = Math.max(start, Math.min(selection.end, len));
    setEdit({ ...edit, body: edit.body.slice(0, start) + before + edit.body.slice(start, end) + after + edit.body.slice(end) });
    setSelection({ start: start + before.length, end: end + before.length });
  };
  return (
    <>
      <View style={st.bar}>
        <Pressable accessibilityRole="button" onPress={() => confirmDiscard(onBack)} style={({ pressed }) => [group.back, pressed && { opacity: opacity.dialogClose }]}>
          <ChevronLeft width={17} height={17} color={color.link} />
          <Text style={group.backText}>All notes</Text>
        </Pressable>
        <View style={st.grow} />
        {edit ? null : (
          <>
            {earlierChats.length ? <DialogButton title="History" size="sm" variant="soft" onPress={earlier} /> : null}
            <DialogButton title="Edit" variant="link-blue" size="lg" onPress={() => setEdit({ title, body: read.body })} />
            <Pressable accessibilityRole="button" accessibilityLabel={NOTE_WORDS.chat} onPress={() => onChat(note, name, read.chat)} hitSlop={space(2)} style={({ pressed }) => [st.icon, pressed && { backgroundColor: color.fill }]}>
              <Chat width={20} height={20} color={color.link} />
            </Pressable>
          </>
        )}
      </View>
      {conflict ? (
        <View accessibilityRole="alert" style={st.banner}>
          <Text style={sheet.body}>{NOTE_WORDS.conflict}</Text>
          <View style={st.buttons}>
            <DialogButton title={NOTE_WORDS.mine} variant="secondary" size="lg" disabled={busy} onPress={() => void save(conflict.revision)} />
            <DialogButton title={NOTE_WORDS.theirs} variant="secondary" size="lg" disabled={busy} onPress={() => theirs(conflict)} />
          </View>
        </View>
      ) : null}
      {error ? <Text accessibilityRole="alert" style={sheet.error}>{error}</Text> : null}
      {edit ? (
        <View style={st.page}>
          <Choice label="Note emoji" value={edit.emoji ?? emoji ?? ""} options={[{value: "", label: "No emoji"}, ...EMOJI.map((value) => ({value, label: value}))]} onChange={(value) => setEdit({...edit, emoji: value})} />
          <Input label="Note name" textStyle={{ fontWeight: fontWeight.semibold }} placeholder={read.title || UNTITLED_NOTE} editable={!busy} value={edit.title} onChange={(next) => setEdit({ ...edit, title: next })} />
          <ScrollView horizontal keyboardShouldPersistTaps="handled" showsHorizontalScrollIndicator={false} contentContainerStyle={{gap: space(2)}}>{[["Heading", "\n## ", ""], ["Bold", "**", "**"], ["Italic", "_", "_"], ["List", "\n- ", ""], ["Checklist", "\n- [ ] ", ""], ["Quote", "\n> ", ""], ["Code", "`", "`"]].map(([label, before, after]) => <DialogButton key={label} title={label!} variant="soft" size="sm" disabled={busy} onPress={() => format(before!, after)} />)}</ScrollView>
          <Input label={name} placeholder="" textStyle={{ minHeight: space(40) }} onSelectionChange={(e) => setSelection(e.nativeEvent.selection)} multiline editable={!busy} autoFocus={!read.body} value={edit.body} onChange={(next) => setEdit({ ...edit, body: next })} />
          <View style={st.buttons}>
            <Pressable accessibilityRole="button" accessibilityLabel="Add an image" accessibilityState={{ disabled: busy }} disabled={busy} onPress={() => void image()} hitSlop={space(2)} style={({ pressed }) => [st.icon, pressed && { backgroundColor: color.fill }]}>
              <ImageSquare width={20} height={20} color={color.link} />
            </Pressable>
            <View style={st.grow} />
            <DialogButton title="Cancel" variant="secondary" size="lg" disabled={busy} onPress={() => confirmDiscard(() => (setEdit(null), setConflict(null), setError(null)))} />
            <DialogButton title="Done" size="lg" busy={busy} onPress={() => void save(read.revision)} />
          </View>
        </View>
      ) : (
        <View style={st.page}>
          {emoji || title || !read.body ? (
            <Text style={st.title}>{emoji ? `${emoji} ` : ""}{title || (!read.body ? UNTITLED_NOTE : "")}</Text>
          ) : null}
          <NoteBody id={id === "@home" && project ? `@home:${project}` : id} body={read.body} />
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
async function addImage(run: ReturnType<typeof useNoteRun>["run"], id: string, note: string, onAdded: (markdown: string) => void, cacheOwner = id) {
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
  tab: { gap: 16, minHeight: space(60) },
  bar: { flexDirection: "row", alignItems: "center", gap: space(2) },
  icon: { width: touch, height: touch, alignItems: "center", justifyContent: "center", borderRadius: radius.capsule },
  grow: { flex: 1 },
  match: { fontSize: 13, color: color.mutedForeground, marginTop: 2 },
  page: { gap: space(3) },
  emoji: { fontSize: space(8), lineHeight: space(10) },
  fold: { flexDirection: "row", alignItems: "center", alignSelf: "flex-start", gap: space(1), marginBottom: -10 },
  foldText: { marginBottom: 0 },
  first: { gap: space(1) },
  title: { ...text.base, fontSize: space(6), lineHeight: space(8), fontWeight: fontWeight.semibold, color: color.foreground },
  image: { width: "100%", height: space(50), borderRadius: 12 },
  banner: { gap: space(2), padding: space(4), borderRadius: 12, backgroundColor: color.warningWash },
  buttons: { flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: space(2) },
});
