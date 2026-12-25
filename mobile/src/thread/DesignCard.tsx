// Designs, as the desktop's mockup/card.tsx: one live design and one row of controls. In the chat it's one alone, the row
// under it (two or more are rows/board.tsx's); in the board's sheet (`swipe`) they lie side by side, the row over them.
import { type ComponentType, type ReactNode, type RefObject, useContext, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { AccessibilityInfo, Alert, Pressable, ScrollView, type ScrollViewInstance, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import Animated from "react-native-reanimated";
import { type BuildSays, buildOf, features, goneWords } from "../../../app/shared/board";
import { COMMENT_WORDS, type DesignPin, designPins } from "../../../app/shared/chips";
import { type Board, type BoardDesign, type BoardScreen, isDraft, isDrawn, roundOfDesign, shownOf } from "../../../app/shared/mockup";
import { failure } from "../../../app/shared/session/run";
import { Check, ChevronDown, ChevronLeft, ChevronRight, Copy, type IconProps, Play as PlayIcon, Plus } from "../../../app/ui/src/icons";
import { Comment } from "../../../app/ui/src/icons/sidebar";
import { Grid } from "../../../app/ui/src/icons/tab";
import { Shimmer, useStill } from "../compose/motion";
import { forMac, newId } from "../compose/state";
import { haptic } from "../haptics";
import { Input, Menu, Reveal } from "../kit";
import { ROW_TEXT } from "../mac/Computer";
import { color, fontWeight, opacity, radius, shadow, space, text, touch } from "../theme";
import { LiveDesign, pictureOf } from "./LiveDesign";
import { act, designKey, type Page, show, under, useConnected, useHeights, useShowing } from "./design";
import { copyImage, imageUri } from "./Image";
import { canPlay, Play } from "./Play";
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

/** Fit one screen in the chat. Longer pages scroll inside that same space. */
export function chatSize(screen: BoardScreen, room: number, screenHeight: number) {
  const [w, h] = screen === "phone" ? [393, 852] : [1440, 900];
  const zoom = Math.min(1, room / w, screenHeight * 0.6 / h);
  return { width: w * zoom, height: h * zoom, zoom };
}

type DrawnProps = { zoom: number; board: Board; design: BoardDesign; size: { width: number; height: number }; rounded: boolean; live: boolean; shown: boolean; commenting: boolean; page: RefObject<Page | null> };
/** One design in its place, with its comments. */
function Drawn({ zoom, board, design, size, rounded, live, shown, commenting, page }: DrawnProps) {
  const { id, mac, session } = useThreadSession();
  const { chips } = forMac(mac);
  const waiting = useSyncExternalStore(chips.chips.subscribe, () => chips.of(id));
  const [side, setSide] = useState({ x: 0, width: 0 });
  const wide = { x: side.x, width: side.width || size.width };
  const scaled = { width: size.width * zoom, height: size.height * zoom };
  // Numbered on from every set's comments, as Rust does once they're sent and as their chips show.
  const { pins, next } = designPins({ ...board, more: features(session?.board) }, design, waiting);
  const add = async ({ x, y }: Spot, under: string, words: string) => {
    const comment = { frame: design.frame, name: design.name, x: Math.round(x * wide.width), y: Math.round(y * size.height), w: Math.round(wide.width), h: size.height, under: under || null, text: words };
    const reply = await chips.add(id, { kind: "design", id: newId(), comment });
    if (!reply.ok) Alert.alert(failure(reply));
  };
  return (
    <View style={[s.design, scaled, rounded && s.rounded]}>
      {live ? (
        <View style={[size, { transformOrigin: "top left", transform: [{ scale: zoom }] }]}>
          <LiveDesign key={size.width} width={size.width} zoom={zoom} id={designKey(mac, id, board.id ?? 0, design.name, roundOfDesign(board, design))} design={design} shown={shown} page={page} onSide={setSide} />
        </View>
      ) : null}
      <Pins pins={pins} next={next} size={scaled} page={{ x: wide.x * zoom, width: wide.width * zoom }} commenting={commenting} onUnder={({ x, y }) => under(page.current, x * wide.width, y * size.height)} onAdd={(...said) => void add(...said)} onRemove={(chip) => chips.drop(id, [chip])} />
    </View>
  );
}

/** The one surface every control in the row sits on. */
export function Round({ icon: Icon, label, on = false, disabled = false, onPress }: { icon: ComponentType<IconProps>; label: string; on?: boolean; disabled?: boolean; onPress: () => void }) {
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
    AccessibilityInfo.announceForAccessibility("Copied");
    const timer = setTimeout(() => setCopied(false), 3000);
    return () => clearTimeout(timer);
  }, [copied]);
  const picture = pictureOf(design);
  const copy = async () => setCopied(await copyImage(await imageUri(picture!.owner ?? id, picture!.attachment, undefined, picture!.rev)));
  return <Round icon={copied ? Check : Copy} label={copied ? "Copied" : "Copy as image"} disabled={!picture} onPress={() => void copy()} />;
}

