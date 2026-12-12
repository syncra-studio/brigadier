// The Mac's sessions as the desktop's sidebar lists them by projects (sidebar/sidebar.tsx, project-row.tsx, row.tsx,
// components/nav.tsx): Pinned sessions and projects, Projects by name, each folding its chats under it, then Chats, the sessions in
// no project; rows by the user's last send, newest first, each with its one trailing mark [D30 D31 D63 D173]; and
// Archived docked below the list (sessions/archived.tsx) [D198].
import { useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore } from "react";
import { useHeaderHeight } from "@react-navigation/elements";
import { Pressable, SectionList, Text, useWindowDimensions, View } from "react-native";
import { StackActions, useIsFocused, useNavigation } from "@react-navigation/native";
import { Button as UIButton, Host, Image as UIImage, Menu, Section as UISection, Toggle, accessibilityLabel, aspectRatio, buttonStyle, controlSize, frame, resizable } from "../menu";
import { SafeAreaView } from "react-native-safe-area-context";
import { attentionOf, type Hit, needsYou, type Row } from "../../../app/shared/rows";
import { archivedOf, deleteAsk, deleting as underWay, laidOver } from "../../../app/shared/session/actions";
import { store } from "../../../app/shared/store";
import { CONNECTION_WORDS, plural, SIDEBAR_WORDS } from "../../../app/shared/words";
import { Chat, ComposeEditSquare, Plus } from "../../../app/ui/src/icons";
import { type At as SettingsAt } from "../settings/Settings";
import { Notes } from "../sheets/Notes";
import { openThread } from "../mac/mac";
import { Folders } from "./Folders";
import { Confirm } from "../act/Confirm";
import { focus, linkOf, macNow } from "../link";
import { forMac } from "../compose/state";
import { computers, type Listed, type ListedProject, shown, useSessions } from "../mac/mac";
import { color, opacity, space, touch } from "../theme";
import { actionsOf, archived as justArchived, archiveRows, askDelete, deleteFailedAlert, deleting, noted, type Opens, projectChoices, undoArchive } from "./actions";
import { Glass } from "../Glass";
import { haptic } from "../haptics";
import { barIcon, DeskLabel } from "../desk";
import { Connecting, covering, Loader } from "../Loader";
import { DialogButton } from "../Button";
import { Trouble } from "../pair/PairCard";
import Link, { type Mac } from "../../modules/link";
import { type Status, useNames, useStanding } from "../macs/Macs";
import { setView, view } from "./view";
import { Fold, ProjectRow, SessionRow, st } from "./rows";

type Line = { kind: "project"; project: ListedProject; open: boolean; dot: boolean } | { kind: "row"; row: Listed; indent: boolean; snippet?: string; badged?: boolean; dim?: boolean; named?: boolean } | { kind: "empty"; words: string; indent: boolean; of: string };
type Section = { key: string; title: string; open: boolean; data: Line[] };

const byLastSend = (a: Row, b: Row) => b.sent - a.sent || b.id.localeCompare(a.id);
const byActivity = (a: Row, b: Row) => b.updated - a.updated || b.id.localeCompare(a.id);

const SHOWING_KEY = "picked-computer";

function readShowing() {
  if (Link.screen) return "all";
  try {
    return localStorage.getItem(SHOWING_KEY) || "all";
  } catch {
    return "all";
  }
}

/** What the list shows, picked in the drawer: every connected computer's sessions ("all") or one's [phone-polish D30]. */
export const showing = store(readShowing());
showing.subscribe(() => {
  if (Link.screen) return;
  try {
    localStorage.setItem(SHOWING_KEY, showing.get());
  } catch {}
});

/** Falls back to All computers if the saved computer was removed or unpaired. */
export function reconcileShowing(macs: readonly { pk: string }[]) {
  const pick = showing.get();
  if (pick !== "all" && !macs.some((mac) => mac.pk === pick)) showing.set("all");
}
/** Settings, open (at a page) or not: from the drawer, a project's menu, or a row's. */

export const notesAsk = store(false);

export const settingsAsk = store<{ at?: SettingsAt; mac?: string } | null>(null);

