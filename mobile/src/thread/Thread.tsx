import { type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { FlatList, type LayoutChangeEvent, type NativeScrollEvent, type NativeSyntheticEvent, Pressable, type StyleProp, StyleSheet, Text, View, type ViewStyle } from "react-native";
import { KeyboardChatScrollView } from "react-native-keyboard-controller";
import Reanimated, { type SharedValue, useAnimatedStyle, useDerivedValue, useSharedValue } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ArrowDown } from "../../../app/ui/src/icons";
import { Skeleton, Spinning } from "../Loader";
import { DialogButton } from "../Button";
import { Reveal, TopFade, useReveal } from "../kit";
import { Glass } from "../Glass";
import { haptic } from "../haptics";
import type { Session } from "../../../app/shared/thread";
import { datedMessages } from "../../../app/shared/words";
import { computers, lists, older, openThread, rememberThreadPlace, thread, threadMacNow, threadPlace } from "../mac/mac";
import { pageTint } from "../lists/ground";
import { findSpaceFor } from "../lists/layout";
import { macNow, request, shownStream } from "../link";
import { Composer } from "../compose/Composer";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import type { Screens } from "../mac/MacScreens";
import { sheetHeld, useHeldKeyboardStyle, useReduceTransparency } from "../sheets/Sheet";
import { Sheets } from "../sheets/Sheets";
import type { Paired } from "../mac/Drawer";
import { useDown } from "../compose/Live";
import type { Mac } from "../../modules/link";
import { color, space, text } from "../theme";
import { cameUnder, type Line, lineMaker, withSetup, workKey } from "../../../app/shared/lines";
import { FindBar, findGoTo, finding } from "./Find";
import { DrawBoundary, Row } from "./Row";
import { SentBubbles } from "./rows/message";
import { useStarting } from "../start/starting";
import { RetryLine } from "./rows/work";
import { Trouble } from "../pair/PairCard";

