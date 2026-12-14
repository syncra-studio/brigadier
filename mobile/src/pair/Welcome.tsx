import { Pressable, ScrollView, Share, StyleSheet, Text, View } from "react-native";
import { ArrowUpRight, Desktop } from "../../../app/ui/src/icons";
import { CopyButton, DialogButton } from "../Button";
import { haptic } from "../haptics";
import { Card, TopFade } from "../kit";
import { color, mono, space } from "../theme";
import { Art, Bar, BAR, Round, useEdges } from "./art";
import { Legal, st } from "./Connect";

/** First-run introduction tying the iPhone app to Brigadier on desktop before pairing. */
export function Welcome({ onContinue, onHelp }: { onContinue: () => void; onHelp: () => void }) {
  const { top, bottom } = useEdges();
  const share = () => (haptic.light(), void Share.share({ url: "https://brigadier.sh", message: "Get Brigadier for desktop: https://brigadier.sh" }));
  return (
    <View style={st.fill}>
      <Bar right={<Round label="Help" onPress={onHelp} />} />
      <ScrollView contentContainerStyle={[st.page, { paddingTop: top + BAR + space(6) }]}>
        <View style={st.art}><Art mode="remote" /></View>
        <Text accessibilityRole="header" style={st.title}>Brigadier for iPhone</Text>
        <Text style={st.line}>The remote for Brigadier on your computer. Follow agents, answer prompts and review changes from anywhere.</Text>
        <View style={{ gap: space(2) }}>
          <Text style={st.section}>First, get Brigadier on your computer</Text>
          <Card inset={52}>
            <View style={w.row}>
              <Desktop width={20} height={20} color={color.foreground} />
              <View style={{ flex: 1 }}>
                <Text selectable style={w.url}>brigadier.sh</Text>
                <Text style={st.small}>Type this on your computer (Mac, Windows and Linux)</Text>
              </View>
              <CopyButton text="https://brigadier.sh" copied="Link copied" size="code" />
            </View>
            <Pressable accessibilityRole="button" onPress={share} style={({ pressed }) => [w.row, pressed && { backgroundColor: color.fill }]}>
              <ArrowUpRight width={20} height={20} color={color.link} />
              <View style={{ flex: 1 }}>
                <Text style={w.share}>Send link to your computer</Text>
                <Text style={st.small}>AirDrop, message or email yourself the download link</Text>
              </View>
            </Pressable>
          </Card>
        </View>
      </ScrollView>
      <TopFade top={top} head={top + BAR + space(2)} />
      <View style={[st.foot, { paddingBottom: bottom }]}>
        <DialogButton title="Continue to pairing" size="lg" onPress={onContinue} />
        <Legal />
      </View>
    </View>
  );
}

const w = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: space(3), paddingHorizontal: space(4), paddingVertical: 13 },
  url: { fontFamily: mono, fontSize: 16, fontWeight: "600", color: color.foreground },
  share: { fontSize: 16, fontWeight: "500", color: color.link },
});
