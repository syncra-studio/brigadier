// A session's Mockups board, from its thread's cards or its tab: the desktop's canvas on the whole screen, upright or
// turned, with one round's designs live on it. Its chat is the thread itself, where the comments wait.
import { type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Modal, Platform, Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { featureId, features, statusWords } from "../../../app/shared/board";
import { boardStatus, isDrawn, lastRound } from "../../../app/shared/mockup";
import { roundsShown } from "../../../app/shared/rounds";
import { TAB_NAMES } from "../../../app/shared/tabs";
import { ChevronDown, X } from "../../../app/ui/src/icons";
import { Asks } from "../Asks";
import { haptic } from "../haptics";
import { Spinning } from "../Loader";
import { ROW_TEXT } from "../mac/Computer";
import { thread } from "../mac/mac";
import { Toggle } from "../menu";
import { color, fontWeight, radius, space, text, touch } from "../theme";
import { Canvas, type Place } from "../thread/Canvas";
import { act, show, useConnected } from "../thread/design";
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
  const toRound = (next: number, frame?: string) => {
    if (frame) show(set(next), frame);
    setOlder(next === last ? undefined : next);
  };
  const status = boardStatus(board);
  const why = status.phase === "stopped" && status.failed ? board.agents.findLast((agent) => agent.state === "failed")?.line : undefined;
  const sets = all.length > 1 && all.map((each) => (
    <Toggle key={featureId(each)} label={`${each.title || TAB_NAMES.mockups} · ${statusWords(boardStatus(each))}`} isOn={each === board} onIsOnChange={() => each !== board && (setShown(featureId(each)), setOlder(undefined))} />
  ));
  return (
    <>
      {designs.length ? (
        <Canvas key={set(round)} board={board} round={round} designs={designs} set={set(round)} places={places} playing={!!play?.open} onPlay={(frame) => (show(set(round), frame), setPlay({ frame, open: true }))} onRound={toRound} onChat={onClose} />
      ) : (
        <View style={s.empty}>{round === going ? <Spinning words={`Drawing round ${round}`} /> : null}</View>
      )}
      <Bar title={board.title || TAB_NAMES.mockups} status={connected ? statusWords(status) : RECONNECTING} sets={sets} why={why} onClose={onClose}>
        {rounds.length > 1 ? <Rounds rounds={rounds} round={round} drawing={drawing} onRound={toRound} /> : null}
      </Bar>
      {play ? <Play board={board} round={round} playing={play.frame} visible={play.open} onTurn={(next, frame) => (toRound(next, frame), setPlay({ frame, open: true }))} onClose={() => setPlay(Platform.OS === "ios" ? { ...play, open: false } : null)} onClosed={() => setPlay(null)} /> : null}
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
  return (
    <SafeAreaView pointerEvents="box-none" edges={["top", "left", "right"]} style={s.over}>
      <View pointerEvents="box-none" style={s.bar}>
        {children}
        <View pointerEvents="box-none" style={s.middle}>
          {sets ? <PullDown label={says} items={sets}>{name}</PullDown> : <View accessible accessibilityRole="header" accessibilityLabel={says}>{name}</View>}
        </View>
        <Tool icon={X} label="Close" onPress={onClose} />
      </View>
      {why ? <Text accessibilityRole="alert" style={[st.error, s.why]}>{why}</Text> : null}
    </SafeAreaView>
  );
}

/** Side by side up to four, else a menu; the one being drawn has a spinner. */
function Rounds({ rounds, round, drawing, onRound }: { rounds: number[]; round: number; drawing?: number; onRound: (round: number) => void }) {
  const { width } = useWindowDimensions();
  const label = (each: number) => `Round ${each}${each === drawing ? ", being drawn" : ""}`;
  if (rounds.length > 4)
    return (
      <PullDown label={label(round)} items={rounds.map((each) => <Toggle key={each} label={label(each)} isOn={each === round} onIsOnChange={() => onRound(each)} />)}>
        <View style={[capsule, s.rounds, s.menu]}>
          {drawing ? <Spinning /> : null}
          <Text style={[s.round, s.roundOn]} maxFontSizeMultiplier={ROW_TEXT}>Round {round}</Text>
          <ChevronDown width={14} height={14} color={color.mutedForeground} />
        </View>
      </PullDown>
    );
  // The others go by their numbers alone where all of it takes too much of the bar.
  const whole = rounds.length * 76 <= width * 0.45;
  return (
    <View style={[capsule, s.rounds]}>
      {rounds.map((each) => (
        <Pressable key={each} accessibilityRole="button" accessibilityLabel={label(each)} accessibilityState={{ selected: each === round }} onPress={() => (haptic.select(), onRound(each))} style={s.segment}>
          <View style={[s.pill, each === round && s.pillOn]}>
            {each === drawing ? <Spinning /> : null}
            <Text style={[s.round, each === round && s.roundOn]} maxFontSizeMultiplier={1.1}>{whole || each === round ? `Round ${each}` : each}</Text>
          </View>
        </Pressable>
      ))}
    </View>
  );
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: color.ground },
  empty: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "center", gap: space(3), paddingHorizontal: space(8) },
  words: { ...text.label, color: color.mutedForeground, textAlign: "center" },
  over: { position: "absolute", top: 0, left: 0, right: 0 },
  bar: { flexDirection: "row", alignItems: "center", gap: space(2), paddingTop: space(1), paddingHorizontal: space(4) },
  middle: { flex: 1, alignItems: "center" },
  title: { height: touch, maxWidth: "100%", flexDirection: "row", alignItems: "center", gap: space(1.5), paddingHorizontal: space(4) },
  titled: { flexShrink: 1, alignItems: "center" },
  name: { ...text.label, fontWeight: fontWeight.medium, color: color.foreground },
  status: { ...text.xs, color: color.mutedForeground },
  why: { textAlign: "center", marginTop: space(2), marginHorizontal: space(6) },
  rounds: { height: touch, flexDirection: "row", alignItems: "center", paddingHorizontal: 3 },
  menu: { gap: space(1.5), paddingHorizontal: space(4) },
  segment: { minWidth: 38, height: touch, justifyContent: "center" },
  pill: { height: 36, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: space(1), paddingHorizontal: space(2.5), borderRadius: radius.capsule },
  pillOn: { backgroundColor: color.fillHover },
  round: { ...text.label, fontWeight: fontWeight.medium, color: color.mutedForeground },
  roundOn: { color: color.foreground },
});
