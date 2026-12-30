// A design on the whole screen, as the desktop's Play: the page scrolls in itself, over one bar with the desktop's tools.
// It's the same live page as on the canvas (modules/drawing), so what the user did in it is there too.
import { useEffect, useRef, useState } from "react";
import { Modal, StyleSheet, Text, View } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { SafeAreaProvider, useSafeAreaFrame, useSafeAreaInsets } from "react-native-safe-area-context";
import { type Board, designOf, lastRound, roundsOf } from "../../../app/shared/mockup";
import { isDone, roundDesigns, takesComments } from "../../../app/shared/rounds";
import { ChevronDown, ChevronLeft, ChevronRight } from "../../../app/ui/src/icons";
import { Comment } from "../../../app/ui/src/icons/sidebar";
import { Grid } from "../../../app/ui/src/icons/tab";
import { DialogButton } from "../Button";
import { useStill } from "../compose/motion";
import { haptic } from "../haptics";
import { ROW_TEXT } from "../mac/Computer";
import { menuOf, Section, Toggle } from "../menu";
import { useSheetHold } from "../sheets/hold";
import { color, fontWeight, space, text, touch } from "../theme";
import { designKey, type Page, sizeOf, under, useConnected, useHeights } from "./design";
import { BuildButton, canSee, copyDesign, PullDown, Tool } from "./design-tools";
import { LiveDesign, Opening, pictureOf } from "./LiveDesign";
import { FIELD, type Note, Over, Pins, type Spread, Words } from "./Pins";
import { useThreadSession } from "./session-context";

type PlayProps = {
  board: Board;
  round: number;
  /** The one played, by its frame. */
  playing: string;
  visible: boolean;
  onTurn: (round: number, frame: string) => void;
  onClose: () => void;
  /** Once it's off the screen. */
  onClosed: () => void;
};

export function Play(props: PlayProps) {
  useSheetHold();
  // Not a see-through one: iOS holds that to the main screen's portrait.
  return (
    <Modal visible={props.visible} presentationStyle="fullScreen" animationType="fade" supportedOrientations={["portrait", "landscape"]} onRequestClose={props.onClose} onDismiss={props.onClosed}>
      <GestureHandlerRootView style={s.fill}>
        <SafeAreaProvider><Played {...props} /></SafeAreaProvider>
      </GestureHandlerRootView>
    </Modal>
  );
}