export function BuildButton({ says: board, name, small = false, disabled, onBuild, onBuilt }: { says: BuildSays; name: string; /** On its own under a small card, not in the row's capsule. */ small?: boolean; disabled: boolean; onBuild: () => Promise<unknown>; onBuilt?: () => void }) {
  const [asked, setAsked] = useState(false);
  const capped = useCapped();
  const says = asked ? "Building" : board;
  const still = says === "Building" || says === "Waiting" || (says === "Built" && !onBuilt);
  const press = () => {
    if (says === "Built") return onBuilt!();
    haptic.medium();
    setAsked(true);
    void onBuild().finally(() => setAsked(false));
  };
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={`${says} ${name}`} accessibilityState={{ disabled: disabled || still, busy: says === "Building" }} disabled={disabled || still} hitSlop={small ? SMALL_SLOP : UPDOWN} onPress={press} style={({ pressed }) => [s.build, small && [s.quiet, s.small], pressed && s.pressed, disabled && s.off]}>
      {says === "Built" ? <Check width={13} height={13} color={color.foreground} /> : null}
      {says === "Building" ? <Shimmer style={small ? [s.strong, capped(text.label)] : s.strong}>Building</Shimmer> : <Text style={s.strong} maxFontSizeMultiplier={ROW_TEXT}>{says}</Text>}
    </Pressable>
  );
}

/** Words that shimmer take no limit on how large they get: their own size makes up for what's over ROW_TEXT. */
export function useCapped() {
  const by = Math.min(1, ROW_TEXT / useWindowDimensions().fontScale);
  return ({ fontSize, lineHeight }: { fontSize: number; lineHeight?: number }) => ({ fontSize: fontSize * by, lineHeight: lineHeight && lineHeight * by });
}

type DesignsProps = {
  board: Board;
  designs: BoardDesign[];
  screen: BoardScreen;
  /** Which set it is: the design shown is one for all that draw it. */
  set: string;
  swipe?: boolean;
  /** Opens them side by side; the sheet that already does has none. */
  onSide?: () => void;
  /** Being drawn: all but to build it. */
  draft?: boolean;
};

