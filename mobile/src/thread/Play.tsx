// A design on the whole screen, at its real size, as the desktop's Play: one slim bar, and the page scrolls in itself.
// It's the same live page as in the chat and the sheet (modules/drawing), so what the user did in it is there too.
import { type ComponentType, useEffect, useRef, useState } from "react";
import { Modal, Platform, Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { Gesture, GestureDetector, GestureHandlerRootView } from "react-native-gesture-handler";
import { SafeAreaView } from "react-native-safe-area-context";
import { goneWords } from "../../../app/shared/board";
import { type Board, type BoardDesign, type BoardScreen, roundOfDesign, roundsOf } from "../../../app/shared/mockup";
import { ChevronLeft, ChevronRight, type IconProps, X } from "../../../app/ui/src/icons";
import { haptic } from "../haptics";
import { Reveal } from "../kit";
import { ROW_TEXT } from "../mac/Computer";
import { useSheetHold } from "../sheets/hold";
import { color, fontWeight, space, text, touch } from "../theme";
import { designKey, type Page } from "./design";
import { LiveDesign } from "./LiveDesign";
import { useThreadSession } from "./session-context";

/** Whether there's a page or a picture of it, and it wasn't taken out. */
export const canPlay = (board: Board | null | undefined, design: BoardDesign) => !!(design.url || design.shot) && goneWords(board ?? null, design) !== "Taken out";

const Press = ({ icon: Icon, label, onPress }: { icon: ComponentType<IconProps>; label: string; onPress: () => void }) => (
  <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} style={({ pressed }) => [s.press, pressed && s.pressed]}>
    <Icon width={18} height={18} color={color.foreground} />
  </Pressable>
);

type PlayProps = { board: Board | null | undefined; designs: readonly BoardDesign[]; screen: BoardScreen; /** The one played. */ name: string; onTurn: (name: string) => void; onClose: () => void };

export function Play({ board, designs, screen, name, onTurn, onClose }: PlayProps) {
  const { id, mac } = useThreadSession();
  const { width } = useWindowDimensions();
  const [visible, setVisible] = useState(true);
  const page = useRef<Page | null>(null);
  useSheetHold();
  const close = () => (Platform.OS === "ios" ? setVisible(false) : onClose());
  const all = designs.filter((each) => canPlay(board, each));
  const at = all.findIndex((each) => each.name === name);
  const design = all[at];
  // Taken out while it was played.
  useEffect(() => void (design || close()), [design]);
  const turn = (by: number) => (haptic.select(), onTurn(all[(at + by + all.length) % all.length]!.name));
  const pull = Gesture.Pan().runOnJS(true).activeOffsetY(10).onEnd((e) => void ((e.translationY > 60 || e.velocityY > 700) && close()));
  const round = design && roundsOf(board).length > 1 ? `Round ${roundOfDesign(board, design)}` : null;
  // A phone's design keeps a phone's width on a larger screen.
  const wide = screen === "phone" && width > 500 ? 393 : width;
  return (
    <Modal visible={visible} transparent animationType="fade" statusBarTranslucent supportedOrientations={["portrait", "landscape"]} onRequestClose={close} onDismiss={onClose}>
      <GestureHandlerRootView style={s.fill}>
        <SafeAreaView edges={["top", "left", "right"]} accessibilityViewIsModal onAccessibilityEscape={close} style={s.screen}>
          <GestureDetector gesture={pull}>
            <View style={s.bar}>
              <View accessible accessibilityRole="header" style={s.words}>
                <Text style={s.name} numberOfLines={1} maxFontSizeMultiplier={ROW_TEXT}>{name}</Text>
                {round ? <Text style={s.round} maxFontSizeMultiplier={ROW_TEXT}>{round}</Text> : null}
              </View>
              {all.length > 1 ? <Press icon={ChevronLeft} label="Previous design" onPress={() => turn(-1)} /> : null}
              {all.length > 1 ? <Press icon={ChevronRight} label="Next design" onPress={() => turn(1)} /> : null}
              <Press icon={X} label="Close" onPress={close} />
            </View>
          </GestureDetector>
          {/* iOS brings its fields up over the keyboard itself: the page scrolls. */}
          <Reveal value={undefined}>
            <View style={[s.page, { width: wide }]}>
              {/* Not shown as it closes: the place it came from has its page back while this fades. */}
              {design ? <LiveDesign key={design.name} width={wide} zoom={1} id={designKey(mac, id, board?.id ?? 0, design.name, roundOfDesign(board, design))} design={design} shown={visible} page={page} onSide={() => undefined} onPull={close} /> : null}
            </View>
          </Reveal>
        </SafeAreaView>
      </GestureHandlerRootView>
    </Modal>
  );
}

const s = StyleSheet.create({
  fill: { flex: 1 },
  screen: { flex: 1, backgroundColor: color.card },
  bar: { height: touch, flexDirection: "row", alignItems: "center", paddingLeft: space(4), paddingRight: space(1), borderBottomWidth: 1, borderColor: color.divider },
  words: { flex: 1, flexDirection: "row", alignItems: "center", gap: space(2) },
  name: { ...text.label, fontWeight: fontWeight.medium, color: color.foreground, flexShrink: 1 },
  round: { ...text.label, color: color.mutedForeground },
  press: { width: touch, height: touch, alignItems: "center", justifyContent: "center", borderRadius: touch / 2 },
  pressed: { backgroundColor: color.fill },
  page: { flex: 1, maxWidth: "100%", alignSelf: "center", overflow: "hidden", backgroundColor: color.background },
});