function Played({ board, round, playing, visible, onTurn, onClose }: PlayProps) {
  const { id, mac } = useThreadSession();
  const connected = useConnected();
  const still = useStill();
  const insets = useSafeAreaInsets();
  const { width, height } = useSafeAreaFrame();
  const heights = useHeights();
  const page = useRef<Page | null>(null);
  const inRound = (each: number) => roundDesigns(board, each).filter((design) => isDone(design) && canSee(design));
  const all = inRound(round);
  const at = all.findIndex(({ frame }) => frame.id === playing);
  const design = all[at];
  /** One drawn again is another page. */
  const pageKey = ({ frame }: (typeof all)[number]) => `${round}\n${frame.name}\n${frame.url}`;
  // The one in sight: the one played, once that has painted.
  const [seen, setSeen] = useState(design && { key: pageKey(design), design, round });
  const now = design && pageKey(design), before = seen?.key;
  // The ones a step away are ready before they're asked for, out of sight beside it.
  const near = [now, before, ...[1, -1].map((by) => design && pageKey(all[(at + by + all.length) % all.length]!))];
  const pages = all.flatMap((each) => (near.includes(pageKey(each)) ? [{ key: pageKey(each), design: each, round }] : []));
  if (seen && !pages.some((each) => each.key === before)) pages.push(seen);
  // Taken out while it was played.
  useEffect(() => void (design || onClose()), [design]);
  const turn = (by: number) => (haptic.select(), onTurn(round, all[(at + by + all.length) % all.length]!.frame.id));

  /** Where each page is in its place, as it last said. */
  const views = useRef(new Map<string, Spread>()).current;
  const view = useSharedValue<Spread>({ x: 0, y: 0, z: 1, w: 0, h: 0 });
  useEffect(() => void (now && views.has(now) && (view.value = views.get(now)!)), [now]);
  // Over with the page it's on.
  const [on, setOn] = useState<string>();
  const [noted, setNote] = useState<Note | null>(null);
  const takes = !!design && now === before && connected && takesComments(board, design);
  const commenting = takes && on === now;
  const note = noted?.frame === playing ? noted : null;
  /** How far up the page is, so the spot stays in sight over the keyboard. */
  const up = useSharedValue(0);
  const lifted = useAnimatedStyle(() => ({ transform: [{ translateY: -up.value }] }));
  const raise = (by: number) => up.set(still ? by : withTiming(by, { duration: 220 }));
  const spot = ({ x, y }: { x: number; y: number }) => {
    const { w, h } = view.get();
    if (w && h) setNote({ frame: playing, x: x / w, y: Math.min(y / h, 1), w, h, under: under(page.current, x, y) });
  };
  const lift = (covered: number) => {
    if (!note || !("x" in note)) return;
    const { y, z, h } = view.get();
    raise(Math.max(0, insets.top + y + note.y * h * z - (height - covered - FIELD - space(2))));
  };
  const writing = !!note && "x" in note;
  useEffect(() => void (writing || raise(0)), [writing]);

  const screen = board.screen ?? "desktop";
  // A phone's design keeps a phone's width on a larger screen.
  const wide = screen === "phone" && width > 500 ? 393 : width;
  const newer = design?.later ? inRound(design.later).find(({ frame }) => frame.from === playing) : undefined;
  const rounds = roundsOf(board).toReversed().map((each) => ({ each, designs: inRound(each) })).filter(({ designs }) => designs.length > 0);
  const items = rounds.map(({ each, designs }) => {
    const list = designs.map(({ frame }) => <Toggle key={frame.id} label={frame.name} isOn={frame.id === playing} onIsOnChange={() => frame.id !== playing && onTurn(each, frame.id)} />);
    return rounds.length > 1 ? <Section key={each} title={`Round ${each}`}>{list}</Section> : list;
  });
  const shot = design && designOf(design.frame);
  // The bar has no room for it.
  const copy = shot && pictureOf(shot) ? menuOf([{ cut: true, label: "Copy as image", icon: "Copy", run: () => void copyDesign(shot, id) }]) : null;
  return (
    <View style={[s.fill, s.screen, { paddingTop: insets.top }]}>
      <Animated.View style={[s.page, { width: wide }, lifted]}>
        {pages.map(({ key, design: each, round: its }) => {
          const played = key === now;
          return (
            <View key={key} pointerEvents={played ? "auto" : "none"} style={[StyleSheet.absoluteFill, !played && key !== before && { left: wide, right: -wide }, played && key !== before && s.waiting]}>
              {/* Not shown as it closes: the canvas has its page back while this fades. */}
              <LiveDesign id={designKey(mac, id, board.id ?? 0, each.frame.name, its)} design={designOf(each.frame)} screen={screen} shown={visible && played} page={played ? page : undefined} onPull={onClose} onPainted={() => played && setSeen({ key, design: each, round: its })} commenting={played && commenting} onSpot={spot} onView={({ x, y, z, w }) => {
                // As tall as on the canvas, where its comments show too: played, a short page is as tall as the screen.
                const next = { x, y, z, w, h: sizeOf(screen, each, heights).h };
                views.set(key, next);
                if (played) view.value = next;
              }}>
                {played && key === before ? <Over at={view}><Pins board={board} design={designOf(each.frame)} note={note} onNote={setNote} /></Over> : null}
              </LiveDesign>
            </View>
          );
        })}
        {design && now !== before ? <Opening key={now} /> : null}
      </Animated.View>
      <View style={[s.bar, { paddingLeft: insets.left + space(2), paddingRight: insets.right + space(3), paddingBottom: insets.bottom }]}>
        <Tool bare icon={Grid} label="All designs" onPress={onClose} />
        <View style={s.line} />
        <Tool bare icon={Comment} label={commenting ? "Stop commenting" : "Comment"} hint={design && !takesComments(board, design) ? "You can comment once it’s finished" : undefined} on={commenting} disabled={!takes} onPress={() => setOn(commenting ? undefined : now)} />
        {all.length > 1 ? <Tool bare icon={ChevronLeft} label="Previous design" onPress={() => turn(-1)} /> : null}
        <View style={s.picker}>
          <PullDown label={`${design?.frame.name}, round ${round}`} items={<>{items}{copy}</>}>
            <View style={s.picked}>
              <Text style={s.name} numberOfLines={1} maxFontSizeMultiplier={ROW_TEXT}>{design?.frame.name}</Text>
              <ChevronDown width={14} height={14} color={color.mutedForeground} />
            </View>
          </PullDown>
        </View>
        {all.length > 1 ? <Tool bare icon={ChevronRight} label="Next design" onPress={() => turn(1)} /> : null}
        {newer ? <DialogButton title="See it" size="sm" onPress={() => onTurn(design!.later!, newer.frame.id)} /> : design ? <BuildButton key={now} board={board} design={design} quiet={round !== lastRound(board) && design.is !== "building"} unseen={now !== before} /> : null}
      </View>
      {note && design ? <Words key={"n" in note ? note.n : "new"} board={board} design={designOf(design.frame)} note={note} onKeyboard={lift} onClose={() => setNote(null)} /> : null}
    </View>
  );
}

const s = StyleSheet.create({
  fill: { flex: 1 },
  screen: { backgroundColor: color.card },
  bar: { flexDirection: "row", alignItems: "center", borderTopWidth: 1, borderColor: color.divider },
  line: { width: 1, height: space(4), marginHorizontal: space(1), backgroundColor: color.divider },
  picker: { flex: 1, alignItems: "center" },
  picked: { height: touch, maxWidth: "100%", flexDirection: "row", alignItems: "center", gap: space(1), paddingHorizontal: space(1) },
  name: { ...text.label, fontWeight: fontWeight.medium, color: color.foreground, flexShrink: 1 },
  // Not hidden: it paints, under the one before.
  waiting: { opacity: 0 },
  page: { flex: 1, maxWidth: "100%", alignSelf: "center", overflow: "hidden", backgroundColor: color.background },
});
