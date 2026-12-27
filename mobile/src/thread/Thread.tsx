import { memo, type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { FlatList, type LayoutChangeEvent, type NativeScrollEvent, type NativeSyntheticEvent, Pressable, type StyleProp, StyleSheet, Text, View, type ViewStyle } from "react-native";
import { KeyboardChatScrollView } from "react-native-keyboard-controller";
import Reanimated, { type SharedValue, useAnimatedStyle, useDerivedValue, useSharedValue } from "react-native-reanimated";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";
import { ArrowDown } from "../../../app/ui/src/icons";
import { Skeleton, Spinning } from "../Loader";
import { DialogButton } from "../Button";
import { Reveal, TopFade, useReveal } from "../kit";
import { Glass } from "../Glass";
import { haptic } from "../haptics";
import type { Session } from "../../../app/shared/thread";
import { datedMessages } from "../../../app/shared/words";
import { usePhoneFocus } from "../mac/focus";
import { computers, historyPage, latest, newer, older, openThread, readBack, rememberThreadPlace, thread, threadMacNow, threadPlace } from "../mac/mac";
import { pageTint } from "../lists/ground";
import { findSpaceFor } from "../lists/layout";
import { macNow } from "../link";
import { Composer as Input } from "../compose/Composer";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import type { Screens } from "../mac/MacScreens";
import { sheetHeld, useHeldKeyboard } from "../sheets/hold";
import { Sheets as SessionSheets } from "../sheets/Sheets";
import type { Paired } from "../mac/Drawer";
import type { Mac } from "../../modules/link";
import { color, space, text } from "../theme";
import { cameUnder } from "../../../app/shared/arrivals";
import { useRaised } from "../../../app/shared/offer-state";
import { type Line, lineMaker, openedWith, threadSetup, toggleLine, withSetup } from "../../../app/shared/lines";
import { FindBar, findGoTo, finding, findRows, Marking } from "./Find";
import { setSight } from "./design";
import { useSeen } from "./seen";
import { SessionOfThread, ThreadItems, useThreadContext } from "./session-context";
import { asStopped, stopping } from "../../../app/shared/session/stopping";
import { answering, overlay } from "../cards/answers";
import { DrawBoundary, Row } from "./Row";
import { SentBubbles } from "./rows/message";
import { useStarting } from "../start/starting";
import { forMac } from "../compose/state";
import { Trouble } from "../pair/PairCard";
import { ScheduleBar } from "../scheduled/Bar";

const Composer = memo(Input);
const Sheets = memo(SessionSheets);
export function Thread({ navigation, route }: NativeStackScreenProps<Screens, "thread"> & { paired?: Paired; onConnect?: (mac: Mac) => void }) {
  const { id, mac } = route.params;
  const pk = mac ?? macNow();
  const key = `${pk}\n${id}`;
  useEffect(() => navigation.addListener("focus", () => openThread(id, pk)), [navigation, id, pk]);
  usePhoneFocus(id, pk);
  const now = useSyncExternalStore(thread.subscribe, () => thread.get()?.id === id && threadMacNow() === pk ? thread.get() : null);
  // Its rows as last held stay while the computer follows another thread over it (a worker's, in the Workers sheet).
  const held = useRef<typeof now>(null);
  if (now) held.current = now;
  const open = held.current;
  useSeen(open?.status === "missing" ? undefined : open?.id, pk);
  const pad = useSharedValue(pads.get(key) ?? 84);
  const find = useSyncExternalStore(finding.subscribe, finding.get) === id;
  const measured = useCallback((height: number) => {
    pad.value = height;
    if (!find) pads.set(key, height);
  }, [find, key, pad]);
  // Scrolled up: the way back to the newest row.
  const [jump, setJump] = useState<(() => void) | null>(null);
  const top = useSafeAreaInsets().top;
  // The floating bar's height, and its schedule's bar under it: the oldest row starts under them.
  const [bar, setBar] = useState(0);
  const head = top + 52 + bar;
  // A Stop on its way shows its turn stopped at once, as the desktop's [D30, D693].
  useSyncExternalStore(stopping.subscribe, stopping.get);
  const stopped = asStopped(id, open?.session ?? null);
  // An answer on its way shows in its row at once, as the desktop's.
  const answers = useSyncExternalStore(answering.subscribe, () => answering.get().get(id));
  const session = useMemo(() => stopped && overlay(stopped), [stopped, answers]);
  const ctx = useThreadContext(id, pk, session);
  const go = useCallback((to: string, title: string) => {
    openThread(to, pk);
    navigation.push("thread", { id: to, title, mac: pk });
  }, [navigation, pk]);
  // Keep the push edgeless. Adding the sides makes the native stack reapply all edges to a late list.
  const loaded = !!session;
  useLayoutEffect(() => {
    if (loaded) navigation.setOptions({ scrollEdgeEffects: { top: "hidden", bottom: "hidden", left: "hidden", right: "hidden" } });
  }, [loaded, navigation]);
  // New chat's start, its session not on the Mac yet: opening till it is, its message shown; given back, New chat again.
  const start = useStarting(id, session, (where) => navigation.replace("start", where));
  const status = (start && !session && open?.status !== "ready" ? null : open?.status) ?? "loading";
  const problem = status === "missing" ? `This chat is no longer on your computer.` : status === "error" ? "Couldn't open this chat." : null;
  const retry = status === "error" ? () => openThread(id, pk) : null;
  // Sent before the first rows came, it shows over the composer still.
  const over = useAnimatedStyle(() => ({ paddingBottom: pad.value }));
  const bg = useSyncExternalStore(computers.subscribe, () => {
    const row = computers.get()[pk]?.rows.find((each) => each.id === id);
    return pageTint(findSpaceFor(pk, row?.project, row?.space));
  });
  const again = retry && <DialogButton title="Try again" variant="soft" onPress={retry} />;
  // Still opening, the composer and the ⋯ sheets are there already: what's typed waits for the computer [D98].
  return (
    <SessionOfThread.Provider value={ctx}>
      <View style={[styles.fill, { backgroundColor: bg }]}>
        {/* Its rows as last seen stay under the reason they're no longer live. */}
        {session && problem && (
          <View style={[styles.banner, { paddingTop: head }]}>
            <Text style={styles.muted}>{problem}</Text>
            {again}
          </View>
        )}
        {session ? (
          <ThreadItems.Provider value={session.items}><Marking id={id}><Rows key={key} mac={pk} session={session} ready={status === "ready"} pad={pad} head={problem ? 0 : head} onAway={setJump} /></Marking></ThreadItems.Provider>
        ) : status === "loading" ? (
          <View style={[styles.fill, { paddingTop: head }]}>
            {start ? null : <Skeleton words="Opening chat" />}
            <Reanimated.View style={[styles.float, styles.content, over]}><SentBubbles id={id} session={null} onSent={() => {}} /></Reanimated.View>
          </View>
        ) : (
          <Centered>
            <Trouble title={problem!}>{retry && <DialogButton title="Try again" size="lg" onPress={retry} />}</Trouble>
          </Centered>
        )}
        {problem ? null : <TopFade top={top} head={head} bg={bg} />}
        {status !== "missing" && <ScheduleBar id={id} mac={pk} top={top + 52} onHeight={setBar} />}
        {/* The composer floats over the thread's end, glass, the rows scrolling under it; it rides the keyboard frame by frame. */}
        {status !== "missing" && (
          <Sticky style={styles.float} onLayout={(e) => measured(e.nativeEvent.layout.height)}>
            {/* Over the composer, in the middle, outside its measured height so the rows don't move. Find has its own way on. */}
            {jump && !find && (
              <Pressable accessibilityRole="button" accessibilityLabel="Jump to the newest" hitSlop={4} style={styles.jump} onPress={() => (haptic.soft(), jump())}>
                <Glass interactive style={styles.round}>
                  <ArrowDown width={17} height={17} color={color.foreground} />
                </Glass>
              </Pressable>
            )}
            {/* Find takes the composer's place while open, as Safari's find on page; the composer stays, hidden. */}
            {find && session && <FindBar id={id} pk={pk} />}
            <View style={find ? { display: "none" } : undefined}>
              <DrawBoundary summary="The composer couldn’t be shown">
                <Composer key={key} id={id} onHeight={find ? undefined : measured} />
              </DrawBoundary>
            </View>
          </Sticky>
        )}
        {/* A sheet that throws leaves the thread standing (it draws nothing of its own while shut). */}
        <DrawBoundary summary="This sheet couldn’t be shown">
          <Sheets id={id} onOpen={go} />
        </DrawBoundary>
      </View>
    </SessionOfThread.Provider>
  );
}

/**
 * Rows of a session, oldest first and newest at the bottom, as one list for every iOS: it draws the rows from `start`
 * on, the newest page at first, so it opens at their end without drawing its way down from the oldest; the reader at
 * its top draws a page more, then asks the computer for the page before. A spacer over the first row keeps a short
 * chat at the bottom; the list anchors on the row being read only once its rows overflow it.
 */
function Rows({ mac, session, ready, onOlder = older, pad, head = 0, onAway }: { mac: string; session: Session; /** The computer's own read, not only the rows kept on the phone. */ ready: boolean; onOlder?: () => void; /** The composer's height over the newest row. */ pad: SharedValue<number>; /** The floating bar over the oldest row. */ head?: number; /** The reader far from the newest row, with the way back to it; null once there. */ onAway: (back: () => (() => void) | null) => void }) {
  const make = useMemo(lineMaker, []);
  const [back] = useState(() => threadPlace(mac, session.id));
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => back?.opened ?? new Set());
  const turns = useMemo(() => new Map(session.turns.map((t) => [t.id, t])), [session.turns]);
  const work = useMemo(() => new Map((session.work ?? []).map((w) => [w.turnId, w])), [session.work]);
  const last = session.turns.at(-1);
  const cli = session.setup ? forMac(mac).models.last()?.find((group) => group.provider === last?.backend)?.label ?? null : null;
  const setup = useMemo(() => threadSetup(session.setup, session.items, last, cli), [session.setup, session.items, last, cli]);
  // Scrolled up from the newest row: nothing on screen folds till they are back.
  const [reading, setReading] = useState(Boolean(back));
  useLayoutEffect(() => readBack(mac, session.id, reading || (ready && session.after != null)), [mac, session.id, reading, ready, session.after]);
  const lines = useMemo(() => withSetup(make(session.items, turns, work, opened, session.after != null, reading), session.id, setup, opened), [make, session.items, turns, work, opened, session.after, reading, setup, session.id]);
  const anchored = back?.anchor ? lines.findIndex((line) => line.id === back.anchor?.id) : -1;
  const [start, setStart] = useState(() => lines[Math.max(0, anchored < 0 ? lines.length - PAGE : anchored - 5)]?.id);
  const found = lines.findIndex((line) => line.id === start);
  // Its first row gone (folded into a group, say): the newest page.
  const hidden = found < 0 ? Math.max(0, lines.length - PAGE) : found;
  const startAt = useCallback((at: number) => setStart(lines[Math.max(0, at)]?.id), [lines]);
  useEffect(() => {
    if (found < 0) startAt(hidden);
  }, [found, hidden, startAt]);
  const dated = useMemo(() => datedMessages(session.items), [session.items]);
  const lift = useLift();
  const frozen = useDerivedValue(() => sheetHeld.value > 0);
  const list = useRef<FlatList<Line>>(null);
  const retried = useRef(0);
  // At the newest row, following what comes under it.
  const atEnd = useRef(!back);
  const height = useRef(0);
  const view = useRef(0);
  const inset = useRef(0);
  // Placed by code (opening, Jump to the newest): its scroll events aren't the reader's till they drag.
  const follow = useRef(!back);
  const from = useRef(back?.from ?? 0);
  const seen = useRef((back?.rows ?? 1) - 1);
  const first = useRef<Line | undefined>(undefined);
  const offsets = useRef(new Map<string, number>());
  const viewed = useRef(({ viewableItems }: { viewableItems: { item: Line; index?: number }[] }) => {
    first.current = viewableItems[0]?.item;
    seen.current = Math.max(0, ...viewableItems.map((each) => each.index ?? 0));
  });
  // What the list says of its rows, for good from its first draw: those in view at all, and the rounds of designs in view whole or over a quarter of it.
  const pairs = useRef([
    { viewabilityConfig: { viewAreaCoveragePercentThreshold: 0 }, onViewableItemsChanged: viewed.current },
    {
      viewabilityConfig: { viewAreaCoveragePercentThreshold: 25 },
      onViewableItemsChanged: ({ viewableItems }: { viewableItems: { item: Line }[] }) =>
        setSight(current.current.session.id, viewableItems.flatMap(({ item: line }) => (line.type === "item" && line.item.kind === "board" && line.item.card === "round" ? [`${line.item.feature}:${line.item.round}`] : []))),
    },
  ]);
  useEffect(() => () => setSight(session.id), [session.id]);
  const [away, setAway] = useState(back?.away ?? false);
  const current = useRef({ session, opened, away, lines, hidden });
  current.current = { session, opened, away, lines, hidden };
  useLayoutEffect(() => () => {
    const { session, opened, away } = current.current;
    const id = first.current?.id;
    const y = id === undefined ? undefined : offsets.current.get(id);
    const anchor = id !== undefined && y !== undefined ? { id, offset: from.current - y } : back?.anchor;
    rememberThreadPlace(mac, session, atEnd.current ? undefined : { from: from.current, rows: seen.current + 1, opened, away, anchor });
  }, [mac]);
  const end = () => Math.max(0, height.current - view.current + inset.current);
  const toEnd = () => list.current?.scrollToOffset({ offset: end(), animated: false });
  const reveal = useReveal(list, true, inset, from, follow, pad, head);
  const field = useRef(reveal);
  field.current = reveal;
  // At the newest row as the inset changes (the composer measured, or grown, after the list): still there after.
  const onInset = useCallback((e: { top: number; bottom: number }) => {
    inset.current = e.bottom;
    if (atEnd.current && !field.current.typing()) toEnd();
  }, []);
  const [opening] = useState(() => ({ x: 0, y: from.current }));
  const room = useAnimatedStyle(() => ({ height: pad.value }));
  // Hidden only till it first stands at its end, or at the row it was left on.
  const [placed, setPlaced] = useState(Boolean(back && !back.anchor));
  // The rows taller than the list: only then does a page put on top keep the row being read in place.
  const [fills, setFills] = useState<boolean>();
  const [scrolled, setScrolled] = useState(false);
  const data = useMemo(() => lines.slice(hidden), [lines, hidden]);
  const target = useRef(back?.anchor);
  const Cell = useMemo(() => cellOf((id, y) => {
    offsets.current.set(id, y);
    if (target.current?.id !== id) return;
    list.current?.scrollToOffset({ offset: Math.max(0, y + target.current.offset), animated: false });
    target.current = undefined;
    setPlaced(true);
  }), []);
  const place = () => {
    if (height.current <= 0 || view.current <= 0) return;
    const waits = !placed && target.current !== undefined && data.some((line) => line.id === target.current?.id);
    if (atEnd.current || (!placed && !waits)) toEnd();
    if (!placed && !waits) setPlaced(true);
  };
  // The spacer over the first row: room left there means the page before fits too, drawn at once.
  const onRoom = (e: LayoutChangeEvent) => {
    const left = e.nativeEvent.layout.height;
    setFills(left < 1);
    if (left >= 1 && hidden > 0) startAt(hidden - PAGE);
  };
  // The reader at the top: a page more of the rows held, else the computer's page before them.
  const asked = useRef<string | undefined>(undefined);
  const earlier = () => {
    if (hidden > 0) return startAt(hidden - PAGE);
    asked.current = lines[0]?.id;
    onOlder();
  };
  // A short, folded page has no scroll gesture to ask for the one above it.
  useEffect(() => {
    if (ready && fills === false && !hidden && session.before != null && session.after == null && historyPage.get() === "idle") earlier();
  }, [ready, fills, hidden, session.before, session.after, onOlder]);
  // The page asked for came in above the first row: its nearest rows show at once, since the list doesn't ask again till its height changes.
  useEffect(() => {
    if (!asked.current || lines[0]?.id === asked.current) return;
    asked.current = undefined;
    startAt(hidden - PAGE);
  }, [lines, hidden, startAt]);
  // Rows that came under the ones drawn, faded in while the reader is at the newest. Not the computer's first read over
  // the rows kept on the phone (no news), nor many at once (a chat last seen shorter: only its newest page again).
  const prior = useRef({ lines, ready });
  const news = useMemo(() => {
    const came = cameUnder(prior.current.lines, lines);
    const many = !away && came.length > PAGE;
    return { many, under: lines.at(-1)?.id !== prior.current.lines.at(-1)?.id, fresh: new Set(away || many || (ready && !prior.current.ready) ? [] : came) };
  }, [lines, ready]);
  const fresh = news.fresh;
  useEffect(() => {
    prior.current = { lines, ready };
    if (news.many) startAt(lines.length - PAGE);
    // A new card comes wholly into view over the composer, its buttons too.
    const card = lines.at(-1);
    if (card?.type === "item" && card.item.kind === "offer" && news.fresh.has(card.id)) newest();
  }, [news]);
  // A row the list doesn't hold yet: shown from a little above it, and gone to once measured.
  const reach = useCallback((at: number) => {
    target.current = { id: lines[at]!.id, offset: -view.current / 3 };
    startAt(at - 5);
  }, [lines, startAt]);
  const leave = useCallback(() => void (follow.current = atEnd.current = false), []);
  useEffect(() => findRows.set(new Map(findRows.get()).set(session.id, { session, lines, top: () => first.current?.id })), [session, lines]);
  useEffect(() => () => {
    const next = new Map(findRows.get());
    next.delete(session.id);
    findRows.set(next);
  }, [session.id]);
  useFindGoTo(session.id, lines, hidden, reach, list, setOpened, leave);
  // A setup card a button put up comes into view: the newest row at the thread's end, its foot over the composer.
  useRaised(session.id, session.items, (item) => lines.length && holds(lines.at(-1)!, item.id) ? newest() : findGoTo.set({ id: session.id, item: item.id, turn: item.turnId, at: Date.now() }));
  // One function for the list's life, so a row whose line is the same skips a redraw as a reply streams.
  const toggle = useCallback(
    (id: string) => setOpened((was) => toggleLine(was, id, current.current.lines)),
    [],
  );
  const newest = useCallback(() => {
    field.current.leave();
    follow.current = atEnd.current = true;
    setAway(false);
    setReading(false);
    // From far up, the list holds only the newest page again, instead of drawing its way down through the ones between;
    // `place` takes it to their end once laid out.
    const { lines, hidden, session } = current.current;
    // From an island find went to: the newest rows again.
    if (session.after != null) return latest();
    if (lines.length - hidden > PAGE * 2) return setStart(lines[lines.length - PAGE]!.id);
    list.current?.scrollToOffset({ offset: end(), animated: true });
  }, []);
  const page = useSyncExternalStore(historyPage.subscribe, historyPage.get);
  const loading = hidden > 0 || session.before == null || page === "idle" ? null : page === "error"
    ? <DialogButton title="Retry older messages" variant="soft" onPress={earlier} />
    : <Spinning style={{ padding: space(4) }} words="Loading older messages…" />;
  const tail = lines.at(-1);
  const sent = useMemo(() => <SentBubbles id={session.id} session={session} tail={tail} onSent={newest} />, [session, tail, newest]);
  // Keep the composer space in the content so the first scroll includes it even before keyboard insets arrive.
  const newestRows = useMemo(
    () => (
      <>
        {sent}
        <Reanimated.View style={room} />
      </>
    ),
    [sent, room],
  );
  useEffect(() => (onAway(() => (away || session.after != null ? newest : null)), () => onAway(() => null)), [away, session.after, newest, onAway]);
  const keyOf = useCallback((line: Line) => line.id, []);
  const freshRef = useRef(fresh);
  freshRef.current = fresh;
  // The messages dated, as one word: the rows redraw only when one changes.
  const days = [...dated].join("\n");
  const datedRef = useRef(new Set<string>());
  datedRef.current = useMemo(() => new Set(days.split("\n")), [days]);
  const renderRow = useCallback(({ item }: { item: Line }) => <Row line={item} onToggle={toggle} dated={datedRef.current.has(item.id)} fresh={freshRef.current.has(item.id)} session={session.id} mac={mac} />, [toggle, session.id, mac]);
  const renderScroll = useCallback((props: any) => <KeyboardChatScrollView {...props} contentOffset={opening} offset={lift} keyboardLiftBehavior="whenAtEnd" freeze={frozen} onContentInsetChange={onInset} />, [opening, lift, frozen, onInset]);
  return (
    <View style={styles.fill}>
      <Reveal value={reveal.reveal}><FlatList
        ref={list}
        style={[styles.fill, !placed && data.length > 0 && { opacity: 0 }]}
        contentInsetAdjustmentBehavior="never"
        automaticallyAdjustContentInsets={false}
        data={data}
        extraData={days}
        viewabilityConfigCallbackPairs={pairs.current}
        // A step of older rows and the ones being read under it are always drawn, so the list shifts by their true height and never blanks.
        initialNumToRender={PAGE * 2}
        windowSize={9}
        maxToRenderPerBatch={8}
        updateCellsBatchingPeriod={30}
        scrollEventThrottle={16}
        contentOffset={opening}
        keyExtractor={keyOf}
        // A drag down takes the keyboard away, as Messages does.
        keyboardDismissMode="interactive"
        // Allow or Copy works on the first tap while typing; the drag still takes the keyboard away.
        keyboardShouldPersistTaps="handled"
        renderItem={renderRow}
        CellRendererComponent={Cell}
        // Find's row not measured yet: near it by the rows' average, then to it once drawn.
        // Retried once: a row still not measured a moment later is left near, not retried for good.
        onScrollToIndexFailed={({ index, averageItemLength }) => {
          list.current?.scrollToOffset({ offset: index * averageItemLength, animated: false });
          if (Date.now() - retried.current < 1000) return;
          retried.current = Date.now();
          setTimeout(() => list.current?.scrollToIndex({ index, viewPosition: 0.5, animated: true }), 100);
        }}
        // Lift with the composer while following, and hold still through a sheet's keyboard handoff.
        renderScrollComponent={renderScroll}
        contentContainerStyle={[styles.rows, { paddingTop: head }]}
        // Anchored on the first row (the list itself skips the spacer header), and only while the rows overflow: in a
        // short chat a growing reply would push the rows over it down behind the composer. Nor as a row comes under the
        // newest: a tall sent bubble leaves only the footer in sight, and holding that would scroll past every row.
        maintainVisibleContentPosition={fills && !(news.under && atEnd.current) ? { minIndexForVisible: 0 } : undefined}
        alwaysBounceVertical={false}
        onScroll={({ nativeEvent: e }: NativeSyntheticEvent<NativeScrollEvent>) => {
          from.current = e.contentOffset.y;
          const left = e.contentSize.height - e.contentOffset.y - e.layoutMeasurement.height + inset.current;
          // Initial inset changes also emit scroll events. Only a drag, Find or a focused field leaves the newest row.
          if (!placed || follow.current) return;
          // An island's end isn't the newest: the rows after it load in place.
          atEnd.current = session.after == null && left < 40;
          setReading(!atEnd.current);
          setAway(left > AWAY);
        }}
        // The list taller or shorter keeps the newest row in sight (the keyboard insets it instead).
        onLayout={(e: LayoutChangeEvent) => {
          view.current = e.nativeEvent.layout.height;
          place();
        }}
        onContentSizeChange={(_w: number, h: number) => {
          height.current = h;
          // A field typed in stays in sight as it grows, over the newest row.
          if (!reveal.typing() && (atEnd.current || !placed)) place();
          // Rows that come in under a reader who scrolled up move nothing, so no scroll event says they're there.
          if (placed && !follow.current && !atEnd.current) setAway(h - from.current - view.current + inset.current > AWAY);
        }}
        onScrollBeginDrag={() => {
          follow.current = false;
          setScrolled(true);
        }}
        onStartReached={scrolled ? earlier : undefined}
        onStartReachedThreshold={0.5}
        // Under an island find went to: the rows after it, a page at a time.
        onEndReached={session.after != null ? newer : undefined}
        ListHeaderComponent={<><View style={styles.fill} onLayout={onRoom} />{loading}</>}
        ListHeaderComponentStyle={styles.grow}
        ListFooterComponent={newestRows}
      /></Reveal>
    </View>
  );
}

