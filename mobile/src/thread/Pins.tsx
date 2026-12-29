// A mockup design's comments: numbered pins that keep the screen's size at any zoom, and at the foot of the screen the
// field for a new one or the words of one pressed.
import { useEffect, useEffectEvent, useState, useSyncExternalStore } from "react";
import { Alert, Keyboard, KeyboardAvoidingView, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import Animated, { type SharedValue, useAnimatedStyle } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { features } from "../../../app/shared/board";
import { COMMENT_WORDS, designPins } from "../../../app/shared/chips";
import type { Board, BoardDesign } from "../../../app/shared/mockup";
import { failure } from "../../../app/shared/session/run";
import { Plus, X } from "../../../app/ui/src/icons";
import { forMac, newId } from "../compose/state";
import { haptic } from "../haptics";
import { Input } from "../kit";
import { color, fontWeight, radius, shadow, space, text, touch } from "../theme";
import { useThreadSession } from "./session-context";

/** A comment being written at a spot, as parts of its page's width and height, or the one pressed, `n`. */
export type Note = { frame: string } & ({ x: number; y: number; w: number; h: number; under: Promise<string> } | { n: number });
export const PIN = 24;
/** The field's room over the keyboard. */
export const FIELD = 48 + 2 * space(2);

/** Where a page's corner is on the screen, how large it shows, and its size in its own pixels. */
export type Spread = { x: number; y: number; z: number; w: number; h: number };

/** Over a design wherever it is on the screen, at the screen's own size. `box`: its place on the canvas `at` moves. */
export function Over({ at, box, children }: { at: SharedValue<Spread>; box?: { x: number; y: number; w: number; h: number }; children: React.ReactNode }) {
  const style = useAnimatedStyle(() => {
    const { x, y, z, w, h } = at.value;
    return box ? { left: x + box.x * z, top: y + box.y * z, width: box.w * z, height: box.h * z } : { left: x, top: y, width: w * z, height: h * z };
  }, [box?.x, box?.y, box?.w, box?.h]);
  return <Animated.View pointerEvents="box-none" style={[s.over, style]}>{children}</Animated.View>;
}

/** Numbered on from every set's comments, as Rust does once they're sent and as their chips show. */
function usePins(board: Board, design: BoardDesign) {
  const { id, mac, session } = useThreadSession();
  const { chips } = forMac(mac);
  const waiting = useSyncExternalStore(chips.chips.subscribe, () => chips.of(id));
  return { id, chips, ...designPins({ ...board, more: features(session?.board) }, design, waiting) };
}

export function Pins({ board, design, note, onNote }: { board: Board; design: BoardDesign; note: Note | null; onNote: (note: Note | null) => void }) {
  const { pins, next } = usePins(board, design);
  const here = note?.frame === design.frame ? note : null;
  const at = ({ x, y }: { x: number; y: number }) => ({ left: `${x * 100}%` as const, top: `${y * 100}%` as const });
  return (
    <>
      {pins.map((each) => {
        const open = !!here && "n" in here && here.n === each.n;
        return (
          <Pressable key={each.n} accessibilityRole="button" accessibilityLabel={`Comment ${each.n}${each.chip ? ", not sent yet" : ""}: ${each.text}`} accessibilityState={{ expanded: open }} hitSlop={(touch - PIN) / 2} onPress={() => (haptic.light(), onNote(open ? null : { frame: design.frame, n: each.n }))} style={[s.pin, each.chip && s.waiting, at(each)]}>
            <Text style={s.n} maxFontSizeMultiplier={1.2}>{each.n}</Text>
          </Pressable>
        );
      })}
      {here && "x" in here ? <View pointerEvents="none" style={[s.pin, s.waiting, at(here)]}><Text style={s.n} maxFontSizeMultiplier={1.2}>{next}</Text></View> : null}
    </>
  );
}

/** At the foot of the screen: the field for a new comment, right over the keyboard, or one pressed. `onKeyboard`: how much of the screen it leaves. */
export function Words({ board, design, note, onKeyboard, onClose }: { board: Board; design: BoardDesign; note: Note; onKeyboard: (covered: number) => void; onClose: () => void }) {
  const { id, chips, pins } = usePins(board, design);
  const insets = useSafeAreaInsets();
  const [words, setWords] = useState("");
  /** How much of the screen the keyboard covers. */
  const [up, setUp] = useState(0);
  const covers = useEffectEvent(onKeyboard);
  useEffect(() => {
    const shows = Keyboard.addListener("keyboardWillShow", ({ endCoordinates }) => setUp(endCoordinates.height));
    const hides = Keyboard.addListener("keyboardWillHide", () => setUp(0));
    return () => (shows.remove(), hides.remove());
  }, []);
  // Again as its pin moves: the words stay, and the new spot comes in sight too.
  useEffect(() => void (up && covers(up)), [up, note]);
  const opened = "n" in note ? pins.find((each) => each.n === note.n) : undefined;
  // Sent or dealt with meanwhile.
  const gone = "n" in note && !opened;
  useEffect(() => void (gone && onClose()), [gone]);
  if (gone) return null;
  const add = async () => {
    if (!("x" in note) || !words.trim()) return;
    haptic.light();
    onClose();
    // In the page's own pixels, as the desktop has them.
    const comment = { frame: design.frame, name: design.name, x: Math.round(note.x * note.w), y: Math.round(note.y * note.h), w: Math.round(note.w), h: Math.round(note.h), under: (await note.under) || null, text: words.trim() };
    const reply = await chips.add(id, { kind: "design", id: newId(), comment });
    if (!reply.ok) Alert.alert(failure(reply));
  };
  const edges = { marginLeft: insets.left + space(3), marginRight: insets.right + space(3), marginBottom: up ? space(2) : insets.bottom + space(2) };
  return (
    <KeyboardAvoidingView behavior="padding" pointerEvents="box-none" style={s.foot}>
      {opened ? (
        <View style={[s.field, s.said, edges]}>
          <ScrollView alwaysBounceVertical={false} style={s.fill} contentContainerStyle={s.saidIn}>
            <Text style={s.words}>{opened.text}</Text>
            {opened.chip ? <Pressable accessibilityRole="button" accessibilityLabel={COMMENT_WORDS.remove} hitSlop={space(3)} onPress={() => (haptic.light(), onClose(), chips.drop(id, [opened.chip!]))} style={s.start}><Text style={s.remove}>Remove</Text></Pressable> : null}
          </ScrollView>
          <Pressable accessibilityRole="button" accessibilityLabel="Close comment" onPress={onClose} style={s.press}><X width={16} height={16} color={color.mutedForeground} /></Pressable>
        </View>
      ) : (
        <View style={[s.field, edges]}>
          {/* No value: it keeps its own text, as one set back late drops what's typed fast. */}
          <Input bare autoFocus label="Your comment" placeholder="What should change here?" onChange={setWords} returnKeyType="done" onSubmitEditing={() => void add()} clearButtonMode="never" style={s.fill} textStyle={s.words} />
          <Pressable accessibilityRole="button" accessibilityLabel={COMMENT_WORDS.cancel} onPress={onClose} style={s.press}><X width={16} height={16} color={color.mutedForeground} /></Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel="Add comment" accessibilityState={{ disabled: !words.trim() }} disabled={!words.trim()} onPress={() => void add()} style={s.press}>
            <View style={[s.add, words.trim() ? s.addOn : null]}><Plus width={15} height={15} color={words.trim() ? color.background : color.foreground} /></View>
          </Pressable>
        </View>
      )}
    </KeyboardAvoidingView>
  );
}

const s = StyleSheet.create({
  fill: { flex: 1 },
  over: { position: "absolute" },
  // Its corner is at its spot.
  pin: { position: "absolute", marginTop: -PIN, width: PIN, height: PIN, alignItems: "center", justifyContent: "center", borderRadius: PIN / 2, borderBottomLeftRadius: 3, backgroundColor: color.mockupPin, boxShadow: shadow.mockupPin },
  // Not sent yet: its outline alone.
  waiting: { backgroundColor: color.popover, borderWidth: 2, borderColor: color.mockupPin },
  n: { ...text.xs, fontWeight: fontWeight.semibold, color: color.foreground },
  foot: { ...StyleSheet.absoluteFill, justifyContent: "flex-end" },
  field: { minHeight: 48, flexDirection: "row", alignItems: "center", paddingLeft: space(4), paddingRight: space(0.5), borderRadius: 24, borderWidth: 1, borderColor: color.popoverEdge, backgroundColor: color.popover, boxShadow: shadow.raised },
  said: { maxHeight: 200, alignItems: "flex-start" },
  saidIn: { gap: space(2), paddingVertical: space(3) },
  words: { fontSize: 15, color: color.foreground },
  start: { alignSelf: "flex-start" },
  remove: { ...text.label, color: color.link },
  press: { width: touch, height: touch, alignItems: "center", justifyContent: "center" },
  add: { width: 30, height: 30, borderRadius: radius.capsule, alignItems: "center", justifyContent: "center", backgroundColor: color.fillHover },
  addOn: { backgroundColor: color.foreground },
});