/** The open session's thread, read only: its rows as the desktop draws them; what waits on you is in the composer's place [D104]. */
export function Thread({ navigation, route, paired, onConnect }: NativeStackScreenProps<Screens, "thread"> & { paired: Paired; onConnect: (mac: Mac) => void }) {
  const { id, mac } = route.params;
  const pk = mac ?? macNow();
  const key = `${pk}\n${id}`;
  useEffect(() => navigation.addListener("focus", () => openThread(id, pk)), [navigation, id, pk]);
  const now = useSyncExternalStore(thread.subscribe, thread.get);
  // Its rows as last held stay while the computer follows another thread over it (a worker's, in the Workers sheet).
  const held = useRef<typeof now>(null);
  if (now?.id === id && threadMacNow() === pk) held.current = now;
  const open = held.current;
  // Keep iOS 26/27 scrollEdgeEffects hidden synchronously before the push animation begins so UIKit never flashes an
  // inverted-scrollview progressive blur across the thread.
  const flat = useReduceTransparency();
  useLayoutEffect(() => {
    navigation.setOptions({ scrollEdgeEffects: { top: "hidden", bottom: "hidden" } });
  }, [flat, navigation]);
  useSeen(open?.status === "missing" ? undefined : open?.id);
  const pad = useSharedValue(pads.get(key) ?? 84);
  const find = useSyncExternalStore(finding.subscribe, finding.get) === id;
  const measured = useCallback((height: number) => {
    pad.value = height;
    if (!find) pads.set(key, height);
  }, [find, key, pad]);
  const top = useSafeAreaInsets().top;
  // The floating bar's height: the oldest row starts under it.
  const head = top + 52;
  const session = open?.session ?? null;
  // New chat's start, its session not on the Mac yet: opening till it is, its message shown; given back, New chat again.
  const start = useStarting(id, session, (where) => navigation.replace("start", where));
  const status = (start && !session && open?.status !== "ready" ? null : open?.status) ?? "loading";
  // A lost link says so in the strip over the composer, Reconnecting and then, if it doesn't come back, Try again [D32].
  useDown(id, pk, paired, onConnect);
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
    <View style={[styles.fill, { backgroundColor: bg }]}>
      {/* Non-scroll first subview prevents UIKit from auto-attaching UIScrollEdgeEffect blur to the inverted FlatList during push. */}
      <View collapsable={false} style={{ height: 0 }} />
      {/* Its rows as last seen stay under the reason they're no longer live. */}
      {session && problem && (
        <View style={[styles.banner, { paddingTop: head }]}>
          <Text style={styles.muted}>{problem}</Text>
          {again}
        </View>
      )}
      {session ? (
        <Rows key={`${key}\n${flat}`} flat={flat} mac={pk} session={session} pad={pad} head={problem ? 0 : head} />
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
      {/* The composer floats over the thread's end, glass, the rows scrolling under it; it rides the keyboard frame by frame. */}
      {status !== "missing" && (
        <Sticky style={styles.float} onLayout={(e) => measured(e.nativeEvent.layout.height)}>
          {/* Find takes the composer's place while open, as Safari's find on page; the composer stays, hidden. */}
          {find && session && <FindBar id={id} session={session} />}
          <View style={find ? { display: "none" } : undefined}>
            <DrawBoundary summary="The composer couldn’t be shown">
              <Composer key={key} id={id} onHeight={find ? undefined : measured} />
            </DrawBoundary>
          </View>
        </Sticky>
      )}
      {/* A sheet that throws leaves the thread standing (it draws nothing of its own while shut). */}
      <DrawBoundary summary="This sheet couldn’t be shown">
        <Sheets
          id={id}
          onOpen={(to, title) => {
            openThread(to, pk);
            navigation.push("thread", { id: to, title, mac: pk });
          }}
        />
      </DrawBoundary>
    </View>
  );
}

/**
 * The open session is read up to the end its row shows, as the desktop's sidebar/seen.ts: on opening it, on each
 * later end while it stays open, and again once signed in after a lost stream. That clears its dot here and on the Mac.
 */
function useSeen(id: string | undefined) {
  const finished = useSyncExternalStore(lists.subscribe, () => {
    const row = id ? lists.get().rows.find((each) => each.id === id) : undefined;
    // A mockup's news is seen in its tab on the Mac, as the desktop's sidebar/seen.ts [mockup-rebuild D7].
    return row ? (row.finished ?? 0) : -1;
  });
  const conn = useSyncExternalStore(lists.subscribe, () => (lists.get().ready ? shownStream() : -1));
  useEffect(() => {
    if (id && finished >= 0 && conn >= 0) seen(id, finished);
  }, [id, finished, conn]);
}

/** Per chat: the `seen` on its way, and the latest end asked for meanwhile, so an older one never lands last. */
const seenGoing = new Map<string, number | null>();
function seen(id: string, finished: number) {
  if (seenGoing.has(id)) return void seenGoing.set(id, finished);
  seenGoing.set(id, null);
  try {
    request({ op: "run", args: ["seen", id, String(finished)] }, (reply) => {
      const next = seenGoing.get(id);
      seenGoing.delete(id);
      // The stream ended: nothing more on it; the hook sends again once signed in.
      if (reply.error !== "closed" && next != null && next !== finished) seen(id, next);
    });
  } catch {
    // Not connected: sent again once signed in.
    seenGoing.delete(id);
  }
}

/** Rows of a session, newest at the bottom; scrolling up past the first loads the page before it. */
function Rows({ flat, mac, session, onOlder = older, pad, head = 0 }: { flat: boolean; mac: string; session: Session; onOlder?: () => void; /** The composer's height over the newest row. */ pad: SharedValue<number>; /** The floating bar over the oldest row. */ head?: number }) {
  const make = useMemo(lineMaker, []);
  const [back] = useState(() => {
    const saved = threadPlace(mac, session.id);
    return saved?.flat === flat ? saved : undefined;
  });
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => back?.opened ?? new Set());
  const turns = useMemo(() => new Map(session.turns.map((t) => [t.id, t])), [session.turns]);
  const work = useMemo(() => new Map((session.work ?? []).map((w) => [w.turnId, w])), [session.work]);
  const lines = useMemo(() => setupRow(make(session.items, turns, work, opened), session), [make, session.items, turns, work, opened, session.setup, session.id]);
  const dated = useMemo(() => datedMessages(session.items), [session.items]);
  const lift = useLift();
  const frozen = useDerivedValue(() => sheetHeld.value > 0);
  const list = useRef<FlatList<Line>>(null);
  const retried = useRef(0);
  const atEnd = useRef(!back);
  // The reader's distance from the end, and when the first row last changed (an older page came in above).
  const fromEnd = useRef(0);
  const top = useRef<{ id: string; at: number; session?: Session }>({ id: "", at: 0 });
  const height = useRef(0);
  const view = useRef(0);
  const inset = useRef(0);
  const follow = useRef(!back);
  const held = useRef(false);
  const from = useRef(back?.from ?? 0);
  const seen = useRef((back?.rows ?? 1) - 1);
  const first = useRef<Line | undefined>(undefined);
  const offsets = useRef(new Map<string, number>());
  const viewed = useRef(({ viewableItems }: { viewableItems: { item: Line; index?: number }[] }) => {
    first.current = viewableItems[0]?.item;
    seen.current = Math.max(0, ...viewableItems.map((each) => each.index ?? 0));
  });
  const [away, setAway] = useState(back?.away ?? false);
  const current = useRef({ session, opened, away });
  current.current = { session, opened, away };
  useLayoutEffect(() => () => {
    const { session, opened, away } = current.current;
    const following = flat ? atEnd.current : from.current < 40;
    const id = first.current?.id;
    const y = id === undefined ? undefined : offsets.current.get(id);
    const anchor = flat && id !== undefined && y !== undefined ? { id, offset: from.current - y } : back?.anchor;
    rememberThreadPlace(mac, session, following ? undefined : { from: from.current, rows: seen.current + 1, opened, flat, away, anchor });
  }, [flat, mac]);
  // At the newest row as the inset changes (the composer measured, or grown, after the list): still there after.
  const onInset = useCallback(
    (e: { top: number; bottom: number }) => {
      inset.current = flat ? e.bottom : e.top;
      if (flat ? atEnd.current : follow.current && !held.current) toEnd();
    },
    [flat],
  );
  const settle = ({ nativeEvent: e }: NativeSyntheticEvent<NativeScrollEvent>) => {
    held.current = false;
    follow.current = e.contentOffset.y + e.contentInset.top < 40;
  };
  const [opening] = useState(() => ({ x: 0, y: from.current }));
  const room = useAnimatedStyle(() => ({ height: pad.value }));
  const [pinned, setPinned] = useState(!back);
  const [placed, setPlaced] = useState(!flat || Boolean(back && !back.anchor));
  const [scrolled, setScrolled] = useState(false);
  const end = () => (flat ? Math.max(0, height.current - view.current + inset.current) : -inset.current);
  const toEnd = () => list.current?.scrollToOffset({ offset: end(), animated: false });
  const reveal = useReveal(list, flat, inset, from, follow);
  const data = useMemo(() => (flat ? lines : lines.slice().reverse()), [lines, flat]);
  const smooth = !flat && pinned;
  const target = useRef(back?.anchor);
  const targetOffset = useRef<number | null>(null);
  const Cell = useMemo(() => (flat ? cellOf((id, y) => {
    offsets.current.set(id, y);
    if (target.current?.id !== id) return;
    targetOffset.current = Math.max(0, y + target.current.offset);
    list.current?.scrollToOffset({ offset: targetOffset.current, animated: false });
    if (Math.abs(from.current - targetOffset.current) < 1) (target.current = undefined, setPlaced(true));
  }) : undefined), [flat]);
  const hasAnchor = back?.anchor && data.some((line) => line.id === back.anchor?.id);
  const drawn = useRef(lines);
  const fresh = useMemo(() => {
    const came = smooth ? cameUnder(drawn.current, lines) : [];
    drawn.current = lines;
    return new Set(came);
  }, [lines]);
  useFindGoTo(session.id, lines, flat, list, setOpened, () => (follow.current = false));
  // One function for the list's life, so a row whose line is the same skips a redraw as a reply streams.
  const toggle = useCallback(
    (id: string) =>
      setOpened((was) => {
        const next = new Set(was);
        next.has(id) ? next.delete(id) : next.add(id);
        return next;
      }),
    [],
  );
  const newestTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(newestTimer.current), []);
  const newest = useCallback(() => {
    [follow.current, held.current] = [true, true];
    clearTimeout(newestTimer.current);
    newestTimer.current = setTimeout(() => (held.current = false), 600);
    const offset = flat ? Math.max(0, height.current - view.current + inset.current) : -inset.current;
    list.current?.scrollToOffset({ offset, animated: true });
  }, [flat]);
  const loading = session.before != null ? <Spinning style={{ padding: space(4) }} words="Loading older messages…" /> : undefined;
  const sent = useMemo(
    () => (
      <>
        <SentBubbles id={session.id} session={session} onSent={newest} />
        <RetryLine id={session.id} />
      </>
    ),
    [session, newest],
  );
  const invertedHeader = useMemo(
    () => (
      <>
        {sent}
        <Reanimated.View style={room} />
      </>
    ),
    [sent, room],
  );
  // shortcut: two list paths because iOS 27.2 does not draw a flipped scroll view under Reduce Transparency, move to one non-inverted path when the thread list is next reworked
  const shape = flat
    ? {
        // Oldest first, opening at the end and following new rows while the reader is there; a page put on top keeps the row being read in place.
        contentContainerStyle: [styles.content, styles.flat, { paddingTop: head }],
        maintainVisibleContentPosition: placed ? { minIndexForVisible: 0 } : undefined,
        onScroll: ({ nativeEvent: e }: NativeSyntheticEvent<NativeScrollEvent>) => {
          from.current = e.contentOffset.y;
          fromEnd.current = e.contentSize.height - e.contentOffset.y;
          const left = fromEnd.current - e.layoutMeasurement.height + inset.current;
          if (!placed) {
            const reached = targetOffset.current === null ? !hasAnchor && left <= 1 : Math.abs(from.current - targetOffset.current) < 1;
            if (reached) (target.current = undefined, setPlaced(true));
            return;
          }
          atEnd.current = left < 40;
          setAway(left > AWAY);
        },
        // The list taller or shorter keeps the newest row in sight (the keyboard and the composer inset it instead).
        onLayout: (e: LayoutChangeEvent) => {
          view.current = e.nativeEvent.layout.height;
          if (!placed && height.current > 0 && height.current + inset.current <= view.current) setPlaced(true);
          if (atEnd.current) toEnd();
        },
        onContentSizeChange: (_w: number, h: number) => {
          const grew = h - height.current;
          height.current = h;
          if (!placed && h + inset.current <= view.current) setPlaced(true);
          if (data[0]?.id !== top.current.id) top.current = { id: data[0]?.id, at: Date.now(), session };
          if (atEnd.current || (!placed && !hasAnchor)) toEnd();
          else if (!placed) return;
          // The list's own shift misses a page's rows it draws a moment later (it anchors on their placeholder): for a second, the reader stays as far from the end.
          else if (Date.now() - top.current.at < 1000) {
            // But news from the Mac meanwhile grew below the reader, whom the list keeps in place: as far from the new end, then.
            if (session !== top.current.session) {
              top.current.session = session;
              fromEnd.current += grew;
            } else list.current?.scrollToOffset({ offset: h - fromEnd.current, animated: false });
          }
        },
        // A touch ends that second: a row the reader opens grows below them, which the list's own shift keeps right.
        onTouchStart: () => (top.current.at = 0),
        onScrollBeginDrag: () => setScrolled(true),
        onStartReached: scrolled ? () => void onOlder() : undefined,
        onStartReachedThreshold: 0.5,
        ListHeaderComponent: loading,
        ListFooterComponent: sent,
      }
    : {
        inverted: true,
        onScroll: ({ nativeEvent: e }: NativeSyntheticEvent<NativeScrollEvent>) => {
          const left = e.contentOffset.y + e.contentInset.top;
          from.current = left;
          setPinned(left < 40);
          setAway(left > AWAY);
          if (follow.current && !held.current && Math.abs(left) > 2 && left < 40) list.current?.scrollToOffset({ offset: -e.contentInset.top, animated: false });
        },
        onScrollBeginDrag: () => void (clearTimeout(newestTimer.current), (held.current = true)),
        onScrollEndDrag: (e: NativeSyntheticEvent<NativeScrollEvent>) => void (e.nativeEvent.velocity?.y ? undefined : settle(e)),
        onMomentumScrollEnd: settle,
        contentContainerStyle: [styles.content, { paddingBottom: head }],
        maintainVisibleContentPosition: pinned ? undefined : { minIndexForVisible: 1 },
        onEndReached: () => void onOlder(),
        onEndReachedThreshold: 0.5,
        ListFooterComponent: loading,
        ListHeaderComponent: invertedHeader,
      };
  const gap = space(2);
  const jumpAt = useAnimatedStyle(() => ({ transform: [{ translateY: -pad.value - gap }] }));
  const keyOf = useCallback((line: Line) => line.id, []);
  const datedRef = useRef(dated);
  const freshRef = useRef(fresh);
  datedRef.current = dated;
  freshRef.current = fresh;
  const renderRow = useCallback(({ item }: { item: Line }) => <Row line={item} onToggle={toggle} dated={datedRef.current.has(item.id)} fresh={freshRef.current.has(item.id)} session={session.id} mac={mac} />, [toggle, session.id, mac]);
  const renderScroll = useCallback((props: any) => <KeyboardChatScrollView {...props} contentOffset={opening} inverted={!flat} offset={lift} extraContentPadding={flat ? pad : undefined} keyboardLiftBehavior="whenAtEnd" freeze={frozen} onContentInsetChange={onInset} />, [opening, flat, lift, pad, frozen, onInset]);
  return (
    <View style={styles.fill}>
      <Reveal value={reveal}><FlatList
        ref={list}
        style={[styles.page, !placed && data.length > 0 && { opacity: 0 }]}
        contentInsetAdjustmentBehavior="never"
        automaticallyAdjustContentInsets={false}
        data={data}
        onViewableItemsChanged={viewed.current}
        initialNumToRender={back ? Math.max(10, back.rows + 2) : 12}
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
        {...shape}
      /></Reveal>
      {away && (
        <Sticky style={styles.jump}>
          {/* Just over the composer, as it grows. */}
          <Reanimated.View style={jumpAt}>
            <Pressable accessibilityRole="button" accessibilityLabel="Jump to the newest" onPress={() => (haptic.soft(), newest())}>
              <Glass interactive style={styles.round}>
                <ArrowDown width={17} height={17} color={color.foreground} />
              </Glass>
            </Pressable>
          </Reanimated.View>
        </Sticky>
      )}
    </View>
  );
}

