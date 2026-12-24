// What a reply's blocks share: cut to their top when tall, with one button, their full view, which holds the rest that
// can be done with them.
import { type ReactNode, useState } from "react";
import { type LayoutChangeEvent, StyleSheet, View } from "react-native";
import { DRAW_WORDS as D } from "../../../app/shared/draw";
import { Expand } from "../../../app/ui/src/icons";
import { DialogButton } from "../Button";
import { Sheet } from "../sheets/Sheet";
import { color, space } from "../theme";

/** A block's Full view button, as a drawing's. */
export const FullButton = ({ onPress }: { onPress: () => void }) => <DialogButton title={D.large} variant="ghost" size="sm" Icon={Expand} onPress={onPress} />;

/** A full view: its `tools`, each a finger wide and 8 apart, over the whole block. */
export const Full = ({ title, tools, onClose, children }: { title: string; tools?: ReactNode; onClose: () => void; children: ReactNode }) => (
  <Sheet title={title} onClose={onClose}>
    {tools ? <View style={st.tools}>{tools}</View> : null}
    {children}
  </Sheet>
);

/** The most a block's content takes in the chat. */
export const HIGH = space(60);

/** What's in it down to `HIGH`, its end faded when there is more; `foot` is told so too, `tall` before it's measured. */
export function Cut({ tall = false, foot, children }: { tall?: boolean; foot: (cut: boolean) => ReactNode; children: ReactNode }) {
  const [cut, setCut] = useState(tall);
  return (
    <View>
      <View style={st.cut}>
        <View onLayout={({ nativeEvent }: LayoutChangeEvent) => setCut(nativeEvent.layout.height > HIGH)}>{children}</View>
        {cut ? <View pointerEvents="none" style={st.fade} /> : null}
      </View>
      {foot(cut)}
    </View>
  );
}

const st = StyleSheet.create({
  tools: { flexDirection: "row", justifyContent: "flex-end", gap: space(2) },
  cut: { maxHeight: HIGH, overflow: "hidden" },
  fade: { position: "absolute", left: 0, right: 0, bottom: 0, height: space(11.5), experimental_backgroundImage: `linear-gradient(to top, ${color.background}, transparent)` },
});
