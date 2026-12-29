// A round's designs on an endless canvas, as the desktop's Mockups tab (app/ui/src/mockup/side-by-side.tsx): live, each at
// its real width in the desktop's own grid, moved by a finger and zoomed by two (modules/drawing). What goes with them
// keeps the screen's size over them.
import { type RefObject, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import Animated, { type SharedValue, useAnimatedReaction, useAnimatedStyle, useEvent, useSharedValue } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { scheduleOnRN } from "react-native-worklets";
import { buildOf, featureId } from "../../../app/shared/board";
import { GAP, gridOf } from "../../../app/shared/canvas";
import { type Board, designOf, lastRound } from "../../../app/shared/mockup";
import { doing, hasLook, isDone, nameOf, type RoundDesign, takesComments } from "../../../app/shared/rounds";
import { ChevronRight, Expand, Minus, Play as PlayIcon, Plus } from "../../../app/ui/src/icons";
import { Comment } from "../../../app/ui/src/icons/sidebar";
import { type Camera, type CanvasHandle, CanvasView } from "../../modules/drawing";
import { Shimmer, useStill } from "../compose/motion";
import { forMac } from "../compose/state";
import { haptic } from "../haptics";
import { ROW_TEXT } from "../mac/Computer";
import { color, fontWeight, opacity, radius, shadow, space, text, touch } from "../theme";
import { designKey, type Page, show, under, useConnected, useHeights, useShowing, widthOf } from "./design";
import { BuildButton, canSee, capsule, CopyDesign, Tool } from "./design-tools";
import { LiveDesign, type Notice, Noticed } from "./LiveDesign";
import { FIELD, type Note, Over, PIN, Pins, type Spread, Words } from "./Pins";
import { Dots, goesOn, Ideas, Over as State, Still } from "./rows/board";
import { useThreadSession } from "./session-context";

const Stage = Animated.createAnimatedComponent(CanvasView);
type Size = { w: number; h: number };
type Box = Size & { x: number; y: number };
/** How a round's canvas was left. */
export type Place = { cam: Camera; moved: boolean; cols: number; row: number; pane: Size };

type Props = {
  board: Board;
  round: number;
  designs: RoundDesign[];
  /** Which round it is (`setKey`). */
  set: string;
  /** Where each round was left while the board is open. */
  places: Map<string, Place>;
  /** One is played over it. */
  playing: boolean;
  onPlay: (frame: string) => void;
  /** To another round, at one of its designs. */
  onRound: (round: number, frame: string) => void;
  /** To the chat, where the comments wait. */
  onChat: () => void;
};

export function Canvas(props: Props) {
  const [pane, setPane] = useState<Size | null>(null);
  return (
    <View style={s.fill} onLayout={({ nativeEvent: { layout } }) => setPane({ w: layout.width, h: layout.height })}>
      {pane ? <Laid {...props} pane={pane} /> : null}
    </View>
  );
}

/** Where each design stands, `cols` beside each other or all in one row, and how large that is together. */
function stand(sizes: readonly Size[], cols: number, row: number): Size & { boxes: Box[] } {
  const across = cols || sizes.length;
  const wide = Array.from({ length: Math.min(across, sizes.length) }, (_, col) => Math.max(...sizes.filter((_, at) => at % across === col).map(({ w }) => w)));
  const high = Array.from({ length: Math.ceil(sizes.length / across) }, (_, line) => Math.max(...sizes.slice(line * across, (line + 1) * across).map(({ h }) => h)));
  const before = (each: number[], at: number, gap: number) => each.slice(0, at).reduce((sum, one) => sum + one + gap, 0);
  return {
    boxes: sizes.map((size, at) => ({ ...size, x: before(wide, at % across, GAP), y: before(high, Math.floor(at / across), row) })),
    w: before(wide, wide.length, GAP) - GAP,
    h: before(high, high.length, row) - row,
  };
}

const near = (a: Camera, b: Camera) => Math.abs(a.x - b.x) < 1 && Math.abs(a.y - b.y) < 1 && Math.abs(a.z / b.z - 1) < 0.001;

function Laid({ board, round, designs, set, places, playing, onPlay, onRound, onChat, pane }: Props & { pane: Size }) {
  const { id, mac } = useThreadSession();
  const { chips } = forMac(mac);
  const waiting = useSyncExternalStore(chips.chips.subscribe, () => chips.of(id)).filter((chip) => chip.kind === "design").length;
  const connected = useConnected();
  const still = useStill();
  const insets = useSafeAreaInsets();
  const heights = useHeights();
  const chosen = useShowing(set);
  const screen = board.screen ?? "desktop";
  const canvas = useRef<CanvasHandle>(null);
  const pages = useRef<Record<string, RefObject<Page | null>>>({}).current;
  const at = useSharedValue<Spread>({ x: 0, y: 0, z: 1, w: 0, h: 0 });
  const onMove = useEvent<{ x: number; y: number; z: number }>((e) => {
    "worklet";
    at.value = { x: e.x, y: e.y, z: e.z, w: 0, h: 0 };
  }, ["onMove"]);

  const left = places.get(set);
  const [moved, setMoved] = useState(left?.moved ?? false);
  const [placed, setPlaced] = useState(false);
  const [commenting, setCommenting] = useState(false);
  const [notices, setNotices] = useState<Record<string, Notice | null>>({});
  const [note, setNote] = useState<Note | null>(null);

  const size = screen === "phone" ? { w: 393, h: 852 } : { w: 1440, h: 900 };
  // One with no look yet takes a screen's room, or what it's made from does.
  const sizes = designs.map(({ frame, from }): Size => {
    const seen = hasLook(frame) || !from ? frame : from;
    const w = widthOf(screen, frame);
    return { w, h: (hasLook(frame) && heights.get(frame.url)) || (seen.w && seen.h ? Math.round((w * seen.h) / seen.w) : size.h) };
  });
  // What the bars over the canvas and the names over the designs leave.
  const area = { x: insets.left + space(4), y: insets.top + space(1) + 2 * touch, w: pane.w - insets.left - insets.right - 2 * space(4), h: 0 };
  const foot = Math.max(insets.bottom, space(3)) + touch;
  area.h = pane.h - area.y - foot - space(3);

  // One moved keeps how it's laid out; one that isn't is laid out anew as the phone turns or its pages tell their heights.
  const grid = useRef(left ?? { cols: 0, row: 0 });
  if (!moved) grid.current = gridOf(designs.length, size, Math.max(size.h, ...sizes.map(({ h }) => h)), area);
  const { cols, row } = grid.current;
  const world = stand(sizes, cols, row);
  const one = !cols || cols >= designs.length;
  // One was still to come since it was opened or last fitted: its row stays at the top as the last one lands.
  const top = useRef(false);
  if (designs.some(({ frame }) => !hasLook(frame))) top.current = true;
  const zoomTo = (box: Box, seen: number, high = box.h): Camera => {
    const z = Math.min(1, Math.max(0.02, Math.min(area.w / box.w, area.h / seen)));
    return { x: area.x + (area.w - box.w * z) / 2 - box.x * z, y: area.y + Math.max(0, (area.h - high * z) / 2) - box.y * z, z };
  };
  const home = zoomTo({ ...world, x: 0, y: 0 }, one ? Math.min(world.h, size.h) : world.h, one && top.current ? Infinity : world.h);

  const go = ({ x, y, z }: Camera, animated = !still) => void canvas.current?.go(x, y, z, animated);
  const cam = useRef<Camera>(left?.cam ?? home);
  /** Where it was before a comment's field came up: it goes back there, unless the user moved it since. */
  const before = useRef<Camera | null>(null);
  /** The design a double tap went to. */
  const zoomed = useRef<number | null>(null);

  // As it was left; turned meanwhile, with the same in its middle.
  const [start] = useState<Camera>(() => (left?.moved ? { ...left.cam, x: left.cam.x + (pane.w - left.pane.w) / 2, y: left.cam.y + (pane.h - left.pane.h) / 2 } : home));
  useEffect(() => void (placed && !moved && !near(cam.current, home) && go(home, false)), [placed, home.x, home.y, home.z]);

  const rested = ({ user, x, y, z }: Camera & { user: boolean }) => {
    cam.current = { x, y, z };
    // As it opens, nothing listens to its moves yet.
    if (user) before.current = null;
    else at.set({ x, y, z, w: 0, h: 0 });
    // Only the user's own: where the canvas went by itself may be a fit that's out of date already.
    const away = user ? !near(cam.current, home) : moved;
    setMoved(away);
    setPlaced(true);
    places.set(set, { cam: cam.current, moved: away, cols, row, pane });
  };
  const fit = () => {
    top.current = false;
    zoomed.current = null;
    // Laid out as this screen has it best, once that's drawn.
    setMoved(false);
    go(home);
  };
  const zoom = (to: (z: number) => number) => {
    const now = at.get(), z = Math.min(4, Math.max(0.02, to(now.z)));
    const [x, y] = [pane.w / 2, pane.h / 2];
    setMoved(true);
    go({ x: x - ((x - now.x) * z) / now.z, y: y - ((y - now.y) * z) / now.z, z });
  };

  const finished = designs.some((each) => takesComments(board, each) && canSee(each));
  const comments = commenting && finished && connected;
  const choose = (index: number) => (haptic.select(), show(set, designs[index]!.frame.id));
  const comment = (index: number, x: number, y: number) => {
    const design = designs[index]!, { w, h } = sizes[index]!;
    if (!takesComments(board, design) || !canSee(design)) return;
    choose(index);
    setNote({ frame: design.frame.id, x: x / w, y: y / h, w, h, under: under(pages[design.frame.id]?.current ?? null, x, y) });
  };
  const tapped = ({ x, y, twice }: { x: number; y: number; twice: boolean }) => {
    const index = world.boxes.findIndex((box) => x >= box.x && x <= box.x + box.w && y >= box.y && y <= box.y + box.h);
    if (comments) return twice || index < 0 ? undefined : comment(index, x - world.boxes[index]!.x, y - world.boxes[index]!.y);
    if (note) return close();
    if (index < 0) return;
    if (!twice) return choose(index);
    const box = world.boxes[index]!;
    let to = zoomTo(box, Math.min(box.h, (area.h * box.w) / area.w));
    // As wide as the screen already: as high as it instead, at what was tapped.
    if (to.z < home.z * 1.2) {
      const z = Math.max(to.z, Math.min(1, area.h / Math.min(box.h, size.h))), keep = (at: number, from: number, room: number, long: number) => Math.min(from, Math.max(from + room - long * z, from + room / 2 - at * z));
      to = { x: keep(x - box.x, area.x, area.w, box.w) - box.x * z, y: keep(y - box.y, area.y, area.h, box.h) - box.y * z, z };
    }
    if (zoomed.current === index && at.get().z >= to.z * 0.95) return fit();
    zoomed.current = index;
    // At once: a page that tells its height meanwhile doesn't fit it all again.
    setMoved(true);
    go(to);
  };
  const noted = note && designs.findIndex(({ frame }) => frame.id === note.frame);
  const close = () => {
    setNote(null);
    if (before.current) go(moved ? before.current : home);
    before.current = null;
  };
  // The spot stays in sight over its field.
  const lift = (covered: number) => {
    if (!note || !("x" in note) || noted === null || noted < 0) return;
    const box = world.boxes[noted]!, now = at.get();
    const [x, y] = [now.x + (box.x + note.x * box.w) * now.z, now.y + (box.y + note.y * box.h) * now.z];
    const lowest = pane.h - covered - FIELD - space(2), highest = insets.top + space(1) + touch + PIN + space(2);
    const to = { x: Math.min(Math.max(x, area.x), area.x + area.w - PIN), y: Math.min(Math.max(y, highest), lowest) };
    if (to.x === x && to.y === y) return;
    before.current ??= cam.current;
    go({ x: now.x + to.x - x, y: now.y + to.y - y, z: now.z });
  };

  const again = goesOn(board, round, designs);
  const looks = designs.map((each) => (round !== lastRound(board) && each.is !== "building") || each.is === "passed");
  return (
    <>
      <Stage ref={canvas as never} dots={color.marker} start={[start.x, start.y, start.z]} size={[world.w, world.h]} onMove={onMove as never} onRest={(e) => rested(e.nativeEvent)} onTap={(e) => tapped(e.nativeEvent)} style={[s.stage, !placed && s.unplaced]}>
        <View collapsable={false} style={{ width: world.w, height: world.h }}>
          {designs.map((each, index) => {
            const { frame, from } = each, design = designOf(frame);
            const { x, y, w, h } = world.boxes[index]!;
            return (
              <Rounded key={frame.id} at={at} style={[s.design, { left: x, top: y, width: w, height: h }]}>
                <View style={[s.fill, looks[index] && s.dim]}>
                  {hasLook(frame) ? (
                    <LiveDesign id={designKey(mac, id, featureId(board), frame.name, round)} design={design} screen={screen} shown={!playing} page={(pages[frame.id] ??= { current: null })} onNotice={(notice) => setNotices((now) => ({ ...now, [frame.id]: notice }))} />
                  ) : from ? <Still design={each} /> : <Dots />}
                </View>
              </Rounded>
            );
          })}
        </View>
        <View collapsable={false} pointerEvents="box-none" style={StyleSheet.absoluteFill}>
          {designs.map((each, index) => {
            const { frame, is, later } = each, box = world.boxes[index]!;
            const name = nameOf(board, each);
            return (
              <Over key={frame.id} at={at} box={box}>
                <View pointerEvents="none" style={[s.edge, chosen === frame.id && s.chosen]} />
                <Head at={at} wide={box.w} board={board} design={each} older={round !== lastRound(board)} on={chosen === frame.id} onChoose={() => choose(index)} onPlay={() => onPlay(frame.id)} />
                {comments && takesComments(board, each) ? <View accessible accessibilityRole="button" accessibilityLabel={`Comment on ${name}`} onAccessibilityTap={() => comment(index, box.w / 2, Math.min(box.h, size.h) / 2)} pointerEvents="none" style={StyleSheet.absoluteFill} /> : null}
                {later || is === "building" ? (
                  <View pointerEvents="box-none" style={s.foot}>
                    {is === "building" ? <State design={each} /> : null}
                    {later ? (
                      <Pressable accessibilityRole="button" accessibilityLabel={`${name}: changed in round ${later}`} hitSlop={4} onPress={() => (haptic.light(), onRound(later, board.frames.find((one) => one.from === frame.id && one.round === later)!.id))} style={({ pressed }) => [capsule, s.later, pressed && s.pressed]}>
                        <Text style={s.laterWords} numberOfLines={1} maxFontSizeMultiplier={ROW_TEXT}>Changed in round {later}</Text>
                        <ChevronRight width={13} height={13} color={color.mutedForeground} />
                      </Pressable>
                    ) : null}
                  </View>
                ) : null}
                {isDone(each) || is === "improving" || (is === "next" && index > 0) ? null : <View pointerEvents="box-none" style={s.middle}>{is === "next" ? <Ideas design={each} /> : <State design={each} again={frame.id === again} />}</View>}
                {hasLook(frame) && notices[frame.id] ? <Noticed notice={notices[frame.id]!} /> : null}
                {canSee(each) ? <Pins board={board} design={designOf(frame)} note={note} onNote={setNote} /> : null}
              </Over>
            );
          })}
        </View>
      </Stage>
      {note && noted !== null && noted >= 0 ? (
        <Words key={"n" in note ? note.n : `${note.x}:${note.y}`} board={board} design={designOf(designs[noted]!.frame)} note={note} onKeyboard={lift} onClose={close} />
      ) : (
        <View pointerEvents="box-none" style={[s.bar, { bottom: foot - touch, left: area.x, right: insets.right + space(4) }]}>
          <Tool icon={Comment} label={comments ? "Stop commenting" : "Comment"} hint={finished ? undefined : "You can comment once it’s finished"} on={comments} disabled={!finished || !connected} onPress={() => setCommenting(!comments)} />
          <View pointerEvents="box-none" style={[s.aside, pane.w < pane.h && s.above]}>
            {waiting ? (
              <Pressable accessibilityRole="button" accessibilityHint="Goes to the chat to send them" onPress={() => (haptic.light(), onChat())} style={({ pressed }) => [capsule, s.waiting, pressed && s.pressed]}>
                <Text style={s.laterWords} maxFontSizeMultiplier={ROW_TEXT}>{waiting === 1 ? "1 comment to send" : `${waiting} comments to send`}</Text>
                <ChevronRight width={13} height={13} color={color.mutedForeground} />
              </Pressable>
            ) : comments ? <View pointerEvents="none" style={[capsule, s.waiting]}><Text style={s.hint} maxFontSizeMultiplier={ROW_TEXT}>Tap where something should change</Text></View> : null}
          </View>
          <View style={[capsule, s.zoom]}>
            <Tool bare icon={Minus} label="Zoom out" onPress={() => zoom((z) => z / 1.25)} />
            <Percent at={at} onPress={() => zoom(() => 1)} />
            <Tool bare icon={Plus} label="Zoom in" onPress={() => zoom((z) => z * 1.25)} />
            <Tool bare icon={Expand} label="Fit" onPress={fit} />
          </View>
        </View>
      )}
    </>
  );
}

const CORNER = radius.surface;
/** Its corners keep the screen's size, as the desktop's do. */
function Rounded({ at, style, children }: { at: SharedValue<Spread>; style: object; children: React.ReactNode }) {
  const round = useAnimatedStyle(() => ({ borderRadius: CORNER / at.value.z }));
  return <Animated.View style={[style, round]}>{children}</Animated.View>;
}

/** From how wide a design is on the screen there's room beside its name for Play, Build, its state and Copy: a name is never over the next design. */
const ROOM = [96, 176, 260, 320];
type HeadProps = { at: SharedValue<Spread>; wide: number; board: Board; design: RoundDesign; older: boolean; on: boolean; onChoose: () => void; onPlay: () => void };
function Head({ at, wide, board, design, older, on, onChoose, onPlay }: HeadProps) {
  const { frame, is, from } = design;
  const [room, setRoom] = useState(0);
  useAnimatedReaction(() => ROOM.filter((each) => wide * at.value.z >= each).length, (now, was) => {
    if (now !== was) scheduleOnRN(setRoom, now);
  }, [wide]);
  const done = isDone(design) && canSee(design);
  const says = is === "improving" ? <Shimmer style={s.says}>{doing(design) ?? ""}</Shimmer> : buildOf(board, designOf(frame)).says === "Try again" ? <Text style={[s.says, s.failed]} numberOfLines={1} maxFontSizeMultiplier={ROW_TEXT}>Build failed</Text> : null;
  return (
    <View pointerEvents="box-none" style={s.head}>
      {frame.name ? (
        <Pressable accessibilityRole="button" accessibilityLabel={frame.name} accessibilityState={{ selected: on }} onPress={onChoose} style={s.named}>
          <Text style={[s.name, is === "queued" && !from && s.faint]} numberOfLines={1} maxFontSizeMultiplier={ROW_TEXT}>{frame.name}</Text>
        </Pressable>
      ) : <View style={s.unnamed} />}
      {says && (room > 2 || !done) ? says : null}
      <View pointerEvents="none" style={s.fill} />
      {done && room > 3 ? <CopyDesign design={designOf(frame)} /> : null}
      {done && room > 0 ? <Tool bare icon={PlayIcon} label={`Play ${frame.name}`} onPress={onPlay} /> : null}
      {done && room > 1 ? <BuildButton board={board} design={design} quiet={older && is !== "building"} /> : null}
    </View>
  );
}

function Percent({ at, onPress }: { at: SharedValue<Spread>; onPress: () => void }) {
  const [percent, setPercent] = useState(100);
  useAnimatedReaction(() => Math.round(at.value.z * 100), (now, was) => {
    if (now !== was) scheduleOnRN(setPercent, now);
  });
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={`${percent}%`} accessibilityHint="Shows the designs at their real size" onPress={() => (haptic.light(), onPress())} style={({ pressed }) => [s.percent, pressed && s.pressed]}>
      <Text style={s.number} maxFontSizeMultiplier={1.1}>{percent}%</Text>
    </Pressable>
  );
}

