// The Mockups board in the thread, after the desktop's mockup/board-card.tsx: one design as a live card, two or more as
// a row of small ones, the place they come to while they're drawn, and a line for a board from before design cards.
// They open the board's sheet.
import { type ReactNode, useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { Animated, Image, Pressable, ScrollView, type ScrollViewInstance, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import Svg, { Circle, Defs, Pattern, Rect } from "react-native-svg";
import { listNames } from "../../../../app/shared/accounts";
import { boardOrEmpty, buildOf, featureId, features, FRAME_STATE, goneWords, PAST_CARD, statusWords, STOPPED_STAGE, titled } from "../../../../app/shared/board";
import { askedOf, type Board, type BoardDesign, type BoardScreen, boardStatus, CHANGED, CHANGING, changingStep, drawingOf, drawnAt, lastRound, roundOfDesign, toCome, versionOf } from "../../../../app/shared/mockup";
import type { Item } from "../../../../app/shared/thread";
import { asWorker } from "../../../../app/shared/workers";
import { duration } from "../../../../app/shared/words";
import { Play as PlayIcon, SidebarSpinner } from "../../../../app/ui/src/icons";
import { Shimmer, Spin, useStill } from "../../compose/motion";
import { haptic } from "../../haptics";
import { Spinning } from "../../Loader";
import { ROW_TEXT } from "../../mac/Computer";
import { lists, thread } from "../../mac/mac";
import { sheet } from "../../sheets/open";
import { color, colorOf, fontWeight, opacity, radius, shadow, space, text, touch } from "../../theme";
import { act, designKey, type Page, rowAt, show, useConnected } from "../design";
import { BuildButton, chatSize, Designs, Round, useCapped } from "../DesignCard";
import { type Picture, usePicture } from "../Image";
import { LiveDesign, pictureOf } from "../LiveDesign";
import { canPlay, Play } from "../Play";
import { useThreadSession } from "../session-context";
import { useSecond } from "./work";

/** An agent's tab group colour, by its name. */
export const groupColor = (name: string | undefined) => {
  try {
    return name ? colorOf(`group-${name}`) : color.mutedForeground;
  } catch {
    return color.mutedForeground;
  }
};

/** Which set of designs one is: its card and the board's sheet show the same design of it. */
export const setKey = (session: string, feature: number, version: number | string = 0) => `${session}:${feature}:${version}`;

/** A feature of the open thread's board, live as Rust pushes it. */
function useFeature(id: string, feature: number): Board | undefined {
  return useSyncExternalStore(thread.subscribe, () => (thread.get()?.id === id ? features(thread.get()?.session?.board).find((each) => featureId(each) === feature) : undefined));
}

type StageItem = Extract<Item, { kind: "board"; card: "stage" }>;

/** What the set's worker does now, and what it says where it stands still: paused, or held at a limit. */
export function useDrawer(item: Pick<StageItem, "worker"> | undefined, board: Board | undefined) {
  const row = useSyncExternalStore(lists.subscribe, () => (item ? lists.get().rows.find((each) => each.id === item.worker) : undefined));
  const worker = row?.worker && asWorker({ ...row, worker: row.worker });
  const agent = item && board?.agents.find((each) => each.id === item.worker);
  return { now: worker?.now, step: row?.worker?.drawing, held: agent?.state === "waiting" ? agent.line : worker && worker.kind !== "working" ? worker.word : undefined };
}

/** What is done now, or why it stands still, and for how long. `small`: over a small card or the row of them. */
function Step({ says, held, since, small = false, over = false }: { says: string; held?: string; since?: number; small?: boolean; /** On a design. */ over?: boolean }) {
  const capped = useCapped();
  const size = small && capped(text.xs);
  const now = useSecond(since !== undefined);
  return (
    <View style={[s.doing, (small || over) && s.still]}>
      {held ? <Text style={[s.held, over && s.bright, size]} numberOfLines={1}>{held}</Text> : <Shimmer style={[s.held, over && s.bright, size]}>{says}</Shimmer>}
      {since !== undefined ? <Text style={[s.time, over && s.bright, size]}>{duration(now - since)}</Text> : null}
    </View>
  );
}

/** What the set's worker does now, as its row says it, and for how long the set has been drawn. */
function StageLine({ item, board, small }: { item: StageItem; board?: Board; small?: boolean }) {
  const { now, held } = useDrawer(item, board);
  return <Step says={now ?? `Drawing ${listNames(item.names) || "the designs"}`} held={held} since={board?.stage?.at} small={small} />;
}

/** Over the old design while it is changed: what is done to it, if this card says it. As the new one takes over it says that still, fading. */
function Changing({ on, children }: { on: boolean; children: ReactNode }) {
  const still = useStill();
  const [up, setUp] = useState(on);
  const [last, setLast] = useState(children);
  if (on && !up) setUp(true);
  if (on && children !== last) setLast(children);
  const shown = useRef(new Animated.Value(on ? 1 : 0)).current;
  useEffect(() => {
    const fade = Animated.timing(shown, { toValue: on ? 1 : 0, duration: still ? 0 : 600, useNativeDriver: true });
    fade.start(({ finished }) => void (finished && !on && setUp(false)));
    return () => fade.stop();
  }, [on]);
  if (!up) return null;
  return (
    <Animated.View pointerEvents="none" accessibilityElementsHidden style={[s.changing, { opacity: shown }]}>
      {last ? <View style={s.middle}><View style={s.chip}>{last}</View></View> : null}
    </Animated.View>
  );
}

/** Beside a design's name: what is done to it. */
const Doing = ({ says, held }: { says: string; held: boolean }) => (
  <View pointerEvents="none" accessibilityElementsHidden style={s.says}>
    {held ? null : <Spin><SidebarSpinner width={12} height={12} color={color.mutedForeground} /></Spin>}
    <Text style={s.state} numberOfLines={1} maxFontSizeMultiplier={ROW_TEXT}>{says}</Text>
  </View>
);

/** Where the first design comes to, as large as it will be. */
function Stage({ item, board }: { item: StageItem; board?: Board }) {
  const screen = useWindowDimensions();
  const [room, setRoom] = useState(screen.width - 2 * space(4));
  const { width, height } = chatSize(item.screen, room, screen.height);
  return (
    <View onLayout={(e) => setRoom(e.nativeEvent.layout.width)}>
      <View style={[s.stage, { width, height }]} />
      <View style={s.over}><StageLine item={item} board={board} /></View>
    </View>
  );
}

/** The Mac's `.design-dots`, 14 apart from the middle out. */
function Dots({ width, height }: { width: number; height: number }) {
  const id = useId();
  return (
    <Svg width={width} height={height} pointerEvents="none" style={StyleSheet.absoluteFill}>
      <Defs>
        <Pattern id={id} x={(width / 2) % 14} y={(height / 2) % 14} width={14} height={14} patternUnits="userSpaceOnUse"><Circle cx={7} cy={7} r={1} fill={color.marker} /></Pattern>
      </Defs>
      <Rect width={width} height={height} fill={`url(#${id})`} />
    </Svg>
  );
}

type Size = ReturnType<typeof chatSize>;

/** Said in the middle of a small card's stage, with the way to ask for its design again. */
const Broken = ({ onAgain }: { onAgain: () => void }) => (
  <View accessibilityRole="alert" pointerEvents="box-none" style={s.broken}>
    <Text style={s.state} maxFontSizeMultiplier={ROW_TEXT}>This design didn’t open</Text>
    <Pressable accessibilityRole="button" hitSlop={(touch - 18) / 2} onPress={onAgain}><Text style={s.again} maxFontSizeMultiplier={ROW_TEXT}>Try again</Text></Pressable>
  </View>
);

/** A small card's design as its picture: no page to run for each card of a long chat. */
function Shot({ picture, design: { w, h }, size }: { picture: Picture; design: BoardDesign; size: Size }) {
  const { uri, failed, retry } = usePicture(picture);
  const [broken, setBroken] = useState(false);
  if (failed || broken) return <Broken onAgain={() => (setBroken(false), retry())} />;
  const aspectRatio = w && h ? w / h : size.width / size.height;
  return (
    <View pointerEvents="none" style={[s.design, { width: size.width, height: Math.min(size.height, size.width / aspectRatio) }]}>
      {uri ? <Image accessible={false} source={{ uri }} onError={() => setBroken(true)} style={{ width: "100%", aspectRatio }} /> : <Spinning size="small" style={s.fill} />}
    </View>
  );
}

/** One with no picture yet: its page, only to look at. */
function Live({ design, feature, round, screen, size }: { design: BoardDesign; feature: number; round: number; screen: BoardScreen; size: Size }) {
  const { id, mac } = useThreadSession();
  const page = useRef<Page | null>(null);
  const [again, setAgain] = useState<() => void>();
  const width = screen === "phone" ? 393 : 1440;
  return (
    <>
      <View pointerEvents="none" accessibilityElementsHidden style={[s.design, { width: size.width, height: size.height }, again && s.gone]}>
        <View style={{ width, height: size.height / size.zoom, transformOrigin: "top left", transform: [{ scale: size.zoom }] }}>
          <LiveDesign width={width} zoom={size.zoom} id={designKey(mac, id, feature, design.name, round)} design={design} shown page={page} onSide={() => undefined} onBroken={(retry) => setAgain(() => retry)} />
        </View>
      </View>
      {again ? <Broken onAgain={again} /> : null}
    </>
  );
}

type SmallProps = { name: string; design?: BoardDesign; feature: number; round: number; screen: BoardScreen; width: number; size: Size; /** What its line says, for VoiceOver. */ state?: string; changed?: boolean; onPress?: () => void; onPlay?: () => void; /** What is done to it while it is changed. */ over: ReactNode; coming: boolean; /** The right of its line. */ children?: ReactNode };
/** One design of a row: on its stage, one line under it. The whole card is its button, but for what's pressed on it. */
function Small({ name, design, feature, round, screen, width, size, state, changed, onPress, onPlay, over, coming, children }: SmallProps) {
  const [pressed, setPressed] = useState(false);
  const picture = design && pictureOf(design);
  const height = size.height + 2 * PAD;
  return (
    <View style={[{ width }, pressed && s.pressed]}>
      <Pressable accessibilityRole={onPress ? "button" : undefined} accessibilityLabel={[name, changed && CHANGED, state].filter(Boolean).join(", ")} accessibilityHint={onPress && "Opens side by side"} disabled={!onPress} hitSlop={{ bottom: touch }} onPress={onPress} onPressIn={() => setPressed(true)} onPressOut={() => setPressed(false)} style={[s.dotted, { height }]}>
        <Dots width={width - 2} height={height - 2} />
      </Pressable>
      <View pointerEvents="box-none" style={[s.on, { height }]}>
        {picture ? <Shot key={design!.shot} picture={picture} design={design!} size={size} /> : design?.url ? <Live key={design.url} design={design} feature={feature} round={round} screen={screen} size={size} /> : null}
      </View>
      <View pointerEvents="none" style={[s.on, { height }]}><Changing on={coming}>{over}</Changing></View>
      {onPlay ? <View style={s.play}><Round icon={PlayIcon} label={`Play ${name}`} onPress={onPlay} /></View> : null}
      <View pointerEvents="box-none" style={s.under}>
        <View pointerEvents="none" accessibilityElementsHidden style={s.named}>
          <Text style={s.title} numberOfLines={1} maxFontSizeMultiplier={ROW_TEXT}>{name}</Text>
          {changed ? <Text style={s.changed} maxFontSizeMultiplier={ROW_TEXT}>{CHANGED}</Text> : null}
        </View>
        {children}
      </View>
    </View>
  );
}

type RowProps = { board?: Board; feature: number; designs: ReturnType<typeof drawingOf>; screen: BoardScreen; /** Which set it is. */ set: string; /** While it's drawn. */ item?: StageItem; onOpen: (design: BoardDesign) => void };
/** Two designs or more, from being drawn to built in one place of one height: small cards, each opening side by side on its own. */
function DesignRow({ board, feature, designs, screen, set, item, onOpen }: RowProps) {
  const { id, mac } = useThreadSession();
  const connected = useConnected();
  const { step, held } = useDrawer(item, board);
  const at = item ? drawnAt(designs, step) : -1;
  const coming = (each: (typeof designs)[number]) => !!each.frame && !!each.coming;
  const window = useWindowDimensions();
  const [room, setRoom] = useState(window.width - 2 * space(4));
  const phone = screen === "phone";
  // The next card shows at the edge; on a large screen they get no larger, and more of them fit.
  const most = Math.min(room, 430);
  const width = Math.round(most * (phone ? 0.6 : 0.74));
  const size = chatSize(screen, phone ? most * 0.4 : width - 2 * PAD, window.height);
  // Where it was left, else at the first still to come: a change can be to the last of them.
  const [start] = useState(() => {
    const first = item ? designs.findIndex(toCome) : 0;
    return rowAt.get(set) ?? Math.max(0, Math.min(first * (width + GAP), designs.length * (width + GAP) - GAP - room));
  });
  useEffect(() => void (rowAt.has(set) || rowAt.set(set, start)), [set]);
  const open = (design: BoardDesign) => {
    haptic.light();
    onOpen(design);
  };
  const [playing, setPlaying] = useState<string | null>(null);
  const cards = useRef<ScrollViewInstance>(null);
  // Closed, the row is at the one it ended on, and so is the sheet.
  const turn = (name: string) => {
    const index = designs.findIndex((each) => each.name === name), design = designs[index];
    if (design?.frame) show(setKey(id, feature, versionOf(board, roundOfDesign(board, design))), name);
    cards.current?.scrollTo({ x: index * (width + GAP), animated: false });
    setPlaying(name);
  };
  return (
    <View onLayout={(e) => setRoom(e.nativeEvent.layout.width)} style={s.row}>
      <ScrollView ref={cards} horizontal showsHorizontalScrollIndicator={false} alwaysBounceHorizontal={false} decelerationRate="fast" snapToInterval={width + GAP} keyboardShouldPersistTaps="handled" contentOffset={{ x: start, y: 0 }} scrollEventThrottle={100} onScroll={(e) => rowAt.set(set, e.nativeEvent.contentOffset.x)} style={s.bleed} contentContainerStyle={s.cards}>
        {designs.map((each, index) => {
          const design = each.frame ? each : undefined;
          const gone = design && goneWords(board ?? null, design);
          const says = !item && design && !gone ? buildOf(board ?? null, design).says : undefined;
          const state = design ? (item ? (coming(each) ? CHANGING : undefined) : (gone ?? says)) : (held ?? FRAME_STATE.drawing);
          const opens = design && gone !== "Taken out";
          return (
            <Small key={each.name} name={each.name} design={design} feature={feature} round={design ? roundOfDesign(board, design) : 1} screen={screen} width={width} size={size} state={state} changed={design?.changed && !gone} coming={coming(each)} over={index === at && <Step small over says={changingStep(each.name, step)} held={held} since={board?.stage?.at} />} onPress={opens ? () => open(design) : undefined} onPlay={design && canPlay(board, design) ? () => setPlaying(each.name) : undefined}>
              {design && says ? (
                <BuildButton small says={says} name={each.name} disabled={!connected} onBuild={() => act(mac, id, { verb: "build", frame: design.frame })} onBuilt={() => open(design)} />
              ) : state && !(coming(each) && index === at) ? ( // Over it, it says so itself.
                item ? <Doing says={state} held={!!held} /> : <Text style={s.state} numberOfLines={1} maxFontSizeMultiplier={ROW_TEXT}>{state}</Text>
              ) : null}
            </Small>
          );
        })}
      </ScrollView>
      {playing !== null ? <Play board={board} designs={designs.filter((each) => each.frame !== undefined)} screen={screen} name={playing} onTurn={turn} onClose={() => setPlaying(null)} /> : null}
      {/* Over the stages, not in the scroll: in sight wherever the row is, and no height to give back. On a card being changed it says it itself. */}
      {item && !coming(designs[at]!) ? <View pointerEvents="none" style={[s.chip, s.step, { maxWidth: width - 2 * space(2) }]}><StageLine item={item} board={board} small /></View> : null}
    </View>
  );
}

/** The designs a card shows: two or more are the row, one is the large card. After a change only those it was about, as Rust's card has them: the sheet has the whole set. */
const cardsOf = (item: Extract<Item, { kind: "board"; card: "stage" | "set" }>, board: Board | undefined, step: ReturnType<typeof useDrawer>["step"]) => (item.card === "stage" ? askedOf(board, drawingOf(board, item.names, step)) : item.designs);

/** A feature's card in its thread; none while the thread has no board of it. */
export function BoardRow({ item }: { item: Extract<Item, { kind: "board" }> }) {
  const { id } = useThreadSession();
  const feature = item.feature ?? 0;
  const board = useFeature(id, feature);
  const whole = useSyncExternalStore(thread.subscribe, () => (thread.get()?.id === id ? thread.get()?.session?.board : undefined));
  const onOpen = () => sheet.set({ id, kind: "board", feature });
  const { step } = useDrawer(item.card === "stage" ? item : undefined, board);
  if (item.card === "stage" || item.card === "set") {
    const drawn = item.card === "set";
    if (!drawn && item.over) return item.stopped ? <View style={s.said}><Text style={s.line}>{STOPPED_STAGE}</Text></View> : null;
    const kept = drawn ? (boardOrEmpty(whole, feature) ?? undefined) : board;
    if (drawn && (!kept || !item.designs.length)) return null;
    // While it's drawn, of the version the set to come will be: it stays as it's left when that takes over.
    const set = setKey(id, feature, drawn ? item.version : versionOf(board));
    const cards = cardsOf(item, kept, step);
    // At its own round: the newest may have another design of that name.
    const onSide = (design: BoardDesign) => {
      const round = roundOfDesign(kept, design);
      show(setKey(id, feature, versionOf(kept, round)), design.name);
      sheet.set({ id, kind: "board", feature, round: round === lastRound(kept) ? undefined : round });
    };
    if (cards.length > 1) return <DesignRow board={kept} feature={feature} designs={cards} screen={item.screen} set={set} item={drawn ? undefined : item} onOpen={onSide} />;
    const only = cards[0];
    if (!kept || !only?.frame) return drawn ? null : <Stage item={item} board={board} />;
    return (
      <>
        <Designs board={kept} designs={[only]} screen={item.screen} set={set} draft={!drawn} onSide={() => onSide(only)} />
        {drawn ? null : <StageLine item={item} board={board} />}
      </>
    );
  }
  if (!board) return null;
  // From before design cards, or changed again further down: its board is in its sheet, and this says where.
  return (
    <Pressable onPress={onOpen} accessibilityRole="button" style={s.said}>
      <Text style={s.line} numberOfLines={1}>{titled(board, item.card === "past" ? PAST_CARD : statusWords(boardStatus(board)))}</Text>
    </Pressable>
  );
}

/** What one of the board's agents said as it ended: one quiet line, whole on a tap. */
export function BoardLineRow({ item }: { item: Extract<Item, { kind: "board_line" }> }) {
  const [open, setOpen] = useState(false);
  return (
    <Pressable onPress={() => setOpen(!open)} accessibilityRole="button" accessibilityState={{ expanded: open }} style={s.said}>
      <View style={[s.dot, { backgroundColor: groupColor(item.color) }]} />
      <Text style={[s.line, s.fill]} numberOfLines={open ? undefined : 1}>
        <Text style={s.name}>{item.name}  </Text>
        {item.text}
      </Text>
    </Pressable>
  );
}

const GAP = space(3);
/** The dots around a small card's design, its hairline with them. */
const PAD = space(3);
const s = StyleSheet.create({
  row: { marginTop: space(3) },
  // To the screen's edges, over the thread's own px-4.
  bleed: { marginHorizontal: -space(4) },
  cards: { gap: GAP, paddingHorizontal: space(4) },
  pressed: { opacity: opacity.dialogClose },
  dotted: { overflow: "hidden", borderRadius: radius.thread, borderWidth: 1, borderColor: color.codeCardEdge, backgroundColor: color.codeCard },
  on: { position: "absolute", top: 0, left: 0, right: 0, alignItems: "center", justifyContent: "center" },
  design: { overflow: "hidden", borderRadius: radius.surface, backgroundColor: color.background, boxShadow: shadow.raised },
  // In the corner the words over a row being drawn never come to.
  play: { position: "absolute", top: space(2), right: space(2) },
  gone: { opacity: 0 },
  broken: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "center", gap: space(1), paddingHorizontal: space(4) },
  again: { ...text.label, color: color.link },
  // As tall as a finger, which its words at ROW_TEXT fit in too: every state is the same height.
  under: { height: touch, flexDirection: "row", alignItems: "center", gap: space(2), paddingHorizontal: space(1) },
  named: { flex: 1, flexDirection: "row", alignItems: "center", gap: space(2) },
  title: { ...text.label, fontWeight: fontWeight.medium, color: color.foreground, flexShrink: 1 },
  changed: { ...text.label, color: color.mutedForeground },
  changing: { ...StyleSheet.absoluteFill, borderRadius: radius.thread, overflow: "hidden" },
  middle: { flex: 1, alignItems: "center", justifyContent: "center", paddingHorizontal: space(3) },
  bright: { color: color.chatForeground },
  says: { flexDirection: "row", alignItems: "center", gap: space(1.5), maxWidth: "65%" },
  state: { ...text.label, color: color.mutedForeground, textAlign: "center", flexShrink: 1 },
  chip: { maxWidth: "100%", paddingHorizontal: space(2.5), paddingVertical: space(1), borderRadius: radius.capsule, borderWidth: 1, borderColor: color.border, backgroundColor: color.card, boxShadow: shadow.raised },
  step: { position: "absolute", left: space(2), bottom: touch + space(2) },
  still: { marginTop: 0 },
  stage: { alignSelf: "center", marginTop: space(3), borderRadius: radius.surface, backgroundColor: color.card },
  // Over the whole row, not the stage alone: a phone's is too narrow for the words on one line.
  over: { ...StyleSheet.absoluteFill, top: space(3), justifyContent: "center" },
  doing: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: space(1.5), marginTop: space(2) },
  held: { ...text.sm, color: color.mutedForeground, textAlign: "center", flexShrink: 1 },
  time: { ...text.sm, color: color.faintForeground, fontVariant: ["tabular-nums"] },
  said: { flexDirection: "row", alignItems: "baseline", gap: space(2), marginTop: space(2) },
  fill: { flex: 1 },
  name: { ...text.xs, color: color.foreground, flexShrink: 1 },
  dot: { width: 6, height: 6, borderRadius: 3 },
  line: { ...text.xs, color: color.quietForeground },
});