/**
 * Find's go-to (Find.tsx): the row that holds the item, its work fold or group opened first where it is shut away,
 * brought to the middle of the list.
 */
function useFindGoTo(id: string, lines: Line[], flat: boolean, list: React.RefObject<FlatList<Line> | null>, setOpened: (open: (was: ReadonlySet<string>) => ReadonlySet<string>) => void, away: () => void) {
  const target = useSyncExternalStore(findGoTo.subscribe, findGoTo.get);
  const done = useRef(0);
  useEffect(() => {
    if (!target || target.id !== id || done.current === target.at) return;
    const at = lines.findIndex((line) => holds(line, target.item));
    const line = lines[at];
    if (line?.type === "group" && !line.open && line.item.id !== target.item) return setOpened((was) => new Set(was).add(line.id));
    if (!line) {
      // In a finished turn's folded work: opened, the next lines hold it.
      const fold = target.turn ? workKey(target.turn) : null;
      if (fold && lines.some((each) => each.id === fold && each.type === "work" && each.open === false)) setOpened((was) => new Set(was).add(fold));
      else done.current = target.at;
      return;
    }
    done.current = target.at;
    away();
    const index = flat ? at : lines.length - 1 - at;
    list.current?.scrollToIndex({ index, viewPosition: 0.5, animated: true });
  }, [target, lines]);
}