/**
 * Find's go-to (Find.tsx): the row that holds the item, its work fold or group opened first where it is shut away,
 * brought to the middle of the list.
 */
function useFindGoTo(id: string, lines: Line[], hidden: number, reach: (at: number) => void, list: React.RefObject<FlatList<Line> | null>, setOpened: (open: (was: ReadonlySet<string>) => ReadonlySet<string>) => void, away: () => void) {
  const target = useSyncExternalStore(findGoTo.subscribe, findGoTo.get);
  const done = useRef(0);
  useEffect(() => {
    if (!target || target.id !== id || done.current === target.at) return;
    const at = lines.findIndex((line) => holds(line, target.item));
    const line = lines[at];
    if (line?.type === "group" && !line.open && line.item.id !== target.item) return setOpened((was) => new Set(was).add(line.id));
    if (!line) {
      // In a turn's folded work: its folds opened (a shut latest one by dropping its shut key), the next lines hold it.
      const shut = lines.filter((each) => each.type === "work" && each.open === false && each.turn.id === target.turn);
      if (shut.length) setOpened((was) => openedWith(was, shut.map((each) => each.id), shut));
      else done.current = target.at;
      return;
    }
    done.current = target.at;
    away();
    if (at < hidden) return reach(at);
    list.current?.scrollToIndex({ index: at - hidden, viewPosition: 0.5, animated: true });
  }, [id, target, lines, hidden, reach, list, setOpened, away]);
}

