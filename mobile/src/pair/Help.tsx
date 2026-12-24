import { useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { REACH_WORDS } from "../../../app/shared/away";
import { ChevronDown, ChevronLeft, Desktop, Globe, Phone, type IconProps } from "../../../app/ui/src/icons";
import { Camera, Lock } from "../../../app/ui/src/icons/browser";
import { Moon } from "../../../app/ui/src/icons/composer";
import { Card, TopFade } from "../kit";
import { color, space } from "../theme";
import { Art, Bar, BAR, Round, useEdges } from "./art";
import { st } from "./Connect";

type Line = { Icon: (props: IconProps) => React.JSX.Element; title: string; line: string };

const KNOW: Line[] = [
  { Icon: Desktop, title: "Need Brigadier on your computer?", line: "Brigadier for iPhone is the remote for the desktop app. Get it free at brigadier.sh (Mac, Windows and Linux)." },
  { Icon: Desktop, title: "More than one computer", line: "Add each from the drawer › Add a computer. All of them stay connected at once." },
  { Icon: Moon, title: "Keep it awake", line: "Your computer stays awake while plugged in, so your agents keep working and your phone can reach it." },
  { Icon: Lock, title: "Private", line: "End to end encrypted, with a key only this iPhone holds." },
];

const OFF: Line[] = [
  { Icon: Globe, title: "It can’t find my computer", line: "Open Brigadier on your computer, and be on the same Wi-Fi the first time. Then allow Local Network for Brigadier in iOS Settings › Privacy & Security." },
  { Icon: Camera, title: "The camera won’t scan", line: `Allow the camera for Brigadier in iOS Settings, or tap Enter code instead. ${REACH_WORDS.codeWhere}` },
  { Icon: Phone, title: "It says the code has expired", line: "Your computer shows a new code by itself every few minutes. Scan the one it shows now." },
  { Icon: Globe, title: "It doesn’t connect away from home", line: "On your computer, open Extensions › Phone Connections and turn on Away from home: Brigadier’s relay, or Tailscale on both." },
];

/** What to know about pairing, and what to check when it doesn't work, as the desktop's Connections has them [D105]. */
export function Help({ onBack }: { onBack: () => void }) {
  const { top, bottom } = useEdges();
  const [open, setOpen] = useState<string | null>(null);
  return (
    <View style={st.fill}>
      <Bar left={<Round Icon={ChevronLeft} label="Back" onPress={onBack} />} title="Connect your computer" />
      <ScrollView contentContainerStyle={[st.page, { paddingTop: top + BAR + space(4), paddingBottom: bottom + space(4), gap: space(2) }]}>
        <View style={h.hero}>
          <Art />
          <Text style={[st.line, h.heroLine]}>Pair once, and Brigadier finds your computer by itself after that.</Text>
        </View>
        <Text style={st.section}>Good to know</Text>
        <Card inset={52}>
          {KNOW.map(({ Icon, title, line }) => (
            <View key={title} style={h.row}>
              <Icon width={20} height={20} color={color.foreground} />
              <View style={{ flex: 1 }}>
                <Text style={h.title}>{title}</Text>
                <Text style={h.line}>{line}</Text>
              </View>
            </View>
          ))}
        </Card>
        <Text style={[st.section, { marginTop: space(4) }]}>If something’s off</Text>
        <Card inset={52}>
          {OFF.map(({ Icon, title, line }) => (
            <Pressable key={title} accessibilityRole="button" accessibilityState={{ expanded: open === title }} onPress={() => setOpen(open === title ? null : title)} style={h.row}>
              <Icon width={20} height={20} color={color.foreground} />
              <View style={{ flex: 1 }}>
                <Text style={h.title}>{title}</Text>
                {open === title ? <Text style={h.line}>{line}</Text> : null}
              </View>
              <View style={{ transform: [{ rotate: open === title ? "180deg" : "0deg" }] }}>
                <ChevronDown width={14} height={14} color={color.faintForeground} />
              </View>
            </Pressable>
          ))}
        </Card>
      </ScrollView>
      {/* The rows fade under the bar, as the thread's do. */}
      <TopFade top={top} head={top + BAR + space(2)} />
    </View>
  );
}

const h = StyleSheet.create({
  hero: { borderRadius: 26, backgroundColor: color.card, paddingHorizontal: 18, paddingTop: 22, paddingBottom: 18, alignItems: "center", marginBottom: space(4) },
  heroLine: { fontSize: 15, lineHeight: 20, marginTop: 12, marginBottom: 0 },
  row: { flexDirection: "row", alignItems: "flex-start", gap: 12, paddingHorizontal: 16, paddingVertical: 13 },
  title: { fontSize: 16, lineHeight: 21, color: color.foreground },
  line: { fontSize: 14, lineHeight: 19, color: color.mutedForeground, marginTop: 2 },
});
