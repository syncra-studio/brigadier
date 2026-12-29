// A round's designs in the board's sheet, live and side by side, one row of controls over them. The chat has them as
// still cards (rows/board.tsx).
import { type ComponentType, type ReactNode, type RefObject, useContext, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Alert, Pressable, ScrollView, type ScrollViewInstance, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import Animated from "react-native-reanimated";
import { buildOf, features } from "../../../app/shared/board";
import { COMMENT_WORDS, type DesignPin, designPins } from "../../../app/shared/chips";
import { type Board, type BoardDesign, designOf, isDraft, roundOf, roundOfDesign } from "../../../app/shared/mockup";
import { doing, hasLook, isDone, nameOf, type RoundDesign, takesComments } from "../../../app/shared/rounds";
import { failure } from "../../../app/shared/session/run";
import { Check, ChevronDown, ChevronLeft, ChevronRight, Copy, type IconProps, Play as PlayIcon, Plus } from "../../../app/ui/src/icons";
import { Comment } from "../../../app/ui/src/icons/sidebar";
import { Shimmer, useStill } from "../compose/motion";
import { forMac, newId } from "../compose/state";
import { haptic } from "../haptics";
import { Input, Menu, Reveal } from "../kit";
import { ROW_TEXT } from "../mac/Computer";
import { color, fontWeight, opacity, radius, shadow, space, text, touch } from "../theme";
import { LiveDesign, pictureOf } from "./LiveDesign";
import { act, designKey, type Page, scaleOf, show, under, useConnected, useHeights, useShowing } from "./design";
import { copyImage, imageUri, Viewer } from "./Image";
import { Play } from "./Play";
import { Dots, goesOn, Ideas, Over, Still } from "./rows/board";
import { useThreadSession } from "./session-context";

/** A spot on a design, as parts of its page's width and height. */
type Spot = { x: number; y: number };
const PIN = 24;

type PinsProps = { pins: readonly DesignPin[]; next: number; size: { width: number; height: number }; /** The page's own width, wider than its place for one made for big screens, and how far that's scrolled. */ page: { width: number; x: number }; commenting: boolean; onUnder: (spot: Spot) => Promise<string>; onAdd: (spot: Spot, under: string, words: string) => void; onRemove: (chip: string) => void };
/** A design's comments: numbered pins at their spots, each opening its words, and the field for a new one. */
function Pins({ pins, next, size, page, commenting, onUnder, onAdd, onRemove }: PinsProps) {
  const [draft, setDraft] = useState<(Spot & { under: Promise<string> }) | null>(null);
  const [words, setWords] = useState("");
  const [open, setOpen] = useState<number | null>(null);
  const reveal = useContext(Reveal);
  const box = useRef<React.ComponentRef<typeof View>>(null);
  useEffect(() => void (commenting || (setDraft(null), setWords(""))), [commenting]);
  const add = async () => {
    if (!draft || !words.trim()) return;
    haptic.light();
    const under = await draft.under;
    onAdd(draft, under, words.trim());
    setDraft(null);
    setWords("");
  };
  const at = ({ x, y }: Spot) => ({ left: Math.min(x * page.width, page.width - PIN) - page.x, top: Math.max(0, y * size.height - PIN) });
  // Under its spot, or over the pin in the lower half, always inside the design.
  const beside = ({ x, y }: Spot) => {
    const width = Math.min(280, size.width - 2 * space(2));
    const under = y < 0.5;
    const from = under ? Math.max(0, y * size.height) : Math.max(0, size.height * (1 - y)) + PIN;
    return { width, maxHeight: Math.max(PIN * 2, size.height - from - 2 * space(2)), left: Math.max(space(2), Math.min(x * page.width - page.x, size.width - width - space(2))), [under ? "top" : "bottom"]: from + space(2) };
  };
  const opened = pins.find((each) => each.n === open);
  return (
    <View ref={box} collapsable={false} style={StyleSheet.absoluteFill} pointerEvents="box-none">
      {commenting ? (
        <Pressable
          accessibilityLabel="Tap where something should change"
          style={StyleSheet.absoluteFill}
          onPress={({ nativeEvent: { locationX, locationY } }) => {
            const spot = { x: (locationX + page.x) / page.width, y: locationY / size.height };
            haptic.light();
            setOpen(null);
            setDraft({ ...spot, under: onUnder(spot) });
          }}
        />
      ) : null}
      {pins.map((each) => (
        <Pressable key={each.n} accessibilityRole="button" accessibilityLabel={`Comment ${each.n}${each.chip ? ", not sent yet" : ""}: ${each.text}`} accessibilityState={{ expanded: open === each.n }} hitSlop={(touch - PIN) / 2} onPress={() => setOpen(open === each.n ? null : each.n)} style={[s.pin, each.chip && s.waiting, at(each)]}>
          <Text style={s.pinN} maxFontSizeMultiplier={1.2}>{each.n}</Text>
        </Pressable>
      ))}
      {opened ? (
        <ScrollView alwaysBounceVertical={false} style={[s.said, beside(opened)]} contentContainerStyle={s.saidIn}>
          <Text onPress={() => setOpen(null)} style={s.saidText}>{opened.text}</Text>
          {opened.chip ? <Pressable accessibilityRole="button" accessibilityLabel={COMMENT_WORDS.remove} hitSlop={space(2.5)} onPress={() => (haptic.light(), setOpen(null), onRemove(opened.chip!))} style={s.start}><Text style={s.remove}>Remove</Text></Pressable> : null}
        </ScrollView>
      ) : null}
      {draft ? <View pointerEvents="none" style={[s.pin, s.waiting, at(draft)]}><Text style={s.pinN} maxFontSizeMultiplier={1.2}>{next}</Text></View> : null}
      {draft ? (
        <View style={[s.form, beside(draft)]}>
          <Input
            bare
            autoFocus
            label="Your comment"
            placeholder="What should change here?"
            // No value: it keeps its own text, as one set back late drops what's typed fast.
            onChange={setWords}
            returnKeyType="done"
            onSubmitEditing={() => void add()}
            clearButtonMode="never"
            style={s.fill}
            textStyle={s.saidText}
            // Its spot too comes up over the keyboard, not the field alone.
            onFocus={() => {
              const [over, below] = draft.y < 0.5 ? [PIN, touch * 2] : [PIN + touch * 2, 0];
              reveal?.({ measureInWindow: (done) => box.current?.measureInWindow((x, y, width) => done(x, y + draft.y * size.height - over, width, over + below)) });
            }}
          />
          <Pressable accessibilityRole="button" accessibilityLabel="Add comment" accessibilityState={{ disabled: !words.trim() }} disabled={!words.trim()} hitSlop={(touch - 30) / 2} onPress={() => void add()} style={[s.add, words.trim() ? s.addOn : null]}>
            <Plus width={15} height={15} color={words.trim() ? color.background : color.foreground} />
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}

type DrawnProps = { board: Board; design: BoardDesign; size: { width: number; height: number }; rounded: boolean; shown: boolean; commenting: boolean; page: RefObject<Page | null> };
/** One design in its place, with its comments. */
function Drawn({ board, design, size, rounded, shown, commenting, page }: DrawnProps) {
  const { id, mac, session } = useThreadSession();
  const { chips } = forMac(mac);
  const waiting = useSyncExternalStore(chips.chips.subscribe, () => chips.of(id));
  const [side, setSide] = useState({ x: 0, width: 0 });
  const wide = { x: side.x, width: side.width || size.width };
  const scale = scaleOf(board.screen, design, size.width);
  // In the page's own pixels, as the desktop has them.
  const own = { w: wide.width / scale, h: size.height / scale };
  // Numbered on from every set's comments, as Rust does once they're sent and as their chips show.
  const { pins, next } = designPins({ ...board, more: features(session?.board) }, design, waiting);
  const add = async ({ x, y }: Spot, under: string, words: string) => {
    const comment = { frame: design.frame, name: design.name, x: Math.round(x * own.w), y: Math.round(y * own.h), w: Math.round(own.w), h: Math.round(own.h), under: under || null, text: words };
    const reply = await chips.add(id, { kind: "design", id: newId(), comment });
    if (!reply.ok) Alert.alert(failure(reply));
  };
  return (
    <View style={[s.design, size, rounded && s.rounded]}>
      <LiveDesign key={size.width} width={size.width} scale={scale} id={designKey(mac, id, board.id ?? 0, design.name, roundOfDesign(board, design))} design={design} shown={shown} page={page} onSide={setSide} />
      <Pins pins={pins} next={next} size={size} page={wide} commenting={commenting} onUnder={({ x, y }) => under(page.current, x * own.w, y * own.h)} onAdd={(...said) => void add(...said)} onRemove={(chip) => chips.drop(id, [chip])} />
    </View>
  );
}

/** The one surface every control in the row sits on. */
function Round({ icon: Icon, label, on = false, disabled = false, onPress }: { icon: ComponentType<IconProps>; label: string; on?: boolean; disabled?: boolean; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ selected: on, disabled }} disabled={disabled} hitSlop={SLOP} onPress={() => (haptic.light(), onPress())} style={({ pressed }) => [s.quiet, s.round, on ? s.on : pressed && s.pressed, disabled && s.off]}>
      <Icon width={16} height={16} color={on ? color.background : color.mutedForeground} />
    </Pressable>
  );
}

/** Copies a design's whole picture, without its comments. */
function CopyDesign({ design }: { design: BoardDesign }) {
  const { id } = useThreadSession();
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 3000);
    return () => clearTimeout(timer);
  }, [copied]);
  const picture = pictureOf(design);
  const copy = async () => setCopied(await copyImage(await imageUri(picture!.owner ?? id, picture!.attachment, undefined, picture!.rev)));
  return <Round icon={copied ? Check : Copy} label={copied ? "Copied" : "Copy as image"} disabled={!picture} onPress={() => void copy()} />;
}