const holds = (line: Line, item: string) =>
  line.type === "group" ? line.item.id === item || line.members.some((each) => each.id === item) : line.type === "item" ? line.item.id === item || Boolean((line.batch ?? line.pictures)?.some((each) => each.id === item)) : false;

/** Composer heights for the first frame, before the composer lays out. */
const pads = new Map<string, number>();

/** Rides the keyboard frame by frame, as KeyboardStickyView; held where it is while a sheet is up (sheetHeld). */
function Sticky({ style, onLayout, children }: { style: StyleProp<ViewStyle>; onLayout?: (e: LayoutChangeEvent) => void; children: ReactNode }) {
  const { ride } = useHeldKeyboard(useLift());
  return (
    <Reanimated.View style={[style, ride]} pointerEvents="box-none" onLayout={onLayout}>
      {children}
    </Reanimated.View>
  );
}

/** The home indicator's inset the composer keeps under it, which the keyboard covers already: it lifts that much less. */
export function useLift() {
  return Math.max(0, useSafeAreaInsets().bottom - 8);
}

/** How far from the newest row, in points, the jump back to it shows. */
const AWAY = 200;
/** The rows the list opens with, and adds at a time as the reader scrolls up. */
const PAGE = 12;

const cellOf = (measured: (id: string, y: number) => void) =>
  function Cell({ item, onLayout, style, children }: { item: Line; onLayout?: (event: LayoutChangeEvent) => void; style?: StyleProp<ViewStyle>; children: ReactNode }) {
    return <View onLayout={(e) => (onLayout?.(e), measured(item.id, e.nativeEvent.layout.y))} style={style}>{children}</View>;
  };