export function Designs({ board, designs, screen, set, swipe = false, onSide, draft = false }: DesignsProps) {
  const { id, mac } = useThreadSession();
  const connected = useConnected();
  const still = useStill();
  const heights = useHeights();
  const showing = useShowing(set);
  const at = shownOf(designs, showing, isDrawn(board, roundOfDesign(board, designs[0]!)));
  const design = designs[at]!;
  const { width: screenWidth, height: screenHeight, fontScale } = useWindowDimensions();
  const [room, setRoom] = useState(screenWidth - 2 * space(4));
  const [commenting, setCommenting] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [menu, setMenu] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const picker = useRef<React.ComponentRef<typeof View>>(null);
  const scroll = useRef<ScrollViewInstance>(null);
  const page = useRef<Page | null>(null);
  const chat = chatSize(screen, room, screenHeight);
  const zoom = swipe ? 1 : chat.zoom;
  const natural = screen === "phone" ? 393 : 1440;
  const width = swipe ? (screen === "phone" ? Math.min(room, natural) : room) : natural;
  const heightOf = (each: BoardDesign) => heights.get(`${width}:${each.url}`) ?? Math.round(width * (each.w && each.h ? each.h / each.w : screen === "phone" ? 852 / 393 : 0.625));
  // One drawn again since has its own card further down.
  const gone = goneWords(board, design);
  const off = !connected || !!gone;
  const count = designs.length;

  const go = (next: number) => {
    setCommenting(false);
    show(set, designs[(next + count) % count]!.name);
  };
  // To the design shown, as another card or an arrow left it; a swipe is there already.
  useEffect(() => scroll.current?.scrollTo({ x: at * room, animated: !still }), [at, room]);

  const other = useRef<Page | null>(null);
  const drawn = designs.map((each, index) => {
    const shown = index === at;
    const away = (index - at + count) % count;
    // The ones a step away are ready before they're asked for.
    const live = <Drawn zoom={zoom} board={board} design={each} size={{ width, height: swipe ? heightOf(each) : Math.max(heightOf(each), chat.height / zoom) }} rounded={screen === "desktop"} live={away <= 1 || away === count - 1} shown={shown} commenting={commenting && shown && !off} page={shown ? page : other} />;
    if (swipe) return <View key={each.name} style={{ width: room, alignItems: "center" }}>{live}</View>;
    return (
      <View key={each.name} style={s.layer}>
        <ScrollView bounces={false} keyboardShouldPersistTaps="handled" scrollEnabled={heightOf(each) * zoom > chat.height} style={{ maxHeight: chat.height, width: chat.width }}>
          {live}
        </ScrollView>
      </View>
    );
  });

  // The row is one line while a short name fits beside everything else in it, else the capsule has a line of its own.
  const scale = Math.min(fontScale, ROW_TEXT);
  const row = Math.min(room, s.row.maxWidth);
  const tight = row - (onSide ? 4 : 3) * touch - 2 * touch + SLOP - (56 + 44) * scale - 17 < 0;
  const tall = { height: Math.max(ROW, Math.ceil(20 * scale) + space(3)) };
  const side = onSide && gone !== "Taken out" ? <Round icon={Grid} label="Open side by side" onPress={onSide} /> : null;
  const build = <BuildButton key={design.name} says={buildOf(board, design).says} name={design.name} disabled={off || isDraft(board, design.frame)} onBuild={() => act(mac, id, { verb: "build", frame: design.frame })} onBuilt={onSide} />;
  const comment = gone ? null : <Round icon={Comment} label={commenting ? "Stop commenting" : "Comment"} on={commenting} disabled={off} onPress={() => setCommenting(!commenting)} />;
  const copy = <CopyDesign key={design.name} design={design} />;
  const play = gone === "Taken out" ? null : <Round icon={PlayIcon} label="Play" disabled={!canPlay(board, design)} onPress={() => (setCommenting(false), setPlaying(true))} />;
  // One alone has nothing to turn to: its name, and what to do with it.
  const alone = (
    <View style={[s.alone, tall]}>
      <Text style={[s.strong, s.fill]} numberOfLines={1} maxFontSizeMultiplier={ROW_TEXT}>{design.name}</Text>
      {comment}
      {copy}
      {play}
      {side}
      {draft ? null : gone ? <Text style={s.gone} maxFontSizeMultiplier={ROW_TEXT}>{gone}</Text> : <View hitSlop={UPDOWN} style={[s.quiet, s.only, tall]}>{build}</View>}
    </View>
  );
  // Over the designs in the sheet, where a tall one would leave it below the fold.
  const controls = count < 2 ? alone : (
    <View style={[s.row, tight && s.wrap]}>
      {tight ? null : side}
      <View hitSlop={UPDOWN} style={[s.quiet, s.capsule, tall, tight && s.line1]}>
        <Pressable accessibilityRole="button" accessibilityLabel="Previous design" disabled={count < 2} hitSlop={{ ...UPDOWN, left: SLOP }} onPress={() => (haptic.select(), go(at - 1))} style={({ pressed }) => [s.arrow, s.first, pressed && s.pressed, count < 2 && s.off]}><ChevronLeft width={15} height={15} color={color.mutedForeground} /></Pressable>
        <Pressable ref={picker} accessibilityRole="button" accessibilityLabel="Choose a design" accessibilityValue={{ text: `${design.name}, ${at + 1} of ${count}` }} hitSlop={UPDOWN} onPress={() => (haptic.soft(), picker.current?.measureInWindow((x, y, w, h) => setMenu({ x, y, w, h })))} style={({ pressed }) => [s.picker, (pressed || menu) && s.pressed]}>
          {/* Laid from the right, so the count is what goes to a second line, out of sight, when there's no room. */}
          <View style={[s.words, { height: Math.ceil(20 * scale) }]}>
            <View style={s.named}>
              <Text style={[s.strong, s.name]} numberOfLines={1} maxFontSizeMultiplier={ROW_TEXT}>{design.name}</Text>
              <ChevronDown width={11} height={11} color={color.mutedForeground} />
            </View>
            <Text style={s.count} maxFontSizeMultiplier={ROW_TEXT}>{`${at + 1} / ${count}`}</Text>
          </View>
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel="Next design" disabled={count < 2} hitSlop={UPDOWN} onPress={() => (haptic.select(), go(at + 1))} style={({ pressed }) => [s.arrow, pressed && s.pressed, count < 2 && s.off]}><ChevronRight width={15} height={15} color={color.mutedForeground} /></Pressable>
        {draft ? null : <View style={s.line} />}
        {draft ? null : gone ? <Text style={s.gone} maxFontSizeMultiplier={ROW_TEXT}>{gone}</Text> : build}
      </View>
      {tight ? side : null}
      {comment}
      {copy}
      {play}
    </View>
  );
  return (
    <View onLayout={(e) => setRoom(e.nativeEvent.layout.width)} style={s.card}>
      {swipe ? controls : null}
      {/* One screen in the chat, whatever the page's own height; in the sheet as tall as the design shown. */}
      <Animated.View style={[s.stack, { height: swipe ? heightOf(design) : chat.height }, !still && GROW]}>
        {swipe ? (
          <ScrollView ref={scroll} horizontal pagingEnabled scrollEnabled={!commenting} keyboardShouldPersistTaps="handled" contentOffset={{ x: at * room, y: 0 }} showsHorizontalScrollIndicator={false} onMomentumScrollEnd={(e) => go(Math.min(count - 1, Math.max(0, Math.round(e.nativeEvent.contentOffset.x / room))))}>
            {drawn}
          </ScrollView>
        ) : drawn}
      </Animated.View>
      {swipe ? null : controls}
      {playing ? <Play board={board} designs={designs} screen={screen} name={design.name} onTurn={(name) => show(set, name)} onClose={() => setPlaying(false)} /> : null}
      {menu ? (
        <Menu
          anchor={menu}
          value={design.name}
          options={designs.map((each) => {
            const { says } = buildOf(board, each);
            return { value: each.name, label: each.name, hint: says === "Built" || says === "Building" || says === "Waiting" ? says : undefined };
          })}
          onClose={() => setMenu(null)}
          onPick={(name) => (setMenu(null), haptic.select(), go(designs.findIndex((each) => each.name === name)))}
        />
      ) : null}
    </View>
  );
}

const GROW = { transitionProperty: "height" as const, transitionDuration: 180 };
/** The row's look is slimmer than a finger: what it takes to press is `touch` all the same. */
const ROW = 36;
const SLOP = (touch - ROW) / 2;
const UPDOWN = { top: SLOP, bottom: SLOP };
/** A small card's button is as tall as its words, 30 at their usual size. */
const SMALL_SLOP = (touch - 30) / 2;
const s = StyleSheet.create({
  fill: { flex: 1 },
  card: { marginTop: space(3), gap: space(3) },
  layer: { position: "absolute", left: 0, right: 0, top: 0, alignItems: "center" },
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
  small: { height: undefined, paddingVertical: space(1.25) },
  gone: { ...text.label, color: color.mutedForeground, paddingHorizontal: space(3) },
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