/** Builds a design and stops that; once built, its picture opens. */
function BuildButton({ build: { says, frame }, design, disabled }: { build: ReturnType<typeof buildOf>; design: BoardDesign; disabled: boolean }) {
  const { id, mac } = useThreadSession();
  const [asked, setAsked] = useState(false);
  const [open, setOpen] = useState(false);
  const works = says === "Building" || says === "Waiting";
  const picture = says === "Built" && frame ? pictureOf(frame) : null;
  const still = asked || (says === "Built" && !picture);
  const words = works ? "Stop" : says;
  const press = () => {
    haptic.medium();
    if (picture) return setOpen(true);
    setAsked(true);
    void act(mac, id, { verb: works ? "stop" : "build", frame: works && frame ? frame.id : design.frame }).finally(() => setAsked(false));
  };
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={works ? `Stop building ${design.name}` : `${says} ${design.name}`} accessibilityState={{ disabled: disabled || still, busy: asked }} disabled={disabled || still} hitSlop={UPDOWN} onPress={press} style={({ pressed }) => [s.build, pressed && s.pressed, disabled && s.off]}>
      {says === "Built" ? <Check width={13} height={13} color={color.foreground} /> : null}
      <Text style={[s.strong, asked && s.off]} maxFontSizeMultiplier={ROW_TEXT}>{words}</Text>
      {open && picture ? <Viewer images={[picture]} index={0} onClose={() => setOpen(false)} /> : null}
    </Pressable>
  );
}

