import { Linking, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { REACH_WORDS } from "../../../app/shared/away";
import { ChevronLeft, Desktop, X } from "../../../app/ui/src/icons";
import { Camera } from "../../../app/ui/src/icons/browser";
import { DialogButton } from "../Button";
import { Card, TopFade } from "../kit";
import { color, space } from "../theme";
import { Art, Bar, BAR, Round, useEdges } from "./art";

/** Pairing's first step, at first open or from the drawer's Add a computer (`onClose`): the code waits in the computer's Settings › Connections [D105 D111]. */
export function Connect({ onScan, onCode, onHelp, onClose, onBack, found, paused }: { onScan: () => void; onCode: () => void; onHelp: () => void; onClose?: () => void; onBack?: () => void; /** A computer on this Wi-Fi showing its code now. */ found?: string; /** A pairing card is over it: its white Scan code would shine through the glass [D185]. */ paused?: boolean }) {
  const { top, bottom } = useEdges();
  const steps = [
    "Open Brigadier on your computer.",
    // The code shows by itself only on a computer with no phone yet; after one, behind Add phone.
    `Go to Settings › Capabilities › Phone Connections. If you don’t see a code, click ${REACH_WORDS.add}.`,
    "Tap Scan code and point this iPhone at it.",
  ];
  return (
    <View style={st.fill}>
      <Bar
        left={onClose ? <Round Icon={X} label="Close" onPress={onClose} /> : onBack ? <Round Icon={ChevronLeft} label="Back" onPress={onBack} /> : null}
        title={onClose ? "Add a computer" : undefined}
        right={<Round label="Help" onPress={onHelp} />}
      />
      <ScrollView contentContainerStyle={[st.page, { paddingTop: top + BAR + space(6) }]}>
        {found ? (
          <Pressable accessibilityRole="button" onPress={onScan} style={st.found}>
            <Desktop width={24} height={24} color={color.foreground} />
            <View style={{ flex: 1 }}>
              <Text style={st.foundName}>{found}</Text>
              <Text style={st.small}>On this Wi-Fi, showing its code now</Text>
            </View>
            <View style={st.live} />
          </Pressable>
        ) : null}
        <View style={st.art}><Art /></View>
        <Text accessibilityRole="header" style={st.title}>Connect your computer</Text>
        <Text style={st.line}>Pair once with Brigadier on your computer, and your iPhone reconnects by itself after that.</Text>
        <View style={{ gap: space(2) }}>
          <Text style={st.section}>Here’s how</Text>
          <Card inset={50}>
            {steps.map((step, at) => (
              <View key={step} style={st.step}>
                <View style={st.n}><Text style={st.nText}>{at + 1}</Text></View>
                <Text style={st.stepText}>{step}</Text>
              </View>
            ))}
          </Card>
        </View>
      </ScrollView>
      {/* The rows fade under the bar, as the thread's do. */}
      <TopFade top={top} head={top + BAR + space(2)} />
      <View style={[st.foot, { paddingBottom: bottom, opacity: paused ? 0 : 1 }]}>
        <DialogButton title="Scan code" Icon={Camera} size="lg" onPress={onScan} />
        <DialogButton title="Enter code instead" variant="link-blue" size="lg" onPress={onCode} />
        <Legal />
      </View>
    </View>
  );
}

/** The site's Privacy policy and Terms, opened in Safari (App Review 5.1.1(i) asks for the first inside the app). */
export function Legal() {
  return (
    <View style={st.legal}>
      {[["Privacy policy", "https://brigadier.sh/privacy"], ["Terms", "https://brigadier.sh/terms"]].map(([words, url]) => (
        <DialogButton key={url} title={words!} variant="link-blue" size="inline" onPress={() => void Linking.openURL(url!)} />
      ))}
    </View>
  );
}

export const st = StyleSheet.create({
  fill: { flex: 1, backgroundColor: color.background },
  page: { paddingHorizontal: space(5), paddingBottom: space(6), gap: space(3) },
  art: { alignItems: "center", marginBottom: space(2) },
  // iOS's setup screens: a 34 pt bold title over 17 pt grey words.
  title: { fontSize: 34, lineHeight: 41, fontWeight: "700", color: color.foreground, textAlign: "center" },
  line: { fontSize: 17, lineHeight: 22, color: color.mutedForeground, textAlign: "center", marginBottom: space(4) },
  section: { fontSize: 15, fontWeight: "500", color: color.mutedForeground, marginHorizontal: space(1) },
  step: { flexDirection: "row", alignItems: "center", gap: space(3), paddingHorizontal: space(4), paddingVertical: 13 },
  n: { width: 22, height: 22, borderRadius: 11, backgroundColor: color.muted, alignItems: "center", justifyContent: "center" },
  nText: { fontSize: 13, fontWeight: "600", color: color.foreground },
  stepText: { flex: 1, fontSize: 15, lineHeight: 20, color: color.foreground },
  found: { flexDirection: "row", alignItems: "center", gap: space(3), padding: space(3), borderRadius: 20, backgroundColor: color.pickedRow, borderWidth: 1, borderColor: color.picked, marginBottom: space(2) },
  foundName: { fontSize: 15, fontWeight: "600", color: color.foreground },
  small: { fontSize: 13, color: color.mutedForeground },
  live: { width: 8, height: 8, borderRadius: 4, backgroundColor: color.success },
  // Faint, at the Enter code link's text-xs, side by side.
  legal: { flexDirection: "row", justifyContent: "center", gap: space(4) },
  foot: { paddingHorizontal: space(5), paddingTop: space(3), gap: space(1), backgroundColor: color.background },
});
