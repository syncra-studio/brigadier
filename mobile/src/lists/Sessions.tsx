import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore } from "react";
import { SectionList, Text, useWindowDimensions, View } from "react-native";
import Reanimated, { runOnJS, useAnimatedScrollHandler, useSharedValue } from "react-native-reanimated";
import { useHeaderHeight } from "@react-navigation/elements";
import { useDrawerStatus } from "@react-navigation/drawer";
import { StackActions, useIsFocused, useNavigation } from "@react-navigation/native";
import { begun, listedIn, needsYou } from "../../../app/shared/rows";
import { deleteAsk, laidOver } from "../../../app/shared/session/actions";
import { store } from "../../../app/shared/store";
import { CONNECTION_WORDS, SIDEBAR_WORDS } from "../../../app/shared/words";
import { Chat } from "../../../app/ui/src/icons";
import Link, { type Mac } from "../../modules/link";
import { DialogButton } from "../Button";
import { Confirm } from "../act/Confirm";
import { forMac } from "../compose/state";
import { barIcon } from "../desk";
import { haptic } from "../haptics";
import { focus, linkOf, macNow, quiet } from "../link";
import { Connecting, covering, Loader } from "../Loader";
import { computers, type Listed, type ListedProject, type ListedSpace, openThread, showing, shown, useSessions } from "../mac/mac";
import { type Status, useNames, useStanding } from "../macs/Macs";
import { Trouble } from "../pair/PairCard";
import type { At as SettingsAt } from "../settings/Settings";
import { Notes } from "../sheets/Notes";
import { starts } from "../start/starting";
import { color, opacity, space, spacing } from "../theme";
import { actionsOf, archiveRows, askDelete, deleteRows, deleting, goneNow, labelsInUse, type Opens, projectChoices, pruneGone } from "./actions";
import { Folders } from "./Folders";
import { activeSpace, SpaceGroundPager } from "./ground";
import { buildSlides, buildSlideSections, type Hit, lastProject, type LayoutParams, type Line, type Section } from "./layout";
import { LiveEnd, liveIcon, PullRow, pullsChoices, QuietRow, useLiveReads } from "./LiveFolders";
import { ChatsGroupRow, FoldCell, FolderRow, MoreRow, NewChatLine, ProjectRow, SectionHeader, SessionRow, SpaceDivider, st } from "./rows";
import { ListActionBar, ListViewMenu, SpaceDock, SpaceMark, SpaceWelcomeCard } from "./SpaceMark";
import { assignProjectSpace, SpaceSheet } from "./SpaceSheet";
import { folderChoices, projectSpaceChoices, rowSpaceChoices, spaceSheetAsk } from "./spaces";
import { view } from "./view";

export function reconcileShowing(macs: readonly { pk: string }[]) {
  const pick = showing.get();
  if (pick !== "all" && !macs.some((mac) => mac.pk === pick)) showing.set("all");
}

export const notesAsk = store(false);
export const settingsAsk = store<{ at?: SettingsAt; mac?: string } | null>(null);

