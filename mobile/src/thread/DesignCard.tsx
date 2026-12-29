// A round's designs in the board's sheet, live and side by side, the one shown named over them and its
// controls in the sheet's bar. The chat has them as still cards (rows/board.tsx).
import { type ComponentType, type ReactNode, type RefObject, useContext, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Alert, Pressable, ScrollView, type ScrollViewInstance, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import Animated from "react-native-reanimated";
import { buildOf, features } from "../../../app/shared/board";
import { COMMENT_WORDS, type DesignPin, designPins } from "../../../app/shared/chips";
import { type Board, type BoardDesign, designOf, isDraft, roundOf, roundOfDesign } from "../../../app/shared/mockup";
import { doing, hasLook, isDone, nameOf, type RoundDesign, takesComments } from "../../../app/shared/rounds";
import { failure } from "../../../app/shared/session/run";
import { Check, ChevronDown, ChevronRight, Copy, type IconProps, Play as PlayIcon, Plus } from "../../../app/ui/src/icons";
import { Comment } from "../../../app/ui/src/icons/sidebar";
import { Shimmer, useStill } from "../compose/motion";
import { DialogButton } from "../Button";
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

/** One of the bar's icons, a finger wide. */
function Round({ icon: Icon, label, on = false, disabled = false, onPress }: { icon: ComponentType<IconProps>; label: string; on?: boolean; disabled?: boolean; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ selected: on, disabled }} disabled={disabled} onPress={() => (haptic.light(), onPress())} style={({ pressed }) => [s.quiet, s.round, on ? s.on : pressed && s.pressed, disabled && s.off]}>
      <Icon width={20} height={20} color={on ? color.background : color.foreground} />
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
    <View style={s.fill}>
      <DialogButton title={words} size="lg" silent variant={works || says === "Built" ? "soft" : "default"} Icon={says === "Built" ? Check : undefined} disabled={disabled || still} busy={asked} onPress={press} />
      {open && picture ? <Viewer images={[picture]} index={0} onClose={() => setOpen(false)} /> : null}
    </View>
  );
}

/** What is done with the design shown. */
export type DesignMode = "comment" | "play" | null;
/** Which of a round's designs is shown. */
const useAt = (set: string, designs: readonly RoundDesign[]) => {
  const showing = useShowing(set);
  return Math.max(0, designs.findIndex(({ frame }) => frame.id === showing));
};

type ModeProps = { board: Board; designs: RoundDesign[]; /** Which round it is: the design shown is one for all that draw it. */ set: string; mode: DesignMode; onMode: (mode: DesignMode) => void };

/** What to do with the design shown, at the sheet's foot: comment, copy, play and build. */
export function DesignBar({ board, designs, set, mode, onMode }: ModeProps) {
  const { id, mac } = useThreadSession();
  const connected = useConnected();
  const { chips } = forMac(mac);
  const waiting = useSyncExternalStore(chips.chips.subscribe, () => chips.of(id)).some((chip) => chip.kind === "design");
  const shown = designs[useAt(set, designs)]!;
  const { frame } = shown;
  const design = designOf(frame);
  const seen = hasLook(frame);
  const commentable = connected && seen && takesComments(board, shown);
  const commenting = mode === "comment" && commentable;
  const said = commenting ? "Tap where something should change." : waiting ? "Your comments wait in the chat till you send them." : null;
  return (
    <View style={s.foot}>
      {said ? <Text style={s.hint} maxFontSizeMultiplier={ROW_TEXT}>{said}</Text> : null}
      <View style={s.bar}>
        <Round icon={Comment} label={commenting ? "Stop commenting" : "Comment"} on={commenting} disabled={!commentable} onPress={() => onMode(commenting ? null : "comment")} />
        <CopyDesign key={frame.id} design={seen ? design : { ...design, shot: "" }} />
        <Round icon={PlayIcon} label="Play" disabled={!seen || !(design.url || design.shot)} onPress={() => onMode("play")} />
        {isDone(shown) ? <BuildButton key={`build ${frame.id}`} build={buildOf(board, design)} design={design} disabled={!connected || !seen || isDraft(board, frame.id)} /> : null}
      </View>
    </View>
  );
}

type DesignsProps = ModeProps & {
  round: number;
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
export function Designs({ board, round, designs, set, mode, onMode, onRound }: DesignsProps) {
  const connected = useConnected();
  const still = useStill();
  const heights = useHeights();
  const screen = board.screen ?? "desktop";
  const at = useAt(set, designs);
  const { frame, is, later } = designs[at]!;
  const { width: screenWidth } = useWindowDimensions();
  const [room, setRoom] = useState(screenWidth - 2 * space(4));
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
  const commenting = mode === "comment" && connected && hasLook(frame) && takesComments(board, designs[at]!);
  const count = designs.length;
  const again = goesOn(board, round, designs);
  const turn = (frame: string) => {
    if (mode === "comment") onMode(null);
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

  return (
    <View onLayout={(e) => setRoom(e.nativeEvent.layout.width)} style={s.card}>
      {/* Swiped between; the name lists them all. */}
      <Pressable ref={picker} disabled={count < 2} accessibilityRole={count < 2 ? "header" : "button"} accessibilityHint={count < 2 ? undefined : "Lists the designs"} onPress={() => (haptic.soft(), picker.current?.measureInWindow((x, y, w, h) => setMenu({ x, y, w, h })))} style={({ pressed }) => [s.picker, (pressed || menu) && s.pressed]}>
        <Text style={s.name} numberOfLines={1} maxFontSizeMultiplier={ROW_TEXT}>{nameOf(board, designs[at]!)}</Text>
        {count > 1 ? <ChevronDown width={14} height={14} color={color.mutedForeground} /> : null}
      </Pressable>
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
      {count > 1 ? <View accessible={false} style={s.dots}>{designs.map((each, index) => <View key={each.frame.id} style={[s.dot, index === at && s.on]} />)}</View> : null}
      {mode === "play" ? <Play board={board} designs={designs.filter(({ frame }) => hasLook(frame) && (frame.url || frame.shot)).map((each) => designOf(each.frame))} screen={screen} playing={frame.id} onTurn={turn} onClose={() => onMode(null)} /> : null}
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
/** Slimmer than a finger: what it takes to press is `touch` all the same. */
const ROW = 36;
const SLOP = (touch - ROW) / 2;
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
  foot: { gap: space(2.5) },
  hint: { ...text.label, color: color.mutedForeground, textAlign: "center" },
  bar: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: space(2.5) },
  quiet: { borderRadius: radius.capsule, borderWidth: 1, borderColor: color.border, backgroundColor: color.card, boxShadow: shadow.raised },
  round: { width: touch, height: touch, alignItems: "center", justifyContent: "center" },
  on: { backgroundColor: color.foreground },
  pressed: { backgroundColor: color.fill },
  off: { opacity: opacity.disabled },
  picker: { alignSelf: "center", maxWidth: "100%", minHeight: touch, flexDirection: "row", alignItems: "center", gap: space(1.5), paddingHorizontal: space(3), borderRadius: radius.capsule },
  name: { fontSize: 17, fontWeight: fontWeight.semibold, color: color.foreground, flexShrink: 1 },
  dots: { flexDirection: "row", justifyContent: "center", gap: space(2) },
  dot: { width: 7, height: 7, borderRadius: 4, backgroundColor: color.fillHover },
  strong: { ...text.label, fontWeight: fontWeight.medium, color: color.foreground },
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