const s = StyleSheet.create({
  fill: { flex: 1 },
  stage: { ...StyleSheet.absoluteFill },
  unplaced: { opacity: 0 },
  design: { position: "absolute", overflow: "hidden", backgroundColor: color.background },
  // An older round's, and those another was built over, lie back.
  dim: { opacity: opacity.disabled },
  edge: { ...StyleSheet.absoluteFill, borderRadius: radius.surface, boxShadow: shadow.mockupControl },
  chosen: { top: -3, left: -3, right: -3, bottom: -3, borderRadius: radius.surface + 3, borderWidth: 2, borderColor: color.ring },
  middle: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "center" },
  foot: { position: "absolute", left: 0, right: 0, bottom: space(4), alignItems: "center", gap: space(2), paddingHorizontal: space(1) },
  later: { maxWidth: "100%", height: 36, flexDirection: "row", alignItems: "center", gap: space(1), paddingHorizontal: space(3) },
  laterWords: { ...text.label, fontWeight: fontWeight.medium, color: color.foreground, flexShrink: 1 },
  pressed: { backgroundColor: color.fill },
  head: { position: "absolute", bottom: "100%", left: 0, right: 0, height: touch, flexDirection: "row", alignItems: "center", gap: space(1), overflow: "hidden" },
  named: { minHeight: touch, flexShrink: 1, justifyContent: "center" },
  name: { ...text.label, fontWeight: fontWeight.medium, color: color.foreground },
  faint: { color: color.faintForeground },
  unnamed: { width: space(24), height: space(2), flexShrink: 1, borderRadius: radius.capsule, backgroundColor: color.fill },
  says: { ...text.label, color: color.mutedForeground, flexShrink: 1, marginLeft: space(1) },
  failed: { color: color.destructive },
  bar: { position: "absolute", height: touch, flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  aside: { flex: 1, alignItems: "center" },
  above: { position: "absolute", left: 0, right: 0, bottom: touch + space(3) },
  waiting: { height: touch, flexDirection: "row", alignItems: "center", gap: space(1), paddingHorizontal: space(4) },
  hint: { ...text.label, color: color.mutedForeground },
  zoom: { flexDirection: "row", height: touch, alignItems: "center" },
  percent: { width: 52, height: touch, alignItems: "center", justifyContent: "center", borderRadius: radius.capsule },
  number: { ...text.label, fontVariant: ["tabular-nums"], color: color.foreground },
});
