// A session's Mockups board, from its thread's cards or its tab: the desktop's canvas on the whole screen, upright or
// turned, with one round's designs live on it. Its chat is the thread itself, where the comments wait.
import { type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Modal, Platform, Pressable, ScrollView, type ScrollViewInstance, StyleSheet, Text, View } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import Animated, { FadeIn } from "react-native-reanimated";
import { SafeAreaProvider, useSafeAreaInsets } from "react-native-safe-area-context";
import { featureId, features, statusWords } from "../../../app/shared/board";
import { boardStatus, isDrawn, lastRound } from "../../../app/shared/mockup";
import { roundsShown } from "../../../app/shared/rounds";
import { TAB_NAMES } from "../../../app/shared/tabs";
import { Check, ChevronDown, X } from "../../../app/ui/src/icons";
import { Asks } from "../Asks";
import { haptic } from "../haptics";
import { Spinning } from "../Loader";
import { thread } from "../mac/mac";
import { Toggle } from "../menu";
import { color, fontWeight, radius, shadow, space, text, touch } from "../theme";
import { Canvas, type Place } from "../thread/Canvas";
import { act, useConnected } from "../thread/design";
import { capsule, PullDown, Tool } from "../thread/design-tools";
import { Play } from "../thread/Play";
import { setKey, useRoundDesigns } from "../thread/rows/board";
import { useThreadSession } from "../thread/session-context";
import { useSheetHold } from "./hold";
import { st } from "./Sheet";

const RECONNECTING = "Reconnecting to your computer…";

type BoardProps = { id: string; feature?: number; round?: number; onClose: () => void };

/** The board, at `feature` or the one being worked on, and at `round` or the newest; it says when it's loading, gone, failed to load or out of reach. */
export function BoardSheet({ onClose, ...props }: BoardProps) {
  const [visible, setVisible] = useState(true);
  useSheetHold();
  return (
    <Modal visible={visible} animationType="slide" presentationStyle="fullScreen" supportedOrientations={["portrait", "landscape"]} onRequestClose={onClose} onDismiss={onClose}>
      <GestureHandlerRootView style={s.screen}>
        <SafeAreaProvider>
          <Shown {...props} onClose={() => (Platform.OS === "ios" ? setVisible(false) : onClose())} />
          <Asks />
        </SafeAreaProvider>
      </GestureHandlerRootView>
    </Modal>
  );
}