const holds = (line: Line, item: string) =>
  line.type === "group" ? line.item.id === item || line.members.some((each) => each.id === item) : line.type === "item" ? line.item.id === item || Boolean(line.batch?.some((each) => each.id === item)) : false;

/** Composer heights for the first frame, before the composer lays out. */
const pads = new Map<string, number>();

/** Rides the keyboard frame by frame, as KeyboardStickyView; held where it is while a sheet is up (sheetHeld). */
function Sticky({ style, onLayout, children }: { style: StyleProp<ViewStyle>; onLayout?: (e: LayoutChangeEvent) => void; children: ReactNode }) {
  const ride = useHeldKeyboardStyle(useLift());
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

const cellOf = (measured: (id: string, y: number) => void) =>
  function Cell({ item, onLayout, style, children }: { item: Line; onLayout?: (event: LayoutChangeEvent) => void; style?: StyleProp<ViewStyle>; children: ReactNode }) {
    return <View onLayout={(e) => (onLayout?.(e), measured(item.id, e.nativeEvent.layout.y))} style={style}>{children}</View>;
  };

/** The worktree's setup row under its input (app/shared/lines.ts); before its input is in (a start still setting up, or one that failed doing it), the newest row. */
const setupRow = (rows: Line[], session: Session): Line[] =>
  session.setup?.after === null ? [...rows, { type: "setup", id: `${session.id}:setup`, gap: rows.length ? "turn" : "first", setup: session.setup }] : withSetup(rows, session.id, session.setup);

function Centered({ children }: { children: React.ReactNode }) {
  return <View style={[styles.page, { alignItems: "center", justifyContent: "center", gap: space(2), padding: space(6) }]}>{children}</View>;
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: color.background },
  // A wrapper with no colour of its own, so Fabric flattens it and the list stays the screen's first native view [D91].
  fill: { flex: 1 },
  float: { position: "absolute", left: 0, right: 0, bottom: 0 },
  jump: { position: "absolute", left: 0, right: 0, bottom: 0, alignItems: "center" },
  round: { width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center", overflow: "hidden" },
  // The desktop's COLUMN, px-4, and the thread's pb-8 under the newest row: the list is inverted, so its top here.
  // Each row's gap is above it (Row.tsx).
  content: { paddingHorizontal: space(4), paddingTop: space(8) },
  // Not inverted: the pb-8 under the newest row, a short thread at the bottom as the inverted one.
  flat: { paddingTop: 0, paddingBottom: space(8), flexGrow: 1, justifyContent: "flex-end" },
  muted: { ...text.sm, color: color.mutedForeground, textAlign: "center" },
  banner: { padding: space(3), gap: space(2), alignItems: "center", borderBottomWidth: 1, borderBottomColor: color.border },
});
