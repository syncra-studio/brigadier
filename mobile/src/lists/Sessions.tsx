import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore } from "react";
import { SectionList, type SectionListProps, Text, useWindowDimensions, View } from "react-native";
import Reanimated, { runOnJS, useAnimatedScrollHandler, useSharedValue } from "react-native-reanimated";
import { useHeaderHeight } from "@react-navigation/elements";
import { useDrawerStatus } from "@react-navigation/drawer";
import { StackActions, useIsFocused, useNavigation } from "@react-navigation/native";
import { begun, listedIn, needsYou } from "../../../app/shared/rows";
import { answering } from "../../../app/shared/cards-state";
import { closed, deleteAsk, laidOver } from "../../../app/shared/session/actions";
import { answeredRow, standsAt } from "../../../app/shared/sidebar";
import { FIRST_SPACE } from "../../../app/shared/spaces";
import { store } from "../../../app/shared/store";
import { CONNECTION_WORDS, SIDEBAR_WORDS } from "../../../app/shared/words";
import { Chat } from "../../../app/ui/src/icons";
import Link, { type Mac } from "../../modules/link";
import { DialogButton } from "../Button";
import { Confirm } from "../act/Confirm";
import { forMac } from "../compose/state";
import { barIcon } from "../desk";
import { haptic } from "../haptics";
import { focus, macNow, quiet, quietOn } from "../link";
import { Connecting, covering, Loader } from "../Loader";
import { computers, type Listed, type ListedProject, type ListedSpace, openThread, showing, shown, useSessions } from "../mac/mac";
import { type Status, useNames, useStanding } from "../macs/Macs";
import { Trouble } from "../pair/PairCard";
import type { At as SettingsAt } from "../settings/Settings";
import { Notes } from "../sheets/Notes";
import { starts } from "../start/starting";
import { color, opacity, space, touch } from "../theme";
import { actionsOf, archived, archiveFilter, archiveRows, askDelete, deleteRows, deleting, goneNow, labelsInUse, projectChoices, pruneGone, restoreRows } from "./actions";
import { useBegin } from "./begin";
import { Folders } from "./Folders";
import { activeSpace, SpaceGroundPager } from "./ground";
import { buildSlides, buildSlideSections, type Group, type LayoutParams, type Line, lineKey, type Section } from "./layout";
import { LiveEnd, liveIcon, PullRow, pullsChoices, QuietRow, useLiveReads } from "./LiveFolders";
import { ArchiveMenu, cardAnswered, ChatsGroupRow, FoldCell, FolderRow, liveOf, MoreRow, NewChatLine, onLive, openLiveTurn, ProjectRow, SectionHeader, SessionRow, SpaceDivider, st } from "./rows";
import { ListActionBar, SpaceDock, SpaceWelcomeCard } from "./SpaceMark";
import { assignProjectSpace, SpaceSheet } from "./SpaceSheet";
import { SearchTrouble, useSearch } from "./search";
import { standingOf } from "./standing";
import { editFolder, editSpace, folderChoices, foldLive, foldProject, hideLive, openLive, projectSpaceChoices, reaches, spaceSheetAsk } from "./spaces";

export function reconcileShowing(macs: readonly { pk: string }[]) {
  const pick = showing.get();
  if (pick !== "all" && !macs.some((mac) => mac.pk === pick)) showing.set("all");
}

/** Notes, or one favorite note in its project's. */
export const notesAsk = store<boolean | { project: string; note: string }>(false);
export const settingsAsk = store<{ at?: SettingsAt; mac?: string } | null>(null);

// Let Undo extend the scroll range above New chat without changing any row's position.
function SlideList(props: SectionListProps<Line, Section>) {
  const list = useRef<SectionList<Line, Section>>(null);
  const offset = useRef(0);
  const undo = useSyncExternalStore(archived.subscribe, () => !!archived.get());
  const top = undo && props.sections[0]?.data[0]?.kind === "newchat" ? touch + space(4) : 0;
  useLayoutEffect(() => {
    if (offset.current < (top ? touch : 0)) list.current?.getScrollResponder()?.scrollTo({ y: -top, animated: true });
  }, [top]);
  return <SectionList {...props} ref={list} contentInset={{ top }} onScroll={(event) => { offset.current = event.nativeEvent.contentOffset.y; }} />;
}