function Shown({ id, feature, round: at, onClose }: BoardProps) {
  const open = useSyncExternalStore(thread.subscribe, () => (thread.get()?.id === id ? thread.get() : null));
  const { mac } = useThreadSession();
  const connected = useConnected();
  const [shown, setShown] = useState(feature);
  // An older round the user chose, else the newest.
  const [older, setOlder] = useState(at);
  const [choosing, setChoosing] = useState(false);
  /** The design played; not `open` as it closes, when the canvas has its page back. */
  const [play, setPlay] = useState<{ frame: string; open: boolean } | null>(null);
  const places = useRef(new Map<string, Place>()).current;
  const all = features(open?.session?.board);
  const board = all.find((each) => featureId(each) === shown) ?? open?.session?.board ?? null;
  const rounds = roundsShown(board), last = lastRound(board);
  const round = older && rounds.includes(older) ? older : last;
  const designs = useRoundDesigns(board, round);
  // Held or paused, its designer draws nothing now.
  const going = rounds.find((each) => isDrawn(board, each));
  const held = useRoundDesigns(board, going ?? last).some((each) => each.held);
  // Its work ended since it was last looked at: now it has been.
  const unseen = board?.unseen && connected ? featureId(board) : null;
  useEffect(() => void (unseen !== null && act(mac, id, { verb: "seen", feature: unseen })), [mac, id, unseen]);

  if (!board) {
    const loading = !open || open.status === "loading";
    const failed = open?.status === "error" || open?.status === "missing";
    const words = loading ? (connected ? undefined : RECONNECTING) : failed ? "Couldn't load the board. Try again when your computer is back." : "No board yet. When an agent draws mockups in this chat, they show here.";
    return (
      <>
        <View style={s.empty}>
          {loading && <Spinning words="Loading the board" />}
          {words ? <Text style={s.words}>{words}</Text> : null}
        </View>
        <Bar title={TAB_NAMES.mockups} onClose={onClose} />
      </>
    );
  }

  const drawing = held ? undefined : going;
  const set = (each: number) => setKey(id, featureId(board), each);
  const toRound = (next: number) => setOlder(next === last ? undefined : next);
  const status = boardStatus(board);
  const why = status.phase === "stopped" && status.failed ? board.agents.findLast((agent) => agent.state === "failed")?.line : undefined;
  const sets = all.length > 1 && all.map((each) => (
    <Toggle key={featureId(each)} label={`${each.title || TAB_NAMES.mockups} · ${statusWords(boardStatus(each))}`} isOn={each === board} onIsOnChange={() => each !== board && (setShown(featureId(each)), setOlder(undefined))} />
  ));
  return (
    <>
      {designs.length ? (
        <Canvas key={set(round)} board={board} round={round} designs={designs} set={set(round)} places={places} playing={!!play?.open} onPlay={(frame) => setPlay({ frame, open: true })} onRound={toRound} onChat={onClose} />
      ) : (
        <View style={s.empty}>{round === going ? <Spinning words={`Drawing round ${round}`} /> : null}</View>
      )}
      <Bar title={board.title || TAB_NAMES.mockups} status={connected ? statusWords(status) : RECONNECTING} sets={sets} why={why} onClose={onClose}>
        {rounds.length > 1 ? <RoundButton round={round} drawing={drawing} open={choosing} onPress={() => setChoosing(true)} /> : null}
      </Bar>
      {choosing ? <RoundMenu rounds={rounds} round={round} drawing={drawing} onRound={toRound} onClose={() => setChoosing(false)} /> : null}
      {play ? <Play board={board} round={round} playing={play.frame} visible={play.open} onTurn={(next, frame) => (toRound(next), setPlay({ frame, open: true }))} onClose={() => setPlay(Platform.OS === "ios" ? { ...play, open: false } : null)} onClosed={() => setPlay(null)} /> : null}
    </>
  );
}

/** Over the canvas: the rounds, the set shown, which opens the list of them where the chat has several, and Close. */
function Bar({ title, status, sets, why, onClose, children }: { title: string; status?: string; sets?: ReactNode; why?: string; onClose: () => void; children?: ReactNode }) {
  const name = (
    <View style={[capsule, s.title]}>
      <View style={s.titled}>
        <Text style={s.name} numberOfLines={1} maxFontSizeMultiplier={1.1}>{title}</Text>
        {status ? <Text style={s.status} numberOfLines={1} maxFontSizeMultiplier={1.1}>{status}</Text> : null}
      </View>
      {sets ? <ChevronDown width={14} height={14} color={color.mutedForeground} /> : null}
    </View>
  );
  const says = [title, status].filter(Boolean).join(", ");
  // The title is in the screen's middle, as in iOS's own bar: both sides are as wide as the wider one, and give that up
  // first where a long title needs the room.
  const { top, left, right } = useSafeAreaInsets();
  return (
    <View pointerEvents="box-none" style={[s.over, { paddingTop: top, paddingHorizontal: Math.max(left, right) }]}>
      <View pointerEvents="box-none" style={s.bar}>
        {children ?? <View style={[s.even, { width: touch }]} />}
        <View pointerEvents="box-none" style={s.middle}>
          {sets ? <PullDown label={says} items={sets}>{name}</PullDown> : <View accessible accessibilityRole="header" accessibilityLabel={says}>{name}</View>}
        </View>
        {children ? <View pointerEvents="none" accessibilityElementsHidden style={[s.even, s.twin]}><View style={s.lessClose}>{children}</View></View> : null}
        <Tool icon={X} label="Close" onPress={onClose} />
      </View>
      {why ? <Text accessibilityRole="alert" style={[st.error, s.why]}>{why}</Text> : null}
    </View>
  );
}

/** The round shown, with a spinner while it's the one being drawn. */
function RoundButton({ round, drawing, open, onPress }: { round: number; drawing?: number; open: boolean; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={roundName(round, drawing)} accessibilityState={{ expanded: open }} onPress={() => (haptic.select(), onPress())} style={({ pressed }) => [capsule, s.rounds, (pressed || open) && s.pressed]}>
      <Text style={s.round} maxFontSizeMultiplier={1.1}>Round {round}</Text>
      {round === drawing ? <Spinning /> : null}
      <ChevronDown width={14} height={14} color={color.mutedForeground} />
    </Pressable>
  );
}