export function Sessions({ onOpen, onFork, onNew, onChat, paired, onConnect }: { onOpen: (row: Listed) => void; onFork: (row: Listed) => void; onNew: (project: ListedProject) => void; onChat: () => void; paired?: { macs: Mac[]; status: Record<string, Status> }; onConnect?: (mac: Mac) => void }) {
  const notesOpen = useSyncExternalStore(notesAsk.subscribe, notesAsk.get);
  const pc = useSyncExternalStore(showing.subscribe, showing.get);
  const spaceKey = useSyncExternalStore(activeSpace.subscribe, activeSpace.get);
  const spaceReq = useSyncExternalStore(spaceSheetAsk.subscribe, spaceSheetAsk.get);
  const { projects, spaces, folders: spaceFolders, pullPrefs, ready, pcs, rows: saved } = useSessions(pc);
  const every = useSessions("all");
  const line = useStanding();
  // A lost stream always tries again: still connecting.
  const coming = (s: Status | undefined) => s === "connecting" || s === "connected" || s === "lost";
  const connecting = !paired || (pc !== "all" ? coming(paired.status[pc]) : Object.values(paired.status).some(coming));
  const down = connecting ? undefined : (paired.macs.find((mac) => mac.pk === (pc !== "all" ? pc : macNow())) ?? paired.macs[0]);
  const standing = down ? (
    <View style={[st.offline, { gap: space(1) }]}>
      <Text style={st.empty}>{line(paired!.status[down.pk] ?? "cancelled", down)}</Text>
      {onConnect ? <DialogButton title="Try again" variant="soft" onPress={() => onConnect(down)} /> : null}
    </View>
  ) : null;
  const up = (s: Status | undefined) => s === undefined || coming(s);
  const trying = !!paired && (pc !== "all" ? up(paired.status[pc]) : paired.macs.some((mac) => up(paired.status[mac.pk])));
  const failed = useRef(new Map<string, boolean>());
  if (ready) failed.current.set(pc, false);
  else if (!trying) failed.current.set(pc, true);
  const connectedSet = useMemo(() => new Set(pcs.map((each) => each.pk)), [pcs]);
  const asks = pc !== "all" && every.rows.some((row) => row.mac !== pc && connectedSet.has(row.mac) && shown(row) && needsYou(row));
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
  const hushed = useSyncExternalStore(quiet.subscribe, quiet.get);
  useEffect(() => {
    if (front && pc !== "all") focus(pc);
  }, [front, pc]);
  useLayoutEffect(() => covering.set(cover), [cover]);
  useEffect(() => () => covering.set(false), []);

  const { width, height: tall } = useWindowDimensions();
  const macOf = useCallback((row: Listed) => (connectedSet.has(row.mac) ? row.mac : undefined), [connectedSet]);
  const all = useSyncExternalStore(computers.subscribe, computers.get);
  const names = useNames(paired?.macs ?? []);
  const connected = pcs.map((each) => each.pk).join();
  const [overlayRev, redraw] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    const offs = pcs.flatMap((each) => [actionsOf(each.pk).queues.subscribe(redraw), forMac(each.pk).uncertain.subscribe(redraw)]);
    offs.push(starts.subscribe(redraw), goneNow.subscribe(redraw));
    return () => offs.forEach((off) => off());
  }, [connected]);
  useEffect(() => pcs.forEach((each) => (actionsOf(each.pk).caught(all[each.pk]?.rows), pruneGone(each.pk, all[each.pk]?.rows))), [all, connected]);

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
        out.push(moving.of(start && !start.error && !begun(row) ? { ...row, mark: "working" } : row));
      }
    }
    return out;
  }, [every.rows, overlayRev]);
  const rows = useMemo(() => (pc === "all" ? everyRow : everyRow.filter((row) => row.mac === pc)), [everyRow, pc]);
  const labelsByMac = useMemo(() => new Map(pcs.map((each) => [each.pk, labelsInUse(each.pk)])), [all, connected]);
  const asked = useSyncExternalStore(deleting.subscribe, deleting.get);
  const words = asked && deleteAsk(asked.rows, asked.running);

  const [folded, setFolded] = useState<string[]>(["snoozed"]);
  const [expandedGroups, setExpandedGroups] = useState<string[]>([]);
  const [dockOpen, setDockOpen] = useState(false);
  const toggle = (key: string) => (haptic.soft(), key === "archived" ? setDockOpen(!dockOpen) : setFolded((prev) => (prev.includes(key) ? prev.filter((each) => each !== key) : [...prev, key])));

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
  const archivePicked = async () => {
    const selected = [...(picked?.values() ?? [])];
    setPicked(null);
    const byMac = [...new Set(selected.map((row) => row.mac))];
    for (let i = 0; i < byMac.length; i++) {
      const mac = byMac[i]!;
      archiveRows(selected.filter((row) => row.mac === mac), mac, i > 0);
    }
  };
  const deleteNext = useRef<Listed[]>([]);
  const bar = useHeaderHeight();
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
    return () => { live = false; clearTimeout(asking); };
  }, [needle, searching]);

  useLayoutEffect(() => {
    navigation.setOptions({
      headerSearchBarOptions: { placeholder: "Search chats", autoCapitalize: "none", hideWhenScrolling: false, onChangeText: (e: { nativeEvent: { text: string } }) => setQuery(e.nativeEvent.text) },
      unstable_headerRightItems: () => [{ type: "button", label: "Settings", icon: barIcon("Settings"), onPress: () => (haptic.soft(), settingsAsk.set({})) }],
    });
  }, [navigation]);

  const v = useSyncExternalStore(view.subscribe, view.get);
  const layoutParams: LayoutParams = useMemo(() => ({
    pc, activeKey: spaceKey, v, everyProjects: every.projects, everyRows: everyRow, rows, projects, spaces, folders: spaceFolders,
    connectedSet, folded, expandedGroups, dockOpen, needle, hits, ready,
  }), [pc, spaceKey, v, every.projects, everyRow, rows, projects, spaces, spaceFolders, connectedSet, folded, expandedGroups, dockOpen, needle, hits, ready]);

  const meta = useMemo(() => buildSlides(layoutParams), [layoutParams]);
  const { projectOf, everyProject, byName, onTwo, countByProject, slides, activeIndex, currentKey, selectedSpace, spaceList } = meta;
  const live = useLiveReads(currentKey, selectedSpace, front, { macs: connectedSet, rows, projects, folders: spaceFolders, pullPrefs, spaceKeyOfRow: meta.spaceKeyOfRow, spaceKeyOfProject: meta.spaceKeyOfProject });

  // UI-thread 120fps pager: ZERO React re-renders while swiping (drives SpaceGroundPager & SpaceDock sliding pill directly).
  const pagerRef = useRef<any>(null);
  const progress = useSharedValue(activeIndex);
  const lastCrossed = useSharedValue(activeIndex);
  const targetSlide = useSharedValue(-1);
  const didInit = useRef(false);
  const slidesRef = useRef(slides);
  slidesRef.current = slides;

  const fireTick = useCallback(() => haptic.select(), []);
  const commitSlide = useCallback((idx: number) => {
    const target = slidesRef.current[idx];
    if (target && activeSpace.get() !== target.key) activeSpace.set(target.key);
  }, []);

  const scrollHandler = useAnimatedScrollHandler({
    onBeginDrag: () => { targetSlide.value = -1; },
    onScroll: (e) => {
      if (width <= 0) return;
      const p = e.contentOffset.x / width;
      progress.value = p;
      if (targetSlide.value >= 0) { if (Math.abs(p - targetSlide.value) < 0.02) targetSlide.value = -1; return; }
      const nearest = Math.max(0, Math.min(slides.length - 1, Math.round(p)));
      if (nearest !== lastCrossed.value) { lastCrossed.value = nearest; runOnJS(fireTick)(); }
    },
    onMomentumEnd: (e) => {
      targetSlide.value = -1;
      if (width <= 0) return;
      const idx = Math.max(0, Math.min(slides.length - 1, Math.round(e.contentOffset.x / width)));
      lastCrossed.value = idx;
      runOnJS(commitSlide)(idx);
    },
    onEndDrag: (e) => {
      if (width <= 0 || Math.abs(e.velocity?.x ?? 0) > 0.1) return;
      targetSlide.value = -1;
      const idx = Math.max(0, Math.min(slides.length - 1, Math.round(e.contentOffset.x / width)));
      lastCrossed.value = idx;
      runOnJS(commitSlide)(idx);
    },
  });

  // Initial scroll placement once on mount (never re-passed as dynamic contentOffset prop, preventing mid-swipe jumps!)
  useEffect(() => {
    if (didInit.current || width <= 0 || needle) return;
    didInit.current = true;
    progress.value = activeIndex;
    lastCrossed.value = activeIndex;
    if (activeIndex > 0) requestAnimationFrame(() => pagerRef.current?.scrollTo({ x: activeIndex * width, animated: false }));
  }, [activeIndex, width, needle, progress, lastCrossed]);

  // Smoothly scroll when activeSpace changes externally (e.g. creating or deleting a Space)
  useEffect(() => {
    if (!didInit.current || needle || width <= 0) return;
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

  const viewMenu = useMemo(() => <ListViewMenu v={v} projects={everyProject} counts={countByProject} />, [v, everyProject, countByProject]);
  const ensureConnectedFocus = useCallback(() => {
    if (!connectedSet.has(macNow()) && pcs[0]) focus(pcs[0].pk);
  }, [connectedSet, pcs]);

  const keyExtractor = useCallback(
    (line: Line) =>
      line.kind === "project" ? `p:${line.project.mac}:${line.project.id}`
      : line.kind === "folder" ? `f:${line.folder.mac}:${line.folder.id}`
      : line.kind === "row" ? line.key ?? `${line.row.mac}:${line.row.id}`
      : line.kind === "pull" ? `pr:${line.pull.at.mac}:${line.pull.at.id}:${line.pull.ref}`
      : line.kind === "more" ? `m:${line.groupKey}`
      : line.kind === "chats-head" ? `ch:${line.spaceKey}`
      : line.kind === "divider" || line.kind === "auto" || line.kind === "quiet" ? line.key
      : `nc:${line.space?.id ?? "inbox"}`,
    [],
  );

  const startNewInSpace = useCallback((target: ListedSpace | null = selectedSpace) => {
    ensureConnectedFocus();
    if (target) focus(target.mac);
    const spaceProjects = target ? byName.filter((p) => p.mac === target.mac && meta.spaceKeyOfProject(p) === `${target.mac}:${target.id}`) : byName;
    const pickedProj = lastProject(rows, spaceProjects) ?? spaceProjects[0] ?? (!target ? (lastProject(rows, byName) ?? byName[0]) : undefined);
    if (pickedProj) onNew(pickedProj);
    else onChat();
  }, [ensureConnectedFocus, selectedSpace, byName, meta, rows, onNew, onChat]);

  const countsForSpace = useCallback((sp: ListedSpace) => {
    const key = `${sp.mac}:${sp.id}`;
    return {
      projects: projects.filter((p) => meta.spaceKeyOfProject(p) === key).length,
      chats: rows.filter((r) => shown(r) && !r.project && listedIn("space", r) && meta.spaceKeyOfRow(r) === key).length,
    };
  }, [projects, rows, meta]);

  const renderSlideList = (slideKey: string, slideSpace: ListedSpace | null) => {
    const { sections, isEmptySpace } = buildSlideSections(slideKey, meta, layoutParams, live);
    return (
      <SectionList
        style={[st.page, { width }]}
        contentInsetAdjustmentBehavior="never"
        automaticallyAdjustContentInsets={false}
        contentContainerStyle={[st.list, { paddingTop: bar + space(1), paddingBottom: 156 }]}
        sections={sections}
        keyExtractor={keyExtractor}
        stickySectionHeadersEnabled={false}
        CellRendererComponent={FoldCell}
        initialNumToRender={16}
        windowSize={7}
        maxToRenderPerBatch={10}
        keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps="handled"
        renderSectionHeader={({ section: { key, title, open, noFold, showView } }: { section: Section }) =>
          title ? <SectionHeader title={title} open={open} noFold={noFold} trailing={showView ? viewMenu : null} onToggle={() => toggle(key)} /> : null
        }
        ListHeaderComponent={!ready && (rows.length > 0 || sections.some((s) => s.key === "needs")) ? (standing ?? (hushed ? undefined : <View style={st.offline}><Connecting words={CONNECTION_WORDS.connecting} /></View>)) : undefined}
        renderItem={({ item }) =>
          item.kind === "newchat" ? (
            <NewChatLine
              onNewChat={() => (ensureConnectedFocus(), item.space && focus(item.space.mac), onChat())}
              onAddProject={item.showAddProject && item.space ? () => (ensureConnectedFocus(), focus(item.space!.mac), setAddProjectSpace(item.space)) : undefined}
            />
          ) : item.kind === "divider" ? (
            <SpaceDivider />
          ) : item.kind === "chats-head" ? (
            <ChatsGroupRow open={item.open} count={item.count} rows={item.rows} onToggle={() => toggle(`chats:${item.spaceKey}`)} onNew={() => (ensureConnectedFocus(), onChat())} />
          ) : item.kind === "project" ? (
            <ProjectRow
              project={item.project}
              computer={onTwo.has(item.project.name) ? (names[item.project.mac] ?? all[item.project.mac]?.name) : undefined}
              count={item.count}
              open={item.open}
              rows={item.rows}
              onToggle={() => toggle(`project:${item.project.mac}:${item.project.id}`)}
              onNew={() => onNew(item.project)}
              menu={connectedSet.has(item.project.mac) ? [
                ...projectChoices(item.project, rows.filter((r) => shown(r) && r.project === item.project.id && r.mac === item.project.mac), item.project.mac, { chat: () => onNew(item.project), settings: () => setSettings({ at: { page: "project", id: item.project.id }, mac: item.project.mac }) }),
                ...projectSpaceChoices(item.project, spaceList),
              ] : undefined}
            />
          ) : item.kind === "folder" ? (
            <FolderRow
              name={item.folder.name}
              open={item.open}
              count={item.count}
              indent={item.indent}
              pinned={Boolean(item.folder.pinned)}
              onToggle={() => toggle(`folder:${item.folder.mac}:${item.folder.id}`)}
              icon={item.folder.live ? liveIcon(item.folder.live.kind) : undefined}
              end={<LiveEnd from={item.from} mark={item.open ? null : item.mark} rows={item.open ? undefined : item.rows} />}
              menu={connectedSet.has(item.folder.mac) ? [...(item.pulls ? pullsChoices(item.pulls, pullPrefs) : []), ...folderChoices(item.folder)] : undefined}
            />
          ) : item.kind === "auto" ? (
            <FolderRow name={item.name} open={item.open} count={item.count} icon={liveIcon(item.live)} end={<LiveEnd mark={item.open ? null : item.mark} />} onToggle={() => toggle(item.key)} menu={item.pulls && pullsChoices(item.pulls, pullPrefs)} />
          ) : item.kind === "pull" ? (
            <PullRow pull={item.pull} from={item.from} indent={item.indent} live={connectedSet.has(item.pull.at.mac)} />
          ) : item.kind === "quiet" ? (
            <QuietRow words={item.words} indent={item.indent} />
          ) : item.kind === "more" ? (
            <MoreRow count={item.count} onPress={() => setExpandedGroups((prev) => [...prev, item.groupKey])} />
          ) : (
            <View style={item.dim && { opacity: opacity.rowDisabled }}>
              <SessionRow
                row={item.row}
                indent={item.indent}
                badged={item.badged}
                badge={item.from && <SpaceMark space={item.from} size={spacing.iconMd} />}
                project={item.row.project ? projectOf.get(`${item.row.mac}:${item.row.project}`) : undefined}
                computer={Object.keys(all).length > 1 ? (names[item.row.mac] ?? all[item.row.mac]?.name) : undefined}
                named={item.named}
                mac={macOf(item.row)}
                labels={labelsByMac.get(item.row.mac)}
                extraMenu={connectedSet.has(item.row.mac) ? rowSpaceChoices(item.row, spaceList, spaceFolders) : undefined}
                snippet={item.snippet}
                onOpen={onOpen}
                opens={opensOf(item.row)}
                picking={picked ? { on: picked.has(`${item.row.mac}:${item.row.id}`), toggle: () => pick(item.row) } : undefined}
                onSelect={() => pick(item.row)}
              />
            </View>
          )
        }
        ListEmptyComponent={
          needle ? (
            <Text style={st.empty}>{`No chats match “${needle}”`}</Text>
          ) : isEmptySpace && slideSpace ? (
            <SpaceWelcomeCard space={slideSpace} onNewChat={() => startNewInSpace(slideSpace)} onAddProject={() => (ensureConnectedFocus(), focus(slideSpace.mac), setAddProjectSpace(slideSpace))} />
          ) : (
            <View style={[{ height: tall * 0.6 }, down && st.trouble]}>
              {down ? <Trouble title={line(paired!.status[down.pk] ?? "cancelled", down)}>{onConnect ? <DialogButton title="Try again" size="lg" onPress={() => onConnect(down)} /> : null}</Trouble> : <Loader words={CONNECTION_WORDS.connecting} transparent />}
            </View>
          )
        }
      />
    );
  };

  const dockSpaces = useMemo(() => slides.slice(1).map((s) => ({ key: s.key, space: s.space!, waiting: s.waiting })), [slides]);
  const primaryMac = selectedSpace?.mac ?? pcs[0]?.pk ?? paired?.macs[0]?.pk;

  return (
    <View style={{ flex: 1, backgroundColor: color.ground }}>
      <SpaceGroundPager slides={slides.map((s) => s.space)} progress={progress} />
      {needle ? (
        renderSlideList(currentKey, selectedSpace)
      ) : (
        <Reanimated.ScrollView
          ref={pagerRef}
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
          pickedCount={picked.size}
          onDone={() => setPicked(null)}
          onArchive={() => void archivePicked()}
          onDelete={() => deletePicked()}
        />
      ) : !needle ? (
        <SpaceDock
          active={currentKey}
          progress={progress}
          inboxWaiting={slides[0]?.waiting ?? 0}
          spaces={dockSpaces}
          onPick={goToSlide}
          onLongPressSpace={(key) => {
            const target = slides.find((s) => s.key === key)?.space;
            if (target && connectedSet.has(target.mac)) spaceSheetAsk.set({ mode: "menu", space: target });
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
          onConfirm={() => void deleteRows(asked.rows, asked.mac)}
          onDone={(reply) => {
            deleting.set(null);
            reply ? deletePicked(deleteNext.current) : (deleteNext.current = []);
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
        onAddProject={(sp) => (ensureConnectedFocus(), focus(sp.mac), setAddProjectSpace(sp))}
      />
      {notesOpen ? <Notes id="@home" onOpen={(id, title) => { const owner = macNow(); openThread(id, owner); navigation.dispatch(StackActions.push("thread", { id, title, mac: owner })); }} onClose={() => notesAsk.set(false)} /> : null}
    </View>
  );
}
