// Project notes, Markdown edits kept on their revision, starters and earlier note chats.
import { askText, confirm, pick as picker } from "../ask";
import { Skeleton } from "../Loader";
import { Fragment, type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Alert, Pressable, StyleSheet, Text, View } from "react-native";
import { type Listed, NOTE_STARTERS, NOTE_WORDS, splitHead, UNTITLED_NOTE, modelArgs, noteChatModel } from "../../../app/shared/notes";
import { PIN_WORDS } from "../../../app/shared/pins";
import { asGroups } from "../../../app/shared/session/model";
import { type Project } from "../../../app/shared/rows";
import { failure } from "../../../app/shared/session/run";
import { Bug, Chats, ChevronDown, ChevronRight, DotsHorizontal, EditPencil, ListBullets, MagnifyingGlassSmSearch, Plus, Star, StarFilled, StickyNote, Trash } from "../../../app/ui/src/icons";
import { Input } from "../kit";
import { signed } from "../act/act";
import { macNow } from "../link";
import { computers, lists } from "../mac/mac";
import { Choice } from "../settings/parts";
import { forMac, newId } from "../compose/state";
import { color, fontWeight, radius, space, text, touch } from "../theme";
import { Card, group, icon, ListRow } from "./group";
import { ProjectBadge } from "../lists/rows";
import { Line, MenuItem, MenuSheet, Sheet, st as sheet } from "./Sheet";
import { ErrorState } from "../thread/rows/parts";
import { NotePage, runIn } from "./NotePage";
import { draftKey, dropDraft, landed } from "./note-drafts";

/** Waits this long after typing before the search is asked, as the desktop's. */
const SEARCH_AFTER_MS = 120;

// Home's Notes are the desktop's Notes page (app/ui/src/notes): every project's notes or one's, the pick kept, Favorites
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
export function Notes({ id, note: first, project: its = "", onChat, onOpen, onClose }: { id: string; note?: string; project?: string; onChat?: (note: string, name: string, chat: string | null) => void; onOpen?: (id: string, title: string) => void; onClose: () => void }) {
  const home = id === "@home";
  const [open, setOpen] = useState<Open | null>(first ? { project: its, note: first } : null);
  const [foot, setFoot] = useState<ReactNode>(null);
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
  return (
    <Sheet title="Notes" pin footer={foot} onClose={onClose}>
      <View style={st.tab}>
        {home && !open ? <Choice label="Project" value={project} options={[{value: ALL, label: NOTE_WORDS.all}, ...projects.map((p) => ({value: p.id, label: p.name})), {value: "", label: "Chats without a project"}]} onChange={(next) => (keepAs("notes.project", next), setSaved(next))} /> : null}
        {open ? <NotePage key={`${open.project}/${open.note}`} id={id} note={open.note} project={open.project || undefined} onFoot={setFoot} onBack={() => setOpen(null)} onOpen={(note) => setOpen({ ...open, note })} onChat={(...args) => void chat(...args)} /> : <NoteList key={project} id={id} ids={ids} badges={home && project === ALL ? projects : null} templates={!home} into={into} onOpen={(project, note) => setOpen({ project, note })} />}
      </View>
    </Sheet>
  );
}

/** `ids`' notes, pinned first then the newest; `badges`, the projects whose badge each row wears; `templates`, New note
 *  offers the starters (a chat's notes, which has no starter cards once it has a note). */
function NoteList({ id, ids, badges, templates, into, onOpen }: { id: string; ids: string[] | null; badges: Project[] | null; templates: boolean; into: (then: (project: string) => void) => void; onOpen: (project: string, note: string) => void }) {
  const [notes, setNotes] = useState<NoteRow[] | null>(null);
  // A refused read is said, with Try again, never taken for "No notes".
  const [failed, setFailed] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [version, setVersion] = useState(0);
  // Words typed in a note land after its page is left: its row follows them.
  const writes = useSyncExternalStore(landed.subscribe, landed.get);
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
  }, [id, query, version, writes, ids?.join("/")]); // eslint-disable-line react-hooks/exhaustive-deps
  const act = (row: NoteRow, args: string[], then?: () => void) => void runIn(row.project)(["note", id, ...args]).then((reply) => (reply.ok ? (then?.(), setVersion((n) => n + 1)) : Alert.alert(failure(reply))));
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
    void confirm({ title: NOTE_WORDS.deleteTitle, body: `“${row.title || UNTITLED_NOTE}” ${NOTE_WORDS.deleted}`, confirm: "Delete", destructive: true }).then((ok) => {
      const key = draftKey(macNow(), row.id);
      if (ok) act(row, ["delete", row.id], () => dropDraft(key));
    });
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
        <Input label={NOTE_WORDS.search} icon={<MagnifyingGlassSmSearch width={17} height={17} color={color.mutedForeground} />} onChange={setQuery} style={st.grow} />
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
      {notes ? [section("pinned", PIN_WORDS.listLabel, notes.filter((each) => each.pinned)), section("recents", NOTE_WORDS.recents, notes.filter((each) => !each.pinned))] : null}
      {menu ? (
        // A pick acts once the menu has gone: iOS shows one at a time.
        <MenuSheet visible={next === null} onClose={() => setMenu(null)} onDismiss={() => (next?.(), setMenu(null))}>
          <MenuItem icon={icon(EditPencil)} title="Rename" onPress={() => pick(() => rename(menu))} />
          <MenuItem icon={icon(menu.pinned ? StarFilled : Star)} title={menu.pinned ? PIN_WORDS.removeFromFavorites : PIN_WORDS.addToFavorites} onPress={() => pick(() => act(menu, ["pin", menu.id, menu.pinned ? "off" : "on"]))} />
          <MenuItem icon={icon(Trash)} title="Delete" onPress={() => pick(() => remove(menu))} />
        </MenuSheet>
      ) : null}
    </>
  );
}

const st = StyleSheet.create({
  tab: { gap: 16, minHeight: space(60) },
  bar: { flexDirection: "row", alignItems: "center", gap: space(2) },
  icon: { width: touch, height: touch, alignItems: "center", justifyContent: "center", borderRadius: radius.capsule },
  grow: { flex: 1 },
  match: { fontSize: 13, color: color.mutedForeground, marginTop: 2 },
  fold: { flexDirection: "row", alignItems: "center", alignSelf: "flex-start", gap: space(1), marginBottom: -10 },
  foldText: { marginBottom: 0 },
  first: { gap: space(1) },
  title: { ...text.base, fontSize: space(6), lineHeight: space(8), fontWeight: fontWeight.semibold, color: color.foreground },
});
