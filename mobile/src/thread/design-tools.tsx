// What stands over a mockup design, on the canvas and as it's played: its buttons, and the capsules they are in.
import { type ComponentType, type ReactNode, useEffect, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { buildOf } from "../../../app/shared/board";
import { type Board, type BoardDesign, designOf, isDraft } from "../../../app/shared/mockup";
import { hasLook, type RoundDesign } from "../../../app/shared/rounds";
import { Check, Copy, type IconProps } from "../../../app/ui/src/icons";
import { DialogButton } from "../Button";
import { haptic } from "../haptics";
import { accessibilityLabel, Host, Menu, RNHostView } from "../menu";
import { color, opacity, radius, shadow, space, touch } from "../theme";
import { act, useConnected } from "./design";
import { copyImage, imageUri, Viewer } from "./Image";
import { pictureOf } from "./LiveDesign";
import { useThreadSession } from "./session-context";

/** Whether there's a page or picture of it to play. */
export const canSee = ({ frame }: RoundDesign) => hasLook(frame) && !!(frame.url || frame.shot);

/** An icon a finger wide; `bare`: in a capsule with others. */
export function Tool({ icon: Icon, label, hint, on = false, disabled = false, bare, onPress }: { icon: ComponentType<IconProps>; label: string; hint?: string; on?: boolean; disabled?: boolean; bare?: boolean; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityHint={hint} accessibilityState={{ selected: on, disabled }} disabled={disabled} onPress={() => (haptic.light(), onPress())} style={({ pressed }) => [!bare && s.capsule, s.tool, on ? s.on : pressed && s.pressed, disabled && s.off]}>
      <Icon width={19} height={19} color={on ? color.background : color.foreground} />
    </Pressable>
  );
}

/** iOS's own menu, opened by a press anywhere on `children`. `label`: what VoiceOver says. */
export function PullDown({ label, items, children }: { label: string; items: ReactNode; children: ReactNode }) {
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  return (
    <View style={s.pull} onLayout={({ nativeEvent: { layout } }) => setSize({ width: layout.width, height: layout.height })}>
      <View pointerEvents="none" accessibilityElementsHidden>{children}</View>
      {size ? (
        <Host matchContents style={StyleSheet.absoluteFill}>
          <Menu modifiers={[accessibilityLabel(label)]} label={<RNHostView matchContents><View style={size} /></RNHostView>}>{items}</Menu>
        </Host>
      ) : null}
    </View>
  );
}

/** Copies a design's whole picture, without its comments: true once it's there. `session`: the one it's in. */
export async function copyDesign(design: BoardDesign, session: string) {
  const picture = pictureOf(design)!;
  return copyImage(await imageUri(picture.owner ?? session, picture.attachment, undefined, picture.rev));
}

export function CopyDesign({ design }: { design: BoardDesign }) {
  const { id } = useThreadSession();
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 3000);
    return () => clearTimeout(timer);
  }, [copied]);
  return <Tool bare icon={copied ? Check : Copy} label={copied ? "Copied" : "Copy as image"} disabled={!pictureOf(design)} onPress={() => void copyDesign(design, id).then(setCopied)} />;
}

/** Builds a design and stops that; once built, its picture opens. `quiet`: an older round's. `unseen`: another is still in sight. */
export function BuildButton({ board, design: { frame: own, is }, quiet, unseen }: { board: Board; design: RoundDesign; quiet?: boolean; unseen?: boolean }) {
  const { id, mac } = useThreadSession();
  const connected = useConnected();
  const [asked, setAsked] = useState(false);
  const [open, setOpen] = useState(false);
  const { says, frame } = buildOf(board, designOf(own));
  const works = says === "Building" || says === "Waiting";
  const picture = says === "Built" && frame ? pictureOf(frame) : null;
  const busy = board.agents.some(({ state }) => state === "working" || state === "waiting") && is !== "building" && is !== "built";
  const press = () => {
    haptic.medium();
    if (picture) return setOpen(true);
    setAsked(true);
    void act(mac, id, { verb: works ? "stop" : "build", frame: works && frame ? frame.id : own.id }).finally(() => setAsked(false));
  };
  return (
    <>
      <DialogButton title={works ? "Stop" : says} size="sm" silent variant={works || quiet || says === "Built" ? "soft" : "default"} Icon={says === "Built" ? Check : undefined} disabled={unseen || !connected || isDraft(board, own.id) || busy || asked || (says === "Built" && !picture)} busy={asked} onPress={press} />
      {open && picture ? <Viewer images={[picture]} index={0} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

const s = StyleSheet.create({
  capsule: { borderRadius: radius.capsule, borderWidth: 1, borderColor: color.border, backgroundColor: color.card, boxShadow: shadow.raised },
  tool: { width: touch, height: touch, borderRadius: radius.capsule, alignItems: "center", justifyContent: "center" },
  on: { backgroundColor: color.foreground },
  pressed: { backgroundColor: color.fill },
  off: { opacity: opacity.disabled },
  pull: { flexShrink: 1 },
});
/** The surface of what floats over the designs. */
export const capsule = s.capsule;

/** How far the canvas's bars stand from the screen's top and bottom: the same with no status bar over them, as sideways. */
export function edges({ top, bottom }: { top: number; bottom: number }) {
  const foot = Math.max(bottom, space(3));
  return { head: top ? top + space(1) : foot, foot };
}