const roundName = (round: number, drawing?: number) => `Round ${round}${round === drawing ? ", being drawn" : ""}`;

/** Under it, all of them. Not kit.tsx's Menu: iOS holds a see-through Modal upright. */
function RoundMenu({ rounds, round, drawing, onRound, onClose }: { rounds: number[]; round: number; drawing?: number; onRound: (round: number) => void; onClose: () => void }) {
  const inset = useSafeAreaInsets();
  const list = useRef<ScrollViewInstance>(null);
  return (
    <View accessibilityViewIsModal onAccessibilityEscape={onClose} style={[s.menuOver, { paddingTop: inset.top + space(1) + touch + space(1.5), paddingBottom: Math.max(inset.bottom, space(4)), paddingLeft: inset.left + space(4) }]}>
      <Pressable accessibilityRole="button" accessibilityLabel="Close" style={StyleSheet.absoluteFill} onPressIn={onClose} onPress={onClose} />
      <Animated.View entering={FadeIn.duration(140)} accessibilityRole="menu" style={s.menu}>
        <ScrollView ref={list} style={s.scroll} contentContainerStyle={s.items} alwaysBounceVertical={false}>
          {rounds.map((each) => (
            <Pressable key={each} accessibilityRole="menuitem" accessibilityLabel={roundName(each, drawing)} accessibilityState={{ checked: each === round }} onLayout={each === round ? ({ nativeEvent: { layout } }) => list.current?.scrollTo({ y: layout.y - 2 * touch, animated: false }) : undefined} onPress={() => (haptic.select(), onRound(each), onClose())} style={({ pressed }) => [s.item, pressed && s.pressed]}>
              <Text style={s.itemText}>Round {each}</Text>
              {each === drawing ? <Spinning /> : null}
              <View style={s.mark}>{each === round ? <Check width={16} height={16} color={color.foreground} /> : null}</View>
            </Pressable>
          ))}
        </ScrollView>
      </Animated.View>
    </View>
  );
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: color.ground },
  empty: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "center", gap: space(3), paddingHorizontal: space(8) },
  words: { ...text.label, color: color.mutedForeground, textAlign: "center" },
  over: { position: "absolute", top: 0, left: 0, right: 0 },
  bar: { flexDirection: "row", alignItems: "center", paddingTop: space(1), paddingHorizontal: space(4) },
  middle: { flexShrink: 1, marginHorizontal: "auto", paddingHorizontal: space(2), alignItems: "center" },
  // Before the title gives up any of its own.
  even: { flexShrink: 1e6 },
  // As wide as the round button is wider than Close.
  twin: { flexDirection: "row", overflow: "hidden", opacity: 0 },
  lessClose: { marginRight: -touch },
  title: { height: touch, maxWidth: "100%", flexDirection: "row", alignItems: "center", gap: space(1.5), paddingHorizontal: space(3) },
  titled: { flexShrink: 1, alignItems: "center" },
  name: { ...text.label, fontWeight: fontWeight.medium, color: color.foreground },
  status: { ...text.xs, color: color.mutedForeground },
  why: { textAlign: "center", marginTop: space(2), marginHorizontal: space(6) },
  rounds: { height: touch, flexDirection: "row", alignItems: "center", gap: space(1.5), paddingHorizontal: space(3.5) },
  round: { ...text.label, fontWeight: fontWeight.medium, color: color.foreground },
  pressed: { backgroundColor: color.fill },
  menuOver: { ...StyleSheet.absoluteFill, alignItems: "flex-start" },
  menu: { flexShrink: 1, minWidth: 200, borderRadius: radius.menu, backgroundColor: color.popover, borderWidth: StyleSheet.hairlineWidth, borderColor: color.popoverEdge, boxShadow: shadow.overlay },
  scroll: { flexGrow: 0, borderRadius: radius.menu },
  items: { padding: space(1) },
  item: { flexDirection: "row", alignItems: "center", gap: space(2), minHeight: touch, paddingLeft: space(3), paddingVertical: space(2), borderRadius: radius.menuItem },
  itemText: { flex: 1, fontSize: 16, color: color.foreground },
  mark: { width: 36, alignItems: "center" },
});