type DesignsProps = {
  board: Board;
  round: number;
  designs: RoundDesign[];
  /** Which round it is: the design shown is one for all that draw it. */
  set: string;
  /** To another round, at one of its designs. */
  onRound: (round: number, frame: string) => void;
};

/** A design in its place in the sheet: live once it has a look, else what it's made from, with its state over it. */
function Place({ design, size, live, again, children }: { design: RoundDesign; size: { width: number; height: number }; live: boolean; again: boolean; /** The live design. */ children: ReactNode }) {
  const { frame, is, from } = design;
  const page = live && hasLook(frame);
  return (
    <View style={size}>
      {page ? children : <View style={[s.design, s.rounded, s.waits, size]}>{hasLook(frame) || from ? <Still design={design} /> : <Dots />}</View>}
      {isDone(design) || is === "improving" ? null : (
        <View pointerEvents="box-none" style={s.over}>{is === "next" ? <Ideas design={design} /> : <Over design={design} again={again} />}</View>
      )}
    </View>
  );
}

/** One round's designs, side by side to swipe between, live. */
export function Designs({ board, round, designs, set, onRound }: DesignsProps) {
  const { id, mac } = useThreadSession();
  const connected = useConnected();
  const still = useStill();
  const heights = useHeights();
  const showing = useShowing(set);
  const screen = board.screen ?? "desktop";
  const at = Math.max(0, designs.findIndex(({ frame }) => frame.id === showing));
  const { frame, is, later } = designs[at]!;
  const design = designOf(frame);
  const seen = hasLook(frame);
  const { width: screenWidth, fontScale } = useWindowDimensions();
  const [room, setRoom] = useState(screenWidth - 2 * space(4));
  const [pinning, setCommenting] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [menu, setMenu] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const picker = useRef<React.ComponentRef<typeof View>>(null);
  const scroll = useRef<ScrollViewInstance>(null);
  const page = useRef<Page | null>(null);
  const width = screen === "phone" ? Math.min(room, 393) : room;
  // One with no look yet takes a screen's room, or what it's made from does.
  const heightOf = ({ frame, from }: RoundDesign) => {
    const { url, w, h } = hasLook(frame) || !from ? frame : from;
    return (hasLook(frame) && heights.get(`${width}:${url}`)) || Math.round(width * (w && h ? h / w : screen === "phone" ? 852 / 393 : 0.625));
  };
  const off = !connected || !seen;
  const commentable = !off && takesComments(board, designs[at]!);
  const commenting = pinning && commentable;
  const count = designs.length;
  const again = goesOn(board, round, designs);
  const turn = (frame: string) => {
    setCommenting(false);
    show(set, frame);
  };
  const go = (next: number) => turn(designs[(next + count) % count]!.frame.id);
  // To the design shown, as a card or an arrow left it; a swipe is there already.
  useEffect(() => scroll.current?.scrollTo({ x: at * room, animated: !still }), [at, room]);

  const other = useRef<Page | null>(null);
  const drawn = designs.map((each, index) => {
    const shown = index === at;
    const away = (index - at + count) % count;
    const size = { width, height: heightOf(each) };
    // The ones a step away are ready before they're asked for.
    return (
      <View key={each.frame.id} style={{ width: room, alignItems: "center" }}>
        <Place design={each} size={size} live={away <= 1 || away === count - 1} again={each.frame.id === again}>
          <Drawn board={board} design={designOf(each.frame)} size={size} rounded={screen === "desktop"} shown={shown} commenting={commenting && shown} page={shown ? page : other} />
        </Place>
      </View>
    );
  });

  const name = nameOf(board, designs[at]!);
  // The row is one line while a short name fits beside everything else in it, else the capsule has a line of its own.
  const scale = Math.min(fontScale, ROW_TEXT);
  const row = Math.min(room, s.row.maxWidth);
  const tight = row - 3 * touch - 2 * touch + SLOP - (56 + 44) * scale - 17 < 0;
  const tall = { height: Math.max(ROW, Math.ceil(20 * scale) + space(3)) };
  const build = isDone(designs[at]!) ? <BuildButton key={frame.id} build={buildOf(board, design)} design={design} disabled={off || isDraft(board, frame.id)} /> : null;
  const comment = <Round icon={Comment} label={commenting ? "Stop commenting" : "Comment"} on={commenting} disabled={!commentable} onPress={() => setCommenting(!commenting)} />;
  const copy = <CopyDesign key={frame.id} design={seen ? design : { ...design, shot: "" }} />;
  const play = <Round icon={PlayIcon} label="Play" disabled={!seen || !(design.url || design.shot)} onPress={() => (setCommenting(false), setPlaying(true))} />;
  // Over the designs, where a tall one would leave it below the fold.
  const controls = count < 2 ? (
    // One alone has nothing to turn to: its name, and what to do with it.
    <View style={[s.alone, tall]}>
      <Text style={[s.strong, s.fill]} numberOfLines={1} maxFontSizeMultiplier={ROW_TEXT}>{name}</Text>
      {comment}
      {copy}
      {play}
      {build ? <View hitSlop={UPDOWN} style={[s.quiet, s.only, tall]}>{build}</View> : null}
    </View>
  ) : (
    <View style={[s.row, tight && s.wrap]}>
      <View hitSlop={UPDOWN} style={[s.quiet, s.capsule, tall, tight && s.line1]}>
        <Pressable accessibilityRole="button" accessibilityLabel="Previous design" hitSlop={{ ...UPDOWN, left: SLOP }} onPress={() => (haptic.select(), go(at - 1))} style={({ pressed }) => [s.arrow, s.first, pressed && s.pressed]}><ChevronLeft width={15} height={15} color={color.mutedForeground} /></Pressable>
        <Pressable ref={picker} accessibilityRole="button" accessibilityLabel="Choose a design" hitSlop={UPDOWN} onPress={() => (haptic.soft(), picker.current?.measureInWindow((x, y, w, h) => setMenu({ x, y, w, h })))} style={({ pressed }) => [s.picker, (pressed || menu) && s.pressed]}>
          {/* Laid from the right, so the count is what goes to a second line, out of sight, when there's no room. */}
          <View style={[s.words, { height: Math.ceil(20 * scale) }]}>
            <View style={s.named}>
              <Text style={[s.strong, s.name]} numberOfLines={1} maxFontSizeMultiplier={ROW_TEXT}>{name}</Text>
              <ChevronDown width={11} height={11} color={color.mutedForeground} />
            </View>
            <Text style={s.count} maxFontSizeMultiplier={ROW_TEXT}>{`${at + 1} / ${count}`}</Text>
          </View>
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel="Next design" hitSlop={UPDOWN} onPress={() => (haptic.select(), go(at + 1))} style={({ pressed }) => [s.arrow, pressed && s.pressed]}><ChevronRight width={15} height={15} color={color.mutedForeground} /></Pressable>
        {build ? <View style={s.line} /> : null}
        {build}
      </View>
      {comment}
      {copy}
      {play}
    </View>
  );
  return (
    <View onLayout={(e) => setRoom(e.nativeEvent.layout.width)} style={s.card}>
      {controls}
      {is === "improving" ? <View style={s.aside}><Shimmer style={s.finding}>{doing(designs[at]!) ?? ""}</Shimmer></View> : null}
      {later ? (
        <Pressable accessibilityRole="button" hitSlop={SLOP} onPress={() => (haptic.light(), onRound(later, board.frames.find((each) => each.from === frame.id && roundOf(each) === later)!.id))} style={({ pressed }) => [s.quiet, s.later, pressed && s.pressed]}>
          <Text style={s.strong} maxFontSizeMultiplier={ROW_TEXT}>Changed in round {later}</Text>
          <ChevronRight width={13} height={13} color={color.mutedForeground} />
        </Pressable>
      ) : null}
      {/* As tall as the design shown. */}
      <Animated.View style={[s.stack, { height: heightOf(designs[at]!) }, !still && GROW]}>
        <ScrollView ref={scroll} horizontal pagingEnabled scrollEnabled={!commenting} keyboardShouldPersistTaps="handled" contentOffset={{ x: at * room, y: 0 }} showsHorizontalScrollIndicator={false} onMomentumScrollEnd={(e) => go(Math.min(count - 1, Math.max(0, Math.round(e.nativeEvent.contentOffset.x / room))))}>
          {drawn}
        </ScrollView>
      </Animated.View>
      {playing ? <Play board={board} designs={designs.filter(({ frame }) => hasLook(frame) && (frame.url || frame.shot)).map((each) => designOf(each.frame))} screen={screen} playing={frame.id} onTurn={turn} onClose={() => setPlaying(false)} /> : null}
      {menu ? (
        <Menu
          anchor={menu}
          value={frame.id}
          options={designs.map((each) => ({ value: each.frame.id, label: nameOf(board, each), hint: each.is === "next" ? undefined : (doing(each) ?? HINT[each.is]) }))}
          onClose={() => setMenu(null)}
          onPick={(frame) => (setMenu(null), haptic.select(), turn(frame))}
        />
      ) : null}
    </View>
  );
}