/**
 * The Mac's sessions, as the desktop's sidebar by projects. A tap on a section's title or a project folds it; each
 * project's pencil starts a new session there. A held row offers its own actions (`actions.ts`), each shown at once
 * till Rust's row has it. A search, as the desktop's ⌘K, lists those whose title has the words, then
 * those whose messages do, Rust's best message under each (`search`).
 */
export function Sessions({ onOpen, onFork, onNew, onChat, paired, onConnect }: { onOpen: (row: Listed) => void; onFork: (row: Listed) => void; onNew: (project: ListedProject) => void; onChat: () => void; paired?: { macs: Mac[]; status: Record<string, Status> }; onConnect?: (mac: Mac) => void }) {
  // All the connected computers' sessions, or one computer's [phone-polish D24, D25].
  const notesOpen = useSyncExternalStore(notesAsk.subscribe, notesAsk.get);
  const pc = useSyncExternalStore(showing.subscribe, showing.get);
  const { projects, ready, pcs } = useSessions(pc);
  // Every computer's rows: what needs you shows whichever computer is in view, each row saying which [D81 D82].
  const every = useSessions("all");
  // Nothing shown is live and no sign-in to it runs (nor its first rows on their way): how its computer stands, as the
  // drawer says, with Try again.
  const line = useStanding();
  const coming = (s: unknown) => s === "connecting" || s === "connected";
  const connecting = !paired || (pc !== "all" ? coming(paired.status[pc]) : Object.values(paired.status).some(coming));
  const down = connecting ? undefined : (paired.macs.find((mac) => mac.pk === (pc !== "all" ? pc : macNow())) ?? paired.macs[0]);
  const standing = down ? (
    <View style={[st.offline, { gap: space(1) }]}>
      <Text style={st.empty}>{line(paired!.status[down.pk] ?? "cancelled", down)}</Text>
      {onConnect ? <DialogButton title="Try again" variant="soft" onPress={() => onConnect(down)} /> : null}
    </View>
  ) : null;
  // Not yet in, and nothing failed this time (launch, a long time away, a cut): the big loader covers it all [D20]. Once
  // a sign-in fails, its retries show under the standing line instead, so the cover never flickers.
  const up = (s: Status | undefined) => s === undefined || coming(s) || s === "lost";
  const trying = !!paired && (pc !== "all" ? up(paired.status[pc]) : paired.macs.some((mac) => up(paired.status[mac.pk])));
  const failed = useRef(false);
  if (ready) failed.current = false;
  else if (!trying) failed.current = true;
  // Another computer's ask shows while this one's list comes or is down [D82].
  const asks = every.rows.some((row) => row.mac !== pc && shown(row) && needsYou(row));
  const front = useIsFocused();
  const cover = front && !ready && trying && !failed.current && !asks;
  // Back from another computer's session or settings: the computer shown is in front again, for New chat and Add project.
  useEffect(() => {
    if (front && pc !== "all") focus(pc);
  }, [front, pc]);
  useLayoutEffect(() => covering.set(cover), [cover]);
  useEffect(() => () => covering.set(false), []);
  const tall = useWindowDimensions().height;
  // A computer whose stream ended stays shown, its rows inert under how it stands, so nothing moves under the finger [D108 D124].
  // Rows of a computer no longer connected (shown till its next snapshot comes) are inert.
  const macOf = (row: Listed) => (pcs.some((each) => each.pk === row.mac) ? row.mac : undefined);
  // Each connected computer's queue lays its actions over its rows, and waits on its own rows, whichever are shown.
  const all = useSyncExternalStore(computers.subscribe, computers.get);
  // The drawer's names: two of one name get "2" [D166].
  const names = useNames(paired?.macs ?? []);
  const connectedSet = useMemo(() => new Set(pcs.map((each) => each.pk)), [pcs]);
  const connected = pcs.map((each) => each.pk).join();
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    const offs = pcs.flatMap((each) => [actionsOf(each.pk).queues.subscribe(redraw), forMac(each.pk).uncertain.subscribe(redraw)]);
    return () => offs.forEach((off) => off());
  }, [connected]);
  useEffect(() => pcs.forEach((each) => actionsOf(each.pk).caught(all[each.pk]?.rows)), [all, connected]);
  // By computer, then id: two computers can hold the same session id.
  const pending = new Map(pcs.map((each) => [each.pk, actionsOf(each.pk).queues.get()]));
  const everyRow = every.rows.map((row) => forMac(row.mac).moving.of(laidOver([row], pending.get(row.mac) ?? new Map())![0]!));
  const rows = pc === "all" ? everyRow : everyRow.filter((row) => row.mac === pc);
  const asked = useSyncExternalStore(deleting.subscribe, deleting.get);
  const words = asked && deleteAsk(asked.rows, asked.running);
  // What's folded, by the desktop's keys: "pinned", "projects", "none" and `project:<id>`.
  const [folded, setFolded] = useState<string[]>([]);
  const isOpen = (key: string) => !folded.includes(key);
  const toggle = (key: string) => (haptic.soft(), key === "archived" ? setDockOpen(!dockOpen) : setFolded(isOpen(key) ? [...folded, key] : folded.filter((each) => each !== key)));
  // The dock's fold, folded at first as the desktop's.
  const [dockOpen, setDockOpen] = useState(false);
  const settings = useSyncExternalStore(settingsAsk.subscribe, settingsAsk.get);
  // Settings is a page pushed on the stack, not a sheet [phone-polish D44].
  useEffect(() => {
    if (!settings) return;
    settingsAsk.set(null);
    navigation.dispatch(StackActions.push("settings", { at: settings.at, mac: settings.mac }));
  }, [settings]);
  const setSettings = settingsAsk.set;
  const [folders, setFolders] = useState(false);
  // Select: the rows picked (`mac:id`), Archive for them all at the foot; null, not selecting [phone-polish D31].
  const [picked, setPicked] = useState<Map<string, Listed> | null>(null);
  const pick = (row: Listed) => {
    haptic.select();
    const next = new Map(picked ?? []);
    const key = `${row.mac}:${row.id}`;
    if (next.has(key)) next.delete(key);
    else next.set(key, row);
    setPicked(next);
  };
  const undo = useSyncExternalStore(justArchived.subscribe, justArchived.get);
  const note = useSyncExternalStore(noted.subscribe, noted.get);
  const archivePicked = async () => {
    const rows = [...(picked?.values() ?? [])];
    setPicked(null);
    // Each computer's own, in turn: what is run goes to the one in front.
    for (const mac of new Set(rows.map((row) => row.mac))) await archiveRows(rows.filter((row) => row.mac === mac), mac);
  };
  // Delete for them all: one confirm each computer, in turn, since each signs its own [phone-polish D41].
  const deleteNext = useRef<Listed[]>([]);
  // The offset counts from under the see-through bar, which iOS insets the list by (not in the event's contentInset).
  const bar = useHeaderHeight();
  // At rest at the top the list flows from its top, so one losing a line (Connecting…) leaves no gap the line's
  // height above it; scrolled, the rows in sight hold [D124].
  const atTop = useRef(true);
  const [top, setTop] = useState(true);
  const deletePicked = (rows = [...(picked?.values() ?? [])]) => {
    setPicked(null);
    const mac = rows[0]?.mac;
    if (!mac) return;
    deleteNext.current = rows.filter((row) => row.mac !== mac);
    void askDelete(rows.filter((row) => row.mac === mac), mac);
  };
  const opensOf = (row: Listed): Opens => ({ fork: () => onFork(row), projectSettings: () => setSettings({ at: { page: "project", id: row.project! }, mac: row.mac }) });
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<{ q: string; hits: (Hit & { mac: string })[] }>({ q: "", hits: [] });
  const needle = query.trim();
  // Each computer shown is searched.
  const searching = pc === "all" ? pcs.map((each) => each.pk).join() : pc;
  useEffect(() => {
    if (!needle) return;
    let live = true;
    const asking = setTimeout(async () => {
      const pks = searching.split(",").filter(Boolean);
      const replies = await Promise.all(pks.map((pk) => linkOf(pk).ask({ op: "search", q: needle }).catch(() => null)));
      if (!live) return;
      setHits({ q: needle, hits: replies.flatMap((reply, i) => (reply?.ok ? (reply.hits as Hit[]).map((hit) => ({ ...hit, mac: pks[i]! })) : [])) });
    }, 200);
    return () => {
      live = false;
      clearTimeout(asking);
    };
  }, [needle, searching]);

  const navigation = useNavigation();
  // The bar's ⋯: what the list's foot held, as an iOS menu; the search, iOS's own bar under the large title.
  useLayoutEffect(() => {
    navigation.setOptions({
      headerSearchBarOptions: { placeholder: "Search sessions", autoCapitalize: "none", hideWhenScrolling: false, onChangeText: (e: { nativeEvent: { text: string } }) => setQuery(e.nativeEvent.text) },
    });
  }, [navigation]);

  // The View menu's: the order, and the projects (and chats without one) not shown [phone-polish D33].
  const v = useSyncExternalStore(view.subscribe, view.get);
  const hidden = new Set(v.hidden);
  const projectOf = new Map(every.projects.map((project) => [`${project.mac}:${project.id}`, project]));
  const inProject = (row: Listed) => Boolean(row.project && projectOf.has(`${row.mac}:${row.project}`));
  const seen = (row: Listed) => (inProject(row) ? !hidden.has(`${row.mac}:${row.project}`) : !v.hideChats);
  const sorted = (list: Listed[]) => list.filter(shown).filter(seen).sort((a, b) => (b.pinned ?? 0) - (a.pinned ?? 0) || (v.sort === "updated" ? byActivity(a, b) : byLastSend(a, b)));
  const live = sorted(rows);
  const archived = archivedOf(rows.filter((row) => !row.noteChat && !row.worker && !underWay(row)));
  // What needs you sits on top, out of its project or Recents; by sessions, what works sits dimmed at the foot, as the
  // desktop's [D79]. Each goes back to its place once its mark does.
  const needs = sorted(everyRow).filter(needsYou);
  const working = v.grouping === "sessions" ? live.filter((row) => row.mark === "working" && connectedSet.has(row.mac)) : [];
  const rest = live.filter((row) => !needsYou(row) && !working.includes(row));
  const chatsIn = (project: ListedProject, from = live) => from.filter((row) => row.project === project.id && row.mac === project.mac);
  // By projects, a pinned session sits in Pinned, out of its project and Chats; its project still counts it.
  const pinnedRows = v.grouping === "projects" ? rest.filter((row) => row.pinned) : [];
  const unpinnedRest = rest.filter((row) => !pinnedRows.includes(row));
  const homeless = unpinnedRest.filter((row) => !inProject(row));
  const everyProject = [...projects].filter((p) => !p.removing || chatsIn(p).length > 0).sort((a, b) => a.name.localeCompare(b.name));
  const byName = everyProject.filter((p) => !hidden.has(`${p.mac}:${p.id}`));
  // All computers: a project of the same name on another computer says which computer each is on.
  const onTwo = new Set(pc === "all" ? projects.filter((p) => projects.some((o) => o.name === p.name && o.mac !== p.mac)).map((p) => p.name) : []);
  const projectLines = (list: ListedProject[]) =>
    list.flatMap((project): Line[] => {
      const key = `project:${project.mac}:${project.id}`;
      const chats = chatsIn(project, unpinnedRest);
      const head: Line = { kind: "project", project, open: isOpen(key), dot: !isOpen(key) && attentionOf(chatsIn(project), null) };
      if (!isOpen(key)) return [head];
      return [head, ...(chats.length || chatsIn(project).length ? chats.map((row): Line => ({ kind: "row", row, indent: true })) : [{ kind: "empty", words: SIDEBAR_WORDS.noChats, indent: true, of: key } as const])];
    });
  const section = (key: string, title: string, data: Line[]): Section => ({ key, title, open: isOpen(key), data: isOpen(key) ? data : [] });
  const pinned = byName.filter((p) => p.pinned).sort((a, b) => b.pinned! - a.pinned!);
  const unpinned = byName.filter((p) => !p.pinned);

  // A search reaches archived sessions too, as the desktop's ⌘K does.
  const searched = rows.filter((row) => !row.noteChat && !row.worker).sort(byLastSend);
  const titled = searched.filter((row) => (row.title || "").toLowerCase().includes(needle.toLowerCase()));
  const snippets = new Map((hits.q === needle ? hits.hits : []).map((hit) => [`${hit.mac}:${hit.id}`, hit.snippet]));
  const found = [...titled, ...searched.filter((row) => snippets.has(`${row.mac}:${row.id}`) && !titled.includes(row))];

  useLayoutEffect(() => {
    navigation.setOptions({
      unstable_headerRightItems: () => [{ type: "button", label: "Settings", icon: barIcon("Settings"), onPress: () => (haptic.soft(), settingsAsk.set({})) }],
    });
  }, [navigation]);
  // The desktop's View menu as iOS's own, on the first section's row beside its +: organize, sort, and which projects
  // show [phone-polish D33, D44].
  const count = (key: string | null) => rows.filter((row) => shown(row) && (key === null ? !inProject(row) : `${row.mac}:${row.project}` === key)).length;
  const viewMenu = (
    <Host matchContents>
      {/* The desktop's View, the size and grey of the header's words and chevron [D51 D58]. */}
      <Menu label={<UIImage assetName="Desk/SettingsSlider" size={13} color={color.faintForeground} modifiers={[resizable(), aspectRatio({ contentMode: "fit" }), frame({ width: 13, height: 13 })]} />} modifiers={[accessibilityLabel("View")]}>
        <UISection title="Organize">
          <Toggle label="By projects" isOn={v.grouping === "projects"} onIsOnChange={() => (haptic.select(), setView({ grouping: "projects" }))} />
          <Toggle label="By sessions" isOn={v.grouping === "sessions"} onIsOnChange={() => (haptic.select(), setView({ grouping: "sessions" }))} />
        </UISection>
        <UISection title="Sort by">
          <Toggle label="Your last message" isOn={v.sort === "sent"} onIsOnChange={() => (haptic.select(), setView({ sort: "sent" }))} />
          <Toggle label="Last activity" isOn={v.sort === "updated"} onIsOnChange={() => (haptic.select(), setView({ sort: "updated" }))} />
        </UISection>
        <Menu label={<DeskLabel title="Show" icon="Eye" />}>
          {everyProject.map((p) => {
            const key = `${p.mac}:${p.id}`;
            const on = !v.hidden.includes(key);
            return <Toggle key={key} label={`${p.name} · ${count(key)}`} isOn={on} onIsOnChange={() => (haptic.select(), setView({ hidden: on ? [...v.hidden, key] : v.hidden.filter((each) => each !== key) }))} />;
          })}
          <Toggle label={`Chats without a project · ${count(null)}`} isOn={!v.hideChats} onIsOnChange={() => (haptic.select(), setView({ hideChats: !v.hideChats }))} />
          {v.hidden.length || v.hideChats ? <UIButton label="Show all" onPress={() => (haptic.select(), setView({ hidden: [], hideChats: false }))} /> : null}
        </Menu>
      </Menu>
    </Host>
  );

  const sections: Section[] = needle
    ? found.length ? [{ key: "found", title: "Sessions", open: true, data: found.map((row): Line => ({ kind: "row", row, indent: false, snippet: snippets.get(`${row.mac}:${row.id}`) })) }] : []
    : !ready && !rows.length && !needs.length
      ? []
      : [
          ...(needs.length ? [section("needs", `${SIDEBAR_WORDS.needsYou} · ${needs.length}`, needs.map((row): Line => ({ kind: "row", row, indent: false, badged: true, named: row.mac !== pc })))] : []),
          ...(v.grouping === "sessions"
            ? [
                // By sessions, as the desktop's: Pinned sessions, then Recents, each with its project's badge.
                ...(rest.some((row) => row.pinned) ? [section("pinnedSessions", SIDEBAR_WORDS.pinned, rest.filter((row) => row.pinned).sort((a, b) => b.pinned! - a.pinned!).map((row): Line => ({ kind: "row", row, indent: false, badged: true })))] : []),
                section("recents", "Recents", rest.some((row) => !row.pinned) || live.length > rest.length ? rest.filter((row) => !row.pinned).map((row): Line => ({ kind: "row", row, indent: false, badged: true })) : [{ kind: "empty", words: SIDEBAR_WORDS.noChatsYet, indent: false, of: "recents" }]),
                ...(working.length ? [section("working", `${SIDEBAR_WORDS.working} · ${working.length}`, working.map((row): Line => ({ kind: "row", row, indent: false, badged: true, dim: true })))] : []),
              ]
            : [
                ...(pinned.length || pinnedRows.length ? [section("pinned", SIDEBAR_WORDS.pinned, [...pinnedRows.map((row): Line => ({ kind: "row", row, indent: false, badged: true })), ...projectLines(pinned)])] : []),
                // Always there, for its +: with no project yet, says so.
                section("projects", SIDEBAR_WORDS.projects, byName.length ? projectLines(unpinned) : [{ kind: "empty", words: "No projects yet", indent: false, of: "projects" }]),
                ...(v.hideChats ? [] : [section("none", SIDEBAR_WORDS.chats, homeless.length ? homeless.map((row): Line => ({ kind: "row", row, indent: false })) : [{ kind: "empty", words: SIDEBAR_WORDS.noChatsYet, indent: false, of: "none" }])]),
              ]),
          // The desktop's Archived dock as the list's last section, folded at first: iOS keeps its search bar down there.
          ...(archived.length ? [{ key: "archived", title: `${SIDEBAR_WORDS.archived} · ${archived.length}`, open: dockOpen, data: dockOpen ? archived.map((row): Line => ({ kind: "row", row: row.lifecycle?.left ? { ...row, mark: "amber" } : row, indent: false, badged: true })) : [] }] : []),
        ];
  return (
    <>
    <SectionList
      style={st.page}
      // iOS's own indicator insets put the scroll bar about 330 in from the right edge here [D115], so ours.
      automaticallyAdjustsScrollIndicatorInsets={false}
      scrollIndicatorInsets={{ top: bar }}
      contentContainerStyle={st.list}
      contentInsetAdjustmentBehavior="automatic"
      onScroll={({ nativeEvent: e }) => {
        if (atTop.current !== e.contentOffset.y + bar < 1) setTop((atTop.current = !atTop.current));
      }}
      scrollEventThrottle={16}
      sections={sections}
      keyExtractor={(line) => (line.kind === "project" ? `p:${line.project.mac}:${line.project.id}` : line.kind === "row" ? `${line.row.mac}:${line.row.id}` : `e:${line.of}`)}
      stickySectionHeadersEnabled={false}
      // Rows coming in or moving above the first one in sight leave it where it is, under the finger [D124].
      maintainVisibleContentPosition={top ? undefined : { minIndexForVisible: 0 }}
      ItemSeparatorComponent={Hair}
      renderSectionHeader={({ section: { key, title, open } }) => (
        <View style={st.headRow}>
          <Pressable accessibilityRole="button" accessibilityLabel={title} accessibilityState={{ expanded: open }} disabled={key === "found"} onPress={() => toggle(key)} style={st.head}>
            <Text style={st.sectionTitle} numberOfLines={1}>{title}</Text>
            {key !== "found" && <Fold open={open} />}
          </Pressable>
          {key === (v.grouping === "projects" ? "projects" : sections.find((each) => each.key !== "needs")?.key) && viewMenu}
          {(key === "projects" || key === "none") && pcs.length > 0 && (
            <Pressable accessibilityRole="button" accessibilityLabel={key === "projects" ? "Add project" : "New chat"} hitSlop={(touch - space(5)) / 2} onPress={() => (haptic.light(), key === "projects" ? setFolders(true) : onChat())} style={({ pressed }) => [st.action, pressed && st.pressed]}>
              {key === "projects" ? <Plus width={18} height={18} color={color.mutedForeground} /> : <ComposeEditSquare width={17} height={17} color={color.mutedForeground} />}
            </Pressable>
          )}
        </View>
      )}
      ListHeaderComponent={
        <>
          {/* Rows of a lost stream stay but are inert: say why, under the title. */}
          {!ready && (rows.length || needs.length) ? (standing ?? <View style={st.offline}><Connecting words={CONNECTION_WORDS.connecting} /></View>) : null}
        </>
      }
      renderItem={({ item }) =>
        item.kind === "project" ? (
          <ProjectRow project={item.project} computer={onTwo.has(item.project.name) ? (names[item.project.mac] ?? all[item.project.mac]?.name) : undefined} open={item.open} dot={item.dot} onToggle={() => toggle(`project:${item.project.mac}:${item.project.id}`)} onNew={() => onNew(item.project)} menu={connectedSet.has(item.project.mac) ? projectChoices(item.project, chatsIn(item.project), item.project.mac, { chat: () => onNew(item.project), settings: () => setSettings({ at: { page: "project", id: item.project.id }, mac: item.project.mac }) }) : undefined} />
        ) : item.kind === "row" ? (
          <View style={item.dim && { opacity: opacity.rowDisabled }}>
          <SessionRow
            row={item.row}
            indent={item.indent}
            badged={item.badged}
            project={item.row.project ? projectOf.get(`${item.row.mac}:${item.row.project}`) : undefined}
            // By the computers kept, not those connected: a sign-in doesn't grow every row [D124].
            computer={Object.keys(all).length > 1 ? (names[item.row.mac] ?? all[item.row.mac]?.name) : undefined}
            named={item.named}
            mac={macOf(item.row)}
            snippet={item.snippet}
            onOpen={onOpen}
            opens={opensOf(item.row)}
            picking={picked ? { on: picked.has(`${item.row.mac}:${item.row.id}`), toggle: () => pick(item.row) } : undefined}
            onSelect={() => setPicked(new Map([[`${item.row.mac}:${item.row.id}`, item.row]]))}
          />
          </View>
        ) : (
          <Text style={[st.empty, item.indent && st.indent, !item.indent && { color: color.quietForeground }]}>{item.words}</Text>
        )
      }
      // Nothing to show yet: the loader fills where the rows will come, as the launch screen left it.
      ListEmptyComponent={needle ? <Text style={st.empty}>{`No sessions match “${needle}”`}</Text> : <View style={[{ height: tall * 0.6 }, down && st.trouble]}>{down ? <Trouble title={line(paired!.status[down.pk] ?? "cancelled", down)}>{onConnect ? <DialogButton title="Try again" size="lg" onPress={() => onConnect(down)} /> : null}</Trouble> : <Loader words={CONNECTION_WORDS.connecting} />}</View>}
      // Room for the floating New chat.
      ListFooterComponent={<View style={{ height: 96 }} />}
    />
    {notesOpen ? <Notes key={macNow()} id="@home" onClose={() => notesAsk.set(false)} onOpen={(id, title) => {openThread(id); navigation.dispatch(StackActions.push("thread", {id, title}));}} /> : null}
    {folders && <Folders onClose={() => setFolders(false)} onStart={(project) => (setFolders(false), onNew({ ...project, mac: macNow() }))} />}
    {/* New chat floats over the list, as iOS's own apps put their main action; its menu lists the projects. */}
    {picked ? (
      // Selecting: Done, how many, and Archive for them all, where New chat floats.
      <SafeAreaView edges={{ bottom: "maximum" }} pointerEvents="box-none" style={st.bottomBar}>
        <Glass style={st.bar}>
          <Pressable accessibilityRole="button" onPress={() => (haptic.soft(), setPicked(null))} hitSlop={8}>
            <Text style={st.barAction}>Done</Text>
          </Pressable>
          <Text style={st.barText}>{picked.size ? `${plural(picked.size, "session", "sessions")} selected` : "Select sessions"}</Text>
          <View style={st.barEnd}>
            <Pressable accessibilityRole="button" accessibilityState={{ disabled: !picked.size }} disabled={!picked.size} onPress={() => (haptic.rigid(), deletePicked())} hitSlop={8}>
              <Text style={[st.barAction, { color: color.destructive }, !picked.size && { color: color.faintForeground }]}>Delete</Text>
            </Pressable>
            <Pressable accessibilityRole="button" accessibilityState={{ disabled: !picked.size }} disabled={!picked.size} onPress={() => void archivePicked()} hitSlop={8}>
              <Text style={[st.barAction, !picked.size && { color: color.faintForeground }]}>Archive</Text>
            </Pressable>
          </View>
        </Glass>
      </SafeAreaView>
    ) : undo ? (
      // Just archived: Undo a few seconds, as the desktop's toast.
      <SafeAreaView edges={{ bottom: "maximum" }} pointerEvents="box-none" style={st.bottomBar}>
        <Glass style={st.bar}>
          <Text style={[st.barText, { textAlign: "left" }]} numberOfLines={1}>{undo.rows.length === 1 ? `Archived “${undo.rows[0]!.title || SIDEBAR_WORDS.untitled}”` : `Archived ${plural(undo.rows.length, "session", "sessions")}`}</Text>
          <Pressable accessibilityRole="button" onPress={undoArchive} hitSlop={8}>
            <Text style={st.barAction}>Undo</Text>
          </Pressable>
        </Glass>
      </SafeAreaView>
    ) : note ? (
      // A change put back, with why, in the same place [D98].
      <SafeAreaView edges={{ bottom: "maximum" }} pointerEvents="box-none" style={st.bottomBar}>
        <Glass style={st.bar}>
          <Text style={[st.barText, { textAlign: "left" }]} numberOfLines={2}>{note}</Text>
        </Glass>
      </SafeAreaView>
    ) : byName.length > 0 && !needle && (
      <SafeAreaView edges={{ bottom: "maximum" }} pointerEvents="box-none" style={st.float}>
        <Host matchContents>
          {/* The new-chat page, in the project last worked in; another, or none, is picked there [D47]. */}
          <UIButton onPress={() => (haptic.light(), onNew(lastProject(rows, byName) ?? byName[0]!))} modifiers={[buttonStyle("glass"), controlSize("large")]}>
            <DeskLabel title="New chat" icon="ComposeEditSquare" />
          </UIButton>
        </Host>
      </SafeAreaView>
    )}
    {asked && words && asked.mac === macNow() && (
      <Confirm
        mac={asked.mac}
        title={words.title}
        body={words.description}
        confirm={words.confirm}
        destructive
        // One: the session itself as the row, its title over its project [D166].
        shown={asked.rows.length === 1 ? undefined : asked.rows.map((row) => row.title || SIDEBAR_WORDS.untitled).join(", ")}
        rows={asked.rows.length === 1 ? asked.rows.map((row) => ({ Icon: Chat, title: row.title || SIDEBAR_WORDS.untitled, line: row.project ? projectOf.get(`${asked.mac}:${row.project}`)?.name : undefined })) : undefined}
        args={asked.rows.map((row) => ["delete", row.id, "--branch", "keep"])}
        onDone={(reply, at = 0) => {
          deleting.set(null);
          // Cancelled, the other computers' are left too; a failed one's Retry goes on with the rest.
          const next = (went: boolean) => (went ? deletePicked(deleteNext.current) : (deleteNext.current = []));
          if (reply && !reply.ok) return deleteFailedAlert(asked.rows.slice(at), reply, asked.mac, next);
          next(!!reply);
        }}
      />
    )}
    </>
  );
}

// Rows a hair apart, as the desktop's NavList.
const Hair = () => <View style={{ height: 1 }} />;

/** The project of the session last written to, as the desktop's Home opens in the project last used. */
const lastProject = (rows: readonly Listed[], projects: readonly ListedProject[]) => {
  const last = rows.filter((row) => row.project && !row.archived).sort((a, b) => b.sent - a.sent)[0];
  return last && projects.find((each) => each.id === last.project && each.mac === last.mac);
};