export function Sessions({ onOpen, onFork, onNew, onChat, paired, onConnect }: { onOpen: (row: Listed) => void; onFork: (row: Listed) => void; onNew: (project: ListedProject) => void; onChat: () => void; paired?: { macs: Mac[]; status: Record<string, Status> }; onConnect?: (mac: Mac) => void }) {
  const notesOpen = useSyncExternalStore(notesAsk.subscribe, notesAsk.get);
  const pc = useSyncExternalStore(showing.subscribe, showing.get);
  const spaceKey = useSyncExternalStore(activeSpace.subscribe, activeSpace.get);
  const spaceReq = useSyncExternalStore(spaceSheetAsk.subscribe, spaceSheetAsk.get);
  const all = useSyncExternalStore(computers.subscribe, computers.get);
  const { projects, spaces, folders: spaceFolders, pullPrefs, ready, pcs, rows: saved } = useSessions(pc, all);
  const every = useSessions("all", all);
  const line = useStanding();
  const { trying, down } = standingOf(paired, pc);
  const standing = down ? (
    <View style={[st.offline, { gap: space(1) }]}>
      <Text style={st.empty}>{line(paired!.status[down.pk] ?? "cancelled", down)}</Text>
      {onConnect ? <DialogButton title="Try again" variant="soft" onPress={() => onConnect(down)} /> : null}
    </View>
  ) : null;
  const failed = useRef(new Map<string, boolean>());
  if (ready) failed.current.set(pc, false);
  else if (!trying) failed.current.set(pc, true);
  const connectedSet = useMemo(() => new Set(pcs.map((each) => each.pk)), [pcs]);
  const asks = pc !== "all" && every.rows.some((row) => row.mac !== pc && connectedSet.has(row.mac) && shown(row) && !row.scheduling && needsYou(row));
  const front = useIsFocused();
  const drawerOpen = useDrawerStatus() === "open";
  const [coverTimedOut, setCoverTimedOut] = useState(false);
  useEffect(() => {
    if (ready) return void setCoverTimedOut(false);
    const t = setTimeout(() => setCoverTimedOut(true), 2500);
    return () => clearTimeout(t);
  }, [ready, pc]);
  // Saved lists show at once, never under the cover.
  const cover = front && !drawerOpen && !ready && trying && !failed.current.get(pc) && !asks && !coverTimedOut && !saved.length && !projects.length;
  const hushed = useSyncExternalStore(quiet.subscribe, () => (pc === "all" ? Object.keys(computers.get()).some(quietOn) : quietOn(pc)));
  useEffect(() => {
    if (front && pc !== "all") focus(pc);
  }, [front, pc]);
  useLayoutEffect(() => covering.set(cover), [cover]);
  useEffect(() => () => covering.set(false), []);

  const { width, height: tall } = useWindowDimensions();
  const macOf = useCallback((row: Listed) => (connectedSet.has(row.mac) ? row.mac : undefined), [connectedSet]);
  const names = useNames(paired?.macs ?? []);
  const connected = pcs.map((each) => each.pk).join();
  const [overlayRev, redraw] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    const offs = pcs.flatMap((each) => [actionsOf(each.pk).queues.subscribe(redraw), forMac(each.pk).uncertain.subscribe(redraw)]);
    offs.push(starts.subscribe(redraw), goneNow.subscribe(redraw), answering.subscribe(redraw));
    return () => offs.forEach((off) => off());
  }, [connected]);
  useEffect(() => pcs.forEach((each) => (actionsOf(each.pk).caught(all[each.pk]?.rows), pruneGone(each.pk, all[each.pk]?.rows))), [all, connected]);

  const openTurn = useSyncExternalStore(onLive, openLiveTurn);
  const everyRow = useMemo(() => {
    const byMac = new Map<string, Listed[]>();
    for (const row of every.rows) {
      let arr = byMac.get(row.mac);
      if (!arr) (arr = [], byMac.set(row.mac, arr));
      arr.push(row);
    }
    const out: Listed[] = [];
    for (const [pk, list] of byMac) {
      const pending = actionsOf(pk).queues.get();
      const laid = laidOver(list, pending) ?? list;
      const { moving } = forMac(pk);
      const gone = goneNow.get();
      for (const row of laid) {
        if (gone.has(`${pk}:${row.id}`)) continue; // Deleting: gone from the list at once, as Rust's row will be [D35].
        // A chat just started works from its first row, before its message is in Rust's log.
        const start = starts.get().get(row.id);
        // The open chat stands where its icon says, as its thread knows it before its Mac's row does.
        out.push(standsAt(answeredRow(moving.of(start && !start.error && !begun(row) ? { ...row, mark: "working" } : row), cardAnswered), liveOf(row)));
      }
    }
    return out;
  }, [every.rows, overlayRev, openTurn]);
  const rows = useMemo(() => (pc === "all" ? everyRow : everyRow.filter((row) => row.mac === pc)), [everyRow, pc]);
  const labelsByMac = useMemo(() => new Map(pcs.map((each) => [each.pk, labelsInUse(each.pk)])), [all, connected]);
  const asked = useSyncExternalStore(deleting.subscribe, deleting.get);
  const words = asked && deleteAsk(asked.rows, asked.running);

  const [expandedGroups, setExpandedGroups] = useState<string[]>([]);
  const [dockOpen, setDockOpen] = useState(false);
  const archive = useSyncExternalStore(archiveFilter.subscribe, archiveFilter.get);
  const liveOpen = useSyncExternalStore(openLive.subscribe, openLive.get);

  const navigation = useNavigation();
  const settings = useSyncExternalStore(settingsAsk.subscribe, settingsAsk.get);
  useEffect(() => {
    if (!settings) return;
    settingsAsk.set(null);
    navigation.dispatch(StackActions.push("settings", { at: settings.at, mac: settings.mac }));
  }, [settings]);
  const setSettings = settingsAsk.set;

  const [addProjectSpace, setAddProjectSpace] = useState<ListedSpace | null | undefined>(undefined);
  const [picked, setPicked] = useState<Map<string, Listed> | null>(null);
  useEffect(() => setPicked(null), [pc]);
  const pick = useCallback((row: Listed) => {
    haptic.select();
    setPicked((prev) => {
      const next = new Map(prev ?? []);
      const key = `${row.mac}:${row.id}`;
      if (next.has(key)) next.delete(key);
      else next.set(key, row);
      return next;
    });
  }, []);
  const first = picked?.values().next().value;
  const pickedClosed = first && closed(first);
  const archivePicked = () => {
    setPicked(null);
    (pickedClosed ? restoreRows : archiveRows)([...(picked?.values() ?? [])]);
  };
  const deleteNext = useRef<Listed[]>([]);
  const sent = useRef<Promise<unknown>>(Promise.resolve()); // The delete the next Mac's confirm waits for.
  const bar = useHeaderHeight();
  const deletePicked = (rows = [...(picked?.values() ?? [])]) => {
    setPicked(null);
    const mac = rows[0]?.mac;
    if (!mac) return;
    deleteNext.current = rows.filter((row) => row.mac !== mac);
    void askDelete(rows.filter((row) => row.mac === mac), mac);
  };
  const projectSettings = useCallback((row: Listed) => setSettings({ at: { page: "project", id: row.project! }, mac: row.mac }), []);

  const [query, setQuery] = useState("");
  const needle = query.trim();
  // The picked computer, or every paired one: one that isn't connected says so.
  const inView = pc === "all" ? [...new Set([...(paired?.macs ?? []).map((mac) => mac.pk), ...connectedSet])] : [pc];
  const search = useSearch(needle, inView, connectedSet);
  const { hits } = search;

  // Selecting, the bar takes Search's place, unless the pick began in Search: iOS can't drop an open one cleanly.
  const searchOpen = useRef(false);
  const selecting = picked !== null;
  const bare = useMemo(() => selecting && !searchOpen.current, [selecting]);
  useLayoutEffect(() => {
    navigation.setOptions({
      headerSearchBarOptions: bare ? undefined : { placeholder: "Search chats", autoCapitalize: "none", hideWhenScrolling: false, onFocus: () => (searchOpen.current = true), onCancelButtonPress: () => (searchOpen.current = false), onChangeText: (e: { nativeEvent: { text: string } }) => setQuery(e.nativeEvent.text) },
      unstable_headerRightItems: () => [{ type: "button", label: "Settings", icon: barIcon("Settings"), onPress: () => (haptic.soft(), settingsAsk.set({})) }],
    });
  }, [navigation, bare]);

  const layoutParams: LayoutParams = useMemo(() => ({
    pc, activeKey: spaceKey, everyRows: everyRow, rows, projects, everyProjects: every.projects, spaces, folders: spaceFolders,
    connectedSet, openLive: liveOpen, expandedGroups, dockOpen, archive, needle, hits, ready,
  }), [pc, spaceKey, everyRow, rows, projects, every.projects, spaces, spaceFolders, connectedSet, liveOpen, expandedGroups, dockOpen, archive, needle, hits, ready]);

  const meta = useMemo(() => buildSlides(layoutParams), [layoutParams]);
  const { projectOf, onTwo, slides, activeIndex, currentKey, selectedSpace, spaceList } = meta;
  // A space gone (or another computer picked), the slide shown is the first: kept, so the next new chat goes there.
  useEffect(() => {
    if (currentKey && currentKey !== spaceKey) activeSpace.set(currentKey);
  }, [currentKey, spaceKey]);
  const live = useLiveReads(currentKey, selectedSpace, front, { macs: connectedSet, rows, projects, folders: spaceFolders, pullPrefs, spaceKeyOfRow: meta.spaceKeyOfRow, spaceKeyOfProject: meta.spaceKeyOfProject });

  // UI-thread 120fps pager: ZERO React re-renders while swiping (drives SpaceGroundPager & SpaceDock sliding pill directly).
  const pagerRef = useRef<any>(null);
  const progress = useSharedValue(activeIndex);
  const lastCrossed = useSharedValue(activeIndex);
  const targetSlide = useSharedValue(-1);

  const slidesRef = useRef(slides);
  slidesRef.current = slides;

  const fireTick = useCallback(() => haptic.select(), []);
  const commitSlide = useCallback((idx: number) => {
    const target = slidesRef.current[idx];
    if (target && activeSpace.get() !== target.key) activeSpace.set(target.key);
  }, []);

  // Capture the count on the UI thread, leaving the slides and their rows in React.
  const lastSlide = slides.length - 1;
  const scrollHandler = useAnimatedScrollHandler({
    onBeginDrag: () => { targetSlide.value = -1; },
    onScroll: (e) => {
      if (width <= 0) return;
      const p = e.contentOffset.x / width;
      progress.value = p;
      if (targetSlide.value >= 0) { if (Math.abs(p - targetSlide.value) < 0.02) targetSlide.value = -1; return; }
      const nearest = Math.max(0, Math.min(lastSlide, Math.round(p)));
      if (nearest !== lastCrossed.value) { lastCrossed.value = nearest; runOnJS(fireTick)(); }
    },
    onMomentumEnd: (e) => {
      targetSlide.value = -1;
      if (width <= 0) return;
      const idx = Math.max(0, Math.min(lastSlide, Math.round(e.contentOffset.x / width)));
      lastCrossed.value = idx;
      runOnJS(commitSlide)(idx);
    },
    onEndDrag: (e) => {
      if (width <= 0 || Math.abs(e.velocity?.x ?? 0) > 0.1) return;
      targetSlide.value = -1;
      const idx = Math.max(0, Math.min(lastSlide, Math.round(e.contentOffset.x / width)));
      lastCrossed.value = idx;
      runOnJS(commitSlide)(idx);
    },
  });

  // Search unmounts the pager, and a computer not read yet has no spaces to page: one list then, which says so. Give each mount its starting offset, then leave swipes alone.
  const searching = Boolean(needle) || !slides.length;
  const initialOffset = useMemo(() => ({ x: activeIndex * width, y: 0 }), [searching, width]);
  useLayoutEffect(() => {
    if (searching || width <= 0) return;
    targetSlide.value = -1;
    progress.value = activeIndex;
    lastCrossed.value = activeIndex;
  }, [searching, width]);

  // Smoothly scroll when activeSpace changes externally (e.g. creating or deleting a Space)
  useEffect(() => {
    if (needle || width <= 0) return;
    if (targetSlide.value !== activeIndex && Math.round(progress.value) !== activeIndex) {
      targetSlide.value = activeIndex;
      lastCrossed.value = activeIndex;
      pagerRef.current?.scrollTo({ x: activeIndex * width, animated: true });
    }
  }, [activeIndex, width, needle, progress, lastCrossed, targetSlide]);

  const goToSlide = useCallback((key: string) => {
    const idx = slides.findIndex((s) => s.key === key);
    if (idx < 0) return;
    targetSlide.value = idx;
    lastCrossed.value = idx;
    activeSpace.set(key);
    pagerRef.current?.scrollTo({ x: idx * width, animated: true });
  }, [slides, width, lastCrossed, targetSlide]);

  const { startNewInSpace, startChatIn, addProjectTo } = useBegin({ meta, rows, pcs, connectedSet, onNew, onChat, onAddProject: setAddProjectSpace });

  const countsForSpace = useCallback((sp: ListedSpace) => {
    const key = `${sp.mac}:${sp.id}`;
    return {
      projects: projects.filter((p) => meta.spaceKeyOfProject(p) === key).length,
      chats: rows.filter((r) => shown(r) && !r.project && listedIn("space", r) && meta.spaceKeyOfRow(r) === key).length,
    };
  }, [projects, rows, meta]);

  const projectLine = (project: ListedProject, laid: Group) => (
    <ProjectRow
      project={project} count={laid.rows.length} open={laid.open} rows={laid.rows}
      computer={onTwo.has(project.name) ? (names[project.mac] ?? all[project.mac]?.name) : undefined}
      onToggle={() => void foldProject(project, laid.open)}
      onNew={() => onNew(project)}
      menu={connectedSet.has(project.mac) ? [
        ...projectChoices(project, laid.rows, project.mac, { chat: () => onNew(project), settings: () => setSettings({ at: { page: "project", id: project.id }, mac: project.mac }) }),
        ...projectSpaceChoices(project, spaceList),
      ] : undefined}
    />
  );

  const renderSlideList = (slideKey: string, slideSpace: ListedSpace | null) => {
    const { sections, isEmptySpace } = buildSlideSections(slideKey, meta, layoutParams, live);
    return (
      <SlideList
        style={[st.page, { width }]}
        contentInsetAdjustmentBehavior="never"
        automaticallyAdjustContentInsets={false}
        contentContainerStyle={[st.list, { paddingTop: bar + space(1), paddingBottom: 156 }]}
        sections={sections}
        keyExtractor={lineKey}
        stickySectionHeadersEnabled={false}
        CellRendererComponent={FoldCell}
        initialNumToRender={16}
        windowSize={7}
        maxToRenderPerBatch={10}
        keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps="handled"
        renderSectionHeader={({ section: { title, open, noFold, archive } }: { section: Section }) =>
          title ? <SectionHeader title={title} open={open} noFold={noFold} trailing={archive && <ArchiveMenu of={archive} onSelect={(rows) => (haptic.select(), setPicked(new Map(rows.map((row) => [`${row.mac}:${row.id}`, row]))))} />} onToggle={() => (haptic.soft(), setDockOpen(!dockOpen))} /> : null
        }
        ListFooterComponent={needle && search.waiting ? <Text style={st.empty}>Searching…</Text> : undefined}
        ListHeaderComponent={needle ? <SearchTrouble search={search} name={(pk) => (inView.length > 1 ? (names[pk] ?? all[pk]?.name) : undefined)} trying={(pk) => standingOf(paired, pk).trying} /> : !ready && (rows.length > 0 || sections.some((s) => s.key === "needs")) ? (standing ?? (hushed ? undefined : <View style={st.offline}><Connecting words={CONNECTION_WORDS.connecting} /></View>)) : undefined}
        renderItem={({ item }) =>
          item.kind === "newchat" ? (
            <NewChatLine
              onNewChat={() => startChatIn(item.space)}
              onAddProject={() => addProjectTo(item.space)}
            />
          ) : item.kind === "divider" ? (
            <SpaceDivider />
          ) : item.kind === "group" ? (
            item.laid.project ? projectLine(item.laid.project, item.laid) : (
              <ChatsGroupRow open={item.laid.open} count={item.laid.rows.length} rows={item.laid.rows} onToggle={() => void editSpace(item.space.mac, item.space.id, { folded: item.laid.open })} onNew={() => startChatIn(item.space)} />
            )
          ) : item.kind === "folder" ? (
            <FolderRow
              name={item.folder.name} open={item.open} count={item.count} indent={item.indent} pinned={Boolean(item.folder.pinned)}
              onToggle={() => (item.folder.live ? foldLive(`${item.folder.mac}:${item.folder.id}`, !item.open) : void editFolder(item.folder.mac, item.folder.id, { open: !item.open }))}
              icon={item.folder.live ? liveIcon(item.folder.live.kind) : undefined}
              end={<LiveEnd mark={item.open ? null : item.mark} rows={item.open ? undefined : item.rows} />}
              menu={connectedSet.has(item.folder.mac) ? [...(item.pulls ? pullsChoices(item.pulls, pullPrefs, live.pulls(item.pulls).again) : []), ...folderChoices(item.folder)] : undefined}
            />
          ) : item.kind === "auto" ? (
            <FolderRow
              name={item.name} open={item.open} count={item.count} icon={liveIcon(item.live)}
              end={<LiveEnd mark={item.open ? null : item.mark} />}
              onToggle={() => foldLive(item.key, !item.open)}
              menu={reaches(item.space) ? [...(item.pulls ? pullsChoices(item.pulls, pullPrefs, live.pulls(item.pulls).again) : []), { label: "Hide folder", icon: "EyeOff", cut: Boolean(item.pulls), run: () => void hideLive(item.space, item.live, true) }] : undefined}
            />
          ) : item.kind === "pull" ? (
            <PullRow pull={item.pull} indent={item.indent} live={connectedSet.has(item.pull.at.mac)} />
          ) : item.kind === "quiet" ? (
            <QuietRow words={item.words} indent={item.indent} press={item.press} />
          ) : item.kind === "more" ? (
            <MoreRow count={item.count} onPress={() => setExpandedGroups((prev) => [...prev, item.groupKey])} />
          ) : (
            <View style={item.dim && { opacity: opacity.rowDisabled }}>
              <SessionRow
                row={item.row}
                indent={item.indent}
                badged={item.badged}
                project={item.row.project ? projectOf.get(`${item.row.mac}:${item.row.project}`) : undefined}
                computer={Object.keys(all).length > 1 ? (names[item.row.mac] ?? all[item.row.mac]?.name) : undefined}
                named={item.named}
                mac={macOf(item.row)}
                labels={labelsByMac.get(item.row.mac)}
                spaces={spaceList} folders={spaceFolders}
                snippet={item.snippet}
                onOpen={onOpen}
                onFork={onFork} projectSettings={projectSettings}
                picked={picked?.has(`${item.row.mac}:${item.row.id}`)}
                pickedClosed={pickedClosed} pick={pick}
              />
            </View>
          )
        }
        ListEmptyComponent={
          cover ? undefined : needle ? (
            search.settled ? <Text style={st.empty}>{`Nothing matches “${needle}”.`}</Text> : undefined
          ) : isEmptySpace && slideSpace ? (
            <SpaceWelcomeCard space={slideSpace} onNewChat={() => startNewInSpace(slideSpace)} onAddProject={() => addProjectTo(slideSpace)} />
          ) : (
            <View style={[{ height: tall * 0.6 }, down && st.trouble]}>
              {down ? <Trouble title={line(paired!.status[down.pk] ?? "cancelled", down)}>{onConnect ? <DialogButton title="Try again" size="lg" onPress={() => onConnect(down)} /> : null}</Trouble> : <Loader words={CONNECTION_WORDS.connecting} transparent />}
            </View>
          )
        }
      />
    );
  };

  const dockSpaces = useMemo(() => slides.map((s) => ({ key: s.key, space: s.space, attention: s.attention })), [slides]);
  const primaryMac = selectedSpace?.mac ?? pcs[0]?.pk ?? paired?.macs[0]?.pk;

  return (
    <View style={{ flex: 1, backgroundColor: color.ground }}>
      <SpaceGroundPager slides={spaceList.length ? spaceList : [{ ...FIRST_SPACE, mac: "" }]} progress={progress} />
      {searching ? (
        renderSlideList(currentKey, selectedSpace)
      ) : (
        <Reanimated.ScrollView
          ref={pagerRef}
          contentOffset={initialOffset}
          horizontal
          pagingEnabled
          directionalLockEnabled
          decelerationRate="fast"
          showsHorizontalScrollIndicator={false}
          scrollEventThrottle={16}
          onScroll={scrollHandler}
          style={{ flex: 1 }}
        >
          {slides.map((slide) => (
            <View key={slide.key} style={{ width, flex: 1 }}>
              {renderSlideList(slide.key, slide.space)}
            </View>
          ))}
        </Reanimated.ScrollView>
      )}
      {picked ? (
        <ListActionBar
          pickedCount={picked.size} archived={pickedClosed} low={bare}
          onDone={() => setPicked(null)}
          onArchive={[...picked.values()].some((row) => row.archived || !closed(row)) ? archivePicked : undefined} // What a failed delete left has no Unarchive.
          onDelete={() => deletePicked()}
        />
      ) : !needle ? (
        <SpaceDock
          active={currentKey}
          progress={progress}
          spaces={dockSpaces}
          onPick={goToSlide}
          onLongPressSpace={(key) => {
            const target = slides.find((s) => s.key === key)?.space;
            if (target && reaches(target)) spaceSheetAsk.set({ mode: "menu", space: target });
          }}
          onAddSpace={primaryMac && connectedSet.has(primaryMac) ? () => spaceSheetAsk.set({ mode: "create", mac: primaryMac }) : undefined}
          onCompose={pcs.length > 0 ? () => startNewInSpace(selectedSpace) : undefined}
        />
      ) : null}
      {asked && words && asked.mac === macNow() ? (
        <Confirm
          mac={asked.mac}
          title={words.title}
          body={words.description}
          confirm={words.confirm}
          destructive
          shown={asked.rows.length === 1 ? undefined : asked.rows.map((row) => row.title || SIDEBAR_WORDS.untitled).join(", ")}
          rows={asked.rows.length === 1 ? asked.rows.map((row) => ({ Icon: Chat, title: row.title || SIDEBAR_WORDS.untitled, line: row.project ? projectOf.get(`${asked.mac}:${row.project}`)?.name : undefined })) : undefined}
          onConfirm={() => (sent.current = deleteRows(asked.rows, asked.mac))}
          onDone={(reply) => {
            deleting.set(null);
            reply ? void sent.current.then(deletePicked.bind(null, deleteNext.current)) : (deleteNext.current = []);
          }}
        />
      ) : null}
      {addProjectSpace !== undefined ? (
        <Folders
          onClose={() => setAddProjectSpace(undefined)}
          onAdded={(projId) => {
            if (addProjectSpace) void assignProjectSpace(addProjectSpace.mac, projId, addProjectSpace.id);
          }}
          onStart={(project) => {
            setAddProjectSpace(undefined);
            onNew({ ...project, mac: addProjectSpace?.mac ?? macNow() });
          }}
        />
      ) : null}
      <SpaceSheet
        req={spaceReq}
        spaces={spaceList}
        projects={projects}
        counts={countsForSpace}
        onClose={() => spaceSheetAsk.set(null)}
        onNewChat={(sp) => startNewInSpace(sp)}
        onAddProject={addProjectTo}
      />
      {notesOpen ? <Notes id="@home" {...(notesOpen === true ? {} : notesOpen)} onOpen={(id, title) => { const owner = macNow(); openThread(id, owner); navigation.dispatch(StackActions.push("thread", { id, title, mac: owner })); }} onClose={() => notesAsk.set(false)} /> : null}
    </View>
  );
}
