// A round's designs in the chat, after the desktop's mockup/round-cards.tsx: where it was asked for, each a card of its
// own, as still pictures. They're live in the board's sheet only, which a card opens at itself.
import { type ReactNode, useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { Image, Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import Svg, { Circle, Defs, Pattern, Rect } from "react-native-svg";
import { featureId, features } from "../../../../app/shared/board";
import { type Board, type BoardFrame, isDrawn, lastRound } from "../../../../app/shared/mockup";
import { doing, drawerOf, hasLook, newsOf, type RoundDesign, roundDesigns, roundHead, stillOf } from "../../../../app/shared/rounds";
import type { Item } from "../../../../app/shared/thread";
import { asWorker } from "../../../../app/shared/workers";
import { duration } from "../../../../app/shared/words";
import { Check, ExclamationMarkCircle, SidebarSpinner } from "../../../../app/ui/src/icons";
import { Clock } from "../../../../app/ui/src/icons/source";
import { Shimmer, Spin } from "../../compose/motion";
import { haptic } from "../../haptics";
import { Spinning } from "../../Loader";
import { ROW_TEXT } from "../../mac/Computer";
import { lists, thread } from "../../mac/mac";
import { sheet } from "../../sheets/open";
import { color, colorOf, fontWeight, opacity, radius, shadow, space, text, touch } from "../../theme";
import { act, show, useConnected, useSight } from "../design";
import { type Picture, usePicture } from "../Image";
import { pictureOf } from "../LiveDesign";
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

/** Which round of designs one is: its card and the board's sheet show the same design of it. */
export const setKey = (session: string, feature: number, round: number) => `${session}:${feature}:${round}`;

/** A feature of the open thread's board, live as Rust pushes it. */
function useFeature(id: string, feature: number): Board | undefined {
  return useSyncExternalStore(thread.subscribe, () => (thread.get()?.id === id ? features(thread.get()?.session?.board).find((each) => featureId(each) === feature) : undefined));
}

/** A round's designs as they stand now, and what their worker says where it stands still: paused, or held at a limit. */
export function useRoundDesigns(board: Board | null | undefined, round: number): RoundDesign[] {
  const agent = drawerOf(board);
  const row = useSyncExternalStore(lists.subscribe, () => (agent ? lists.get().rows.find((each) => each.id === agent.id) : undefined));
  const worker = row?.worker && asWorker({ ...row, worker: row.worker });
  const held = agent?.state === "waiting" ? agent.line : worker && worker.kind !== "working" ? worker.word : undefined;
  return board ? roundDesigns(board, round, row?.worker?.drawing, held) : [];
}

/** Opens a round in the board's sheet, at one of its designs. The newest is followed: the round after it takes its place. */
export function openRound(session: string, board: Board, round: number, frame?: string): void {
  const feature = featureId(board);
  haptic.light();
  if (frame) show(setKey(session, feature, round), frame);
  sheet.set({ id: session, kind: "board", feature, round: round === lastRound(board) ? undefined : round });
}

/** The design a round goes on from: the first it hasn't, where it is the newest, it stopped or failed, and nobody is at work. */
export function goesOn(board: Board, round: number, designs: readonly RoundDesign[]): string | undefined {
  const state = board.rounds?.find((each) => each.round === round)?.state;
  if (round !== lastRound(board) || (state !== "stopped" && state !== "failed") || board.agents.some((agent) => agent.state === "working" || agent.state === "waiting")) return;
  return designs.find(({ is }) => is === "stopped" || is === "failed")?.frame.id;
}

/** Words that shimmer take no limit on how large they get: their own size makes up for what's over ROW_TEXT. */
export function useCapped() {
  const by = Math.min(1, ROW_TEXT / useWindowDimensions().fontScale);
  return ({ fontSize, lineHeight }: { fontSize: number; lineHeight?: number }) => ({ fontSize: fontSize * by, lineHeight: lineHeight && lineHeight * by });
}

export function Since({ at }: { at: number }) {
  const now = useSecond(true);
  return <Text style={s.time} maxFontSizeMultiplier={ROW_TEXT}>{duration(now - at)}</Text>;
}

const WORDS: Partial<Record<RoundDesign["is"], string>> = { queued: "Queued", stopped: "Stopped", failed: "Failed" };

/** Over a design: what's done to it now and for how long, that it waits its turn, or how that ended, with the way on from there. */
export function Over({ design, again }: { design: RoundDesign; again?: boolean }) {
  const { is, at, held, frame } = design;
  const { id, mac } = useThreadSession();
  const connected = useConnected();
  const capped = useCapped();
  const [asked, setAsked] = useState(false);
  const works = is !== "next" && is !== "improving" && doing(design), words = works || WORDS[is];
  if (!words) return null;
  const goOn = is === "failed" ? "Try again" : "Continue";
  return (
    <View style={[s.over, again && s.asks]}>
      {works && !held ? <Spin><SidebarSpinner width={12} height={12} color={color.foreground} /></Spin> : null}
      {is === "queued" || (works && held) ? <Clock width={12} height={12} color={color.mutedForeground} /> : null}
      {is === "failed" ? <ExclamationMarkCircle width={14} height={14} color={color.destructive} /> : null}
      {works && !held ? <Shimmer style={[s.words, capped(text.xs)]}>{works}</Shimmer> : <Text style={[s.words, is === "failed" && s.failed]} numberOfLines={1} maxFontSizeMultiplier={ROW_TEXT}>{works ? held : words}</Text>}
      {works && !held && at ? <Since at={at} /> : null}
      {again ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${goOn}${frame.name ? ` with ${frame.name}` : ""}`}
          accessibilityState={{ disabled: !connected || asked, busy: asked }}
          disabled={!connected || asked}
          hitSlop={(touch - 22) / 2}
          onPress={() => (haptic.medium(), setAsked(true), void act(mac, id, { verb: "continue", frame: frame.id }).finally(() => setAsked(false)))}
          style={({ pressed }) => [s.again, pressed && s.pressed, (!connected || asked) && s.dim]}
        >
          <Text style={s.againWords} maxFontSizeMultiplier={ROW_TEXT}>{goOn}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

/** What goes on before a round's designs have names. */
export function Ideas({ design }: { design: RoundDesign }) {
  const capped = useCapped();
  return design.held ? <Text style={s.count} maxFontSizeMultiplier={ROW_TEXT}>{design.held}</Text> : <Shimmer style={[s.count, capped(text.label)]}>{doing(design) ?? ""}</Shimmer>;
}

/** The Mac's `.design-dots`, 14 apart. */
export function Dots() {
  const id = useId();
  return (
    <Svg width="100%" height="100%" pointerEvents="none" style={StyleSheet.absoluteFill}>
      <Defs>
        <Pattern id={id} width={14} height={14} patternUnits="userSpaceOnUse"><Circle cx={7} cy={7} r={1} fill={color.marker} /></Pattern>
      </Defs>
      <Rect width="100%" height="100%" fill={`url(#${id})`} />
    </Svg>
  );
}

/** A design's picture from its top, as wide as its place. */
function Shot({ picture, frame: { w, h }, dim }: { picture: Picture; frame: BoardFrame; dim: boolean }) {
  const { uri, failed } = usePicture(picture);
  const [broken, setBroken] = useState(false);
  if (failed || broken) return <View style={s.middle}><Text style={s.quiet} maxFontSizeMultiplier={ROW_TEXT}>Picture not loaded</Text></View>;
  if (!uri) return <View style={s.middle}><Spinning size="small" /></View>;
  return <Image accessible={false} source={{ uri }} onError={() => setBroken(true)} style={[{ width: "100%", aspectRatio: w && h ? w / h : 1.6, minHeight: "100%" }, dim && s.dim]} />;
}

/** How a design looks without its page: its own picture, else, dimmed, that of the one it is made from. */
export function Still({ design: { frame, from }, small, faded = false }: { design: RoundDesign; small?: boolean; faded?: boolean }) {
  const seen = hasLook(frame) ? frame : from;
  const picture = seen && pictureOf({ shot: small ? stillOf(seen) : seen.shot, name: frame.name });
  return picture ? <Shot key={`${picture.attachment}:${picture.rev}`} picture={picture} frame={seen!} dim={faded || seen !== frame} /> : null;
}

const Mark = ({ children }: { children: ReactNode }) => <View style={s.mark}>{children}</View>;

type CardProps = { design: RoundDesign; /** Its round, as read out. */ label: string; older: boolean; phone: boolean; again: boolean; width: "33.33%" | "50%"; onOpen: () => void };
/** One design: its picture, its state over it, its name under it. The whole card opens it. */
function Card({ design, label, older, phone, again, width, onOpen }: CardProps) {
  const { frame, is, from } = design;
  const { name } = frame;
  const still = hasLook(frame) || (!!from && hasLook(from));
  const faded = is === "passed" || (older && is !== "building");
  return (
    <View style={[s.cell, { width }]}>
      <View>
        <Pressable accessibilityRole="button" accessibilityLabel={`Open ${name || "this design"} in Mockups, ${label}`} hitSlop={{ bottom: space(6.5) }} onPress={onOpen} style={({ pressed }) => [s.stage, pressed && s.pressed]}>
          <Dots />
          <View style={{ aspectRatio: phone ? 0.65 : 1.6, alignItems: "center" }}>
            {still ? <View pointerEvents="none" style={[s.look, phone && s.phone]}><Still small design={design} faded={faded} /></View> : null}
          </View>
        </Pressable>
        <View pointerEvents="box-none" style={[s.on, is === "building" && s.low]}><Over design={design} again={again} /></View>
      </View>
      <View pointerEvents="none" style={s.under}>
        {name ? <Text style={[s.title, faded ? s.back : !still && is !== "drawing" && s.faint]} numberOfLines={1} maxFontSizeMultiplier={ROW_TEXT}>{name}</Text> : <View style={s.unnamed} />}
        {is === "improving" ? <Mark><Spin><SidebarSpinner width={12} height={12} color={color.mutedForeground} /></Spin><Text style={s.quiet} maxFontSizeMultiplier={ROW_TEXT}>{doing(design)}</Text></Mark> : null}
        {is === "built" ? <Mark><Check width={12} height={12} color={color.mutedForeground} /><Text style={s.quiet} maxFontSizeMultiplier={ROW_TEXT}>Built</Text></Mark> : null}
      </View>
    </View>
  );
}

/** A round, where it was asked for: the newest in full, the ones before it lying back. None while the thread has no board of it. */
export function BoardRow({ item }: { item: Extract<Item, { kind: "board" }> }) {
  const { id } = useThreadSession();
  const board = useFeature(id, item.feature ?? 0);
  return board && item.card === "round" ? <Round board={board} round={item.round} /> : null;
}

function Round({ board, round }: { board: Board; round: number }) {
  const { id, mac } = useThreadSession();
  const connected = useConnected();
  const across = useWindowDimensions().width < 600 ? "50%" : "33.33%";
  const designs = useRoundDesigns(board, round);
  const feature = featureId(board);
  const older = round !== lastRound(board);
  const drawn = isDrawn(board, round);
  const news = newsOf(board);
  // Looked at once it leaves view: till then it's marked as new.
  const looks = useSight(id)?.has(`${feature}:${round}`) && connected && !older && !drawn && !!board.unseen;
  const latest = useRef(board);
  latest.current = board;
  useEffect(() => {
    if (looks) return () => void (latest.current.unseen && act(mac, id, { verb: "seen", feature }));
  }, [looks, mac, id, feature]);
  if (!designs.length) return null;
  const named = designs.some(({ frame }) => frame.name);
  const { title, rest, ended, label } = roundHead(board, round);
  const again = goesOn(board, round, designs);
  return (
    <View accessibilityLabel={`${label}${older ? "" : ", the newest"}`} style={s.round}>
      <View style={s.head}>
        <View accessible accessibilityRole="header" style={s.heading}>
          <Text style={older ? s.old : s.title} numberOfLines={1} maxFontSizeMultiplier={ROW_TEXT}>{title}</Text>
          {rest ? <Text style={[s.count, older && s.faint]} maxFontSizeMultiplier={ROW_TEXT}>· {rest}</Text> : null}
        </View>
        {news?.round === round && news.now === "ready" ? <View accessible accessibilityRole="image" accessibilityLabel="New" style={s.new} /> : null}
        {!drawn ? null : !named ? <Ideas design={designs[0]!} /> : designs.length > 1 ? <Text style={s.count} maxFontSizeMultiplier={ROW_TEXT}>{`${designs.filter(({ frame }) => hasLook(frame)).length} of ${designs.length}`}</Text> : null}
      </View>
      {ended ? null : <View style={s.grid}>
        {designs.map((design) => <Card key={design.frame.id} design={design} label={label} older={older} phone={board.screen === "phone"} again={design.frame.id === again} width={across} onOpen={() => openRound(id, board, round, design.frame.id)} />)}
      </View>}
    </View>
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
const s = StyleSheet.create({
  round: { marginTop: space(3), gap: space(2) },
  head: { flexDirection: "row", alignItems: "center", gap: space(2), paddingHorizontal: space(1) },
  heading: { flexDirection: "row", gap: space(1), flexShrink: 1 },
  old: { ...text.label, color: color.faintForeground, flexShrink: 1 },
  count: { ...text.label, color: color.mutedForeground, fontVariant: ["tabular-nums"] },
  new: { width: 6, height: 6, borderRadius: 3, backgroundColor: color.link },
  // Each cell has half the gap at its sides, so its width is a plain part of the row.
  grid: { flexDirection: "row", flexWrap: "wrap", marginHorizontal: -GAP / 2, rowGap: space(3.5) },
  cell: { paddingHorizontal: GAP / 2 },
  stage: { overflow: "hidden", padding: space(2), borderRadius: radius.thread, borderWidth: 1, borderColor: color.codeCardEdge, backgroundColor: color.codeCard },
  look: { width: "100%", height: "100%", overflow: "hidden", borderRadius: radius.surface, backgroundColor: color.codeCard, boxShadow: `0 0 0 1px ${color.popoverEdge}` },
  phone: { width: undefined, aspectRatio: 393 / 852 },
  on: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "center", padding: space(2) },
  low: { justifyContent: "flex-end", paddingBottom: space(4) },
  middle: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "center" },
  pressed: { opacity: opacity.dialogClose },
  dim: { opacity: opacity.disabled },
  over: { maxWidth: "100%", minHeight: 24, flexDirection: "row", alignItems: "center", gap: space(1.5), paddingHorizontal: space(2.5), borderRadius: radius.capsule, borderWidth: 1, borderColor: color.border, backgroundColor: color.card, boxShadow: shadow.raised },
  asks: { paddingRight: 1, minHeight: 26 },
  words: { ...text.xs, color: color.mutedForeground, flexShrink: 1 },
  failed: { color: color.destructive },
  time: { ...text.xs, color: color.faintForeground, fontVariant: ["tabular-nums"] },
  again: { minHeight: 22, justifyContent: "center", paddingHorizontal: space(2), borderRadius: radius.capsule, backgroundColor: color.foreground },
  againWords: { ...text.xs, fontWeight: fontWeight.medium, color: color.background },
  under: { minHeight: space(5), marginTop: space(1.5), flexDirection: "row", alignItems: "center", gap: space(2), paddingHorizontal: space(1) },
  title: { ...text.label, fontWeight: fontWeight.medium, color: color.foreground, flexShrink: 1 },
  back: { color: color.mutedForeground },
  faint: { color: color.faintForeground },
  unnamed: { width: space(20), height: space(2), borderRadius: radius.capsule, backgroundColor: color.fill },
  mark: { marginLeft: "auto", flexDirection: "row", alignItems: "center", gap: space(1) },
  quiet: { ...text.xs, color: color.mutedForeground },
  said: { flexDirection: "row", alignItems: "baseline", gap: space(2), marginTop: space(2) },
  fill: { flex: 1 },
  name: { ...text.xs, color: color.foreground, flexShrink: 1 },
  dot: { width: 6, height: 6, borderRadius: 3 },
  line: { ...text.xs, color: color.quietForeground },
});