/** Beside a design's name in the list of them, where there's more to say of it than that it is there. */
const HINT: Partial<Record<RoundDesign["is"], string>> = { queued: "Queued", stopped: "Stopped", failed: "Failed", built: "Built" };
const GROW = { transitionProperty: "height" as const, transitionDuration: 180 };
/** The row's look is slimmer than a finger: what it takes to press is `touch` all the same. */
const ROW = 36;
const SLOP = (touch - ROW) / 2;
const UPDOWN = { top: SLOP, bottom: SLOP };
const s = StyleSheet.create({
  fill: { flex: 1 },
  card: { marginTop: space(3), gap: space(3) },
  waits: { backgroundColor: color.codeCard },
  over: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "center" },
  finding: { ...text.label, color: color.mutedForeground },
  aside: { alignItems: "center" },
  later: { alignSelf: "center", height: ROW, flexDirection: "row", alignItems: "center", gap: space(1), paddingHorizontal: space(3) },
  design: { overflow: "hidden", backgroundColor: color.background, boxShadow: shadow.raised },
  rounded: { borderRadius: radius.surface },
  stack: { overflow: "hidden" },
  row: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 2 * SLOP, width: "100%", maxWidth: 440, alignSelf: "center" },
  alone: { flexDirection: "row", alignItems: "center", gap: 2 * SLOP, paddingLeft: space(1) },
  only: { overflow: "hidden" },
  wrap: { flexWrap: "wrap" },
  line1: { flexBasis: "100%" },
  quiet: { borderRadius: radius.capsule, borderWidth: 1, borderColor: color.border, backgroundColor: color.card, boxShadow: shadow.raised },
  round: { width: ROW, height: ROW, alignItems: "center", justifyContent: "center" },
  on: { backgroundColor: color.foreground },
  pressed: { backgroundColor: color.fill },
  off: { opacity: opacity.disabled },
  capsule: { flex: 1, flexDirection: "row", alignItems: "center", overflow: "hidden" },
  arrow: { width: touch, height: "100%", alignItems: "center", justifyContent: "center" },
  first: { width: touch - SLOP },
  picker: { flex: 1, height: "100%", justifyContent: "center" },
  words: { flexDirection: "row-reverse", flexWrap: "wrap", justifyContent: "center", columnGap: space(1.5), overflow: "hidden" },
  named: { flexDirection: "row", alignItems: "center", gap: space(1.5), maxWidth: "100%", height: "100%" },
  count: { ...text.label, color: color.mutedForeground, fontVariant: ["tabular-nums"] },
  name: { flexShrink: 1 },
  strong: { ...text.label, fontWeight: fontWeight.medium, color: color.foreground },
  line: { width: 1, height: space(4), backgroundColor: color.border },
  build: { minWidth: 56, paddingHorizontal: space(2.5), height: "100%", flexDirection: "row", alignItems: "center", justifyContent: "center", gap: space(1) },
  pin: { position: "absolute", width: PIN, height: PIN, alignItems: "center", justifyContent: "center", borderRadius: PIN / 2, borderBottomLeftRadius: 3, backgroundColor: color.mockupPin, boxShadow: shadow.mockupPin },
  // Not sent yet: its outline alone.
  waiting: { backgroundColor: color.popover, borderWidth: 2, borderColor: color.mockupPin },
  pinN: { ...text.xs, fontWeight: fontWeight.semibold, color: color.foreground },
  saidIn: { gap: space(2), paddingHorizontal: space(3.5), paddingVertical: space(2.5) },
  said: { position: "absolute", flexGrow: 0, borderRadius: radius.panel, borderWidth: 1, borderColor: color.popoverEdge, backgroundColor: color.popover, boxShadow: shadow.raised },
  saidText: { fontSize: 15, color: color.foreground },
  start: { alignSelf: "flex-start" },
  remove: { ...text.label, color: color.link },
  form: { position: "absolute", minHeight: 48, flexDirection: "row", alignItems: "center", gap: space(2), paddingLeft: space(4), paddingRight: space(2), borderRadius: radius.capsule, borderWidth: 1, borderColor: color.popoverEdge, backgroundColor: color.popover, boxShadow: shadow.raised },
  add: { width: 30, height: 30, borderRadius: radius.capsule, alignItems: "center", justifyContent: "center", backgroundColor: color.fillHover },
  addOn: { backgroundColor: color.foreground },
});