const Centered = ({ children }: { children: React.ReactNode }) => <View style={[styles.page, { alignItems: "center", justifyContent: "center", gap: space(2), padding: space(6) }]}>{children}</View>;

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: color.background },
  // A wrapper with no colour of its own, so Fabric flattens it and the list stays the screen's first native view [D91].
  fill: { flex: 1 },
  float: { position: "absolute", left: 0, right: 0, bottom: 0 },
  jump: { position: "absolute", bottom: "100%", alignSelf: "center" },
  round: { width: 40, height: 40, borderRadius: 20, alignItems: "center", justifyContent: "center", overflow: "hidden" },
  // The desktop's COLUMN, px-4. Each row's gap is above it (Row.tsx).
  content: { paddingHorizontal: space(4), paddingTop: space(8) },
  // The list's: the thread's pb-8 under the newest row, filling the list so a short chat sits at the bottom.
  rows: { flexGrow: 1, paddingHorizontal: space(4), paddingBottom: space(8) },
  // The spacer over the first row takes the room a short chat leaves, so its rows sit at the bottom.
  grow: { flexGrow: 1 },
  muted: { ...text.sm, color: color.mutedForeground, textAlign: "center" },
  banner: { padding: space(3), gap: space(2), alignItems: "center", borderBottomWidth: 1, borderBottomColor: color.border },
});
