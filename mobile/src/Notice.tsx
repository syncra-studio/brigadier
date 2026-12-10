import { ScrollView, Text, View } from "react-native";
import { Warning } from "../../app/ui/src/icons";
import Link from "../modules/link";
import { DialogButton } from "./Button";
import { BAR, useEdges } from "./pair/art";
import { st } from "./pair/Connect";
import { type Problem } from "./pair/pair";
import { color, space } from "./theme";

/** What went wrong, saying "computer" whatever it runs [phone-polish D32]. */
export const PROBLEMS: Record<Problem, { title: string; body: string }> = {
  expired: { title: "This code can't be used", body: `It has expired or was already used. Your computer shows a new code by itself: scan that one.` },
  reused: {
    title: "Pairing stopped",
    body: `This code was used again, so your computer stopped pairing to keep it safe. It shows a new code by itself: scan that one.`,
  },
  denied: { title: `Your computer didn't allow this iPhone`, body: `If that was a mistake, scan the code on your computer again and click Allow there.` },
  unreachable: {
    title: `Can't reach your computer`,
    body: `Check that your computer is on with Brigadier open. On the same Wi-Fi, Brigadier needs the local network (Settings › Brigadier); away from it, your computer needs Away from home on (Settings › Capabilities › Phone Connections).`,
  },
  noOffer: {
    title: `No computer is waiting for a code`,
    body: `On your computer, open Brigadier › Settings › Capabilities › Phone Connections, where the code shows. The first time, be on the same Wi-Fi as your computer.`,
  },
  wrongCode: { title: "That code didn't match", body: `Check the 16 characters under the code on your computer and try again.` },
  notPaired: {
    title: `Your computer doesn't know this iPhone any more`,
    body: `Its access may have been revoked. Forget this computer and pair again.`,
  },
  localNetwork: {
    title: "Brigadier can't use the local network",
    body: "Allow it in Settings › Privacy & Security › Local Network, then try again.",
  },
  updatePhone: { title: "Update Brigadier on this iPhone", body: `Your computer runs a newer Brigadier than this app. ${Link.store === "TestFlight" ? "Install the latest build from TestFlight." : "Update it from the App Store."}` },
  updateMac: { title: `Update Brigadier on your computer`, body: `This app is newer than your computer's Brigadier. Update Brigadier on your computer, then try again.` },
  lost: { title: "The connection was lost", body: "Try again in a moment." },
  keychain: { title: `Can't read your saved computers`, body: "The iPhone's Keychain didn't answer. Try again; if it keeps happening, restart the iPhone." },
  badQr: { title: "That isn't a Brigadier code", body: `Scan the code in Brigadier › Settings › Capabilities › Phone Connections on your computer.` },
};

/** A whole-screen message with one way on, as pairing's first step has it: its mark up top, its title and words, the button at the foot. */
export function Notice({ title, body, action, onPress }: { title: string; body: string; action: string; onPress: () => void }) {
  const { top, bottom } = useEdges();
  return (
    <View style={st.fill}>
      <ScrollView contentContainerStyle={[st.page, { paddingTop: top + BAR + space(6) }]}>
        <View style={st.art}><Warning width={44} height={44} color={color.warning} /></View>
        <Text accessibilityRole="header" style={st.title}>{title}</Text>
        <Text style={st.line}>{body}</Text>
      </ScrollView>
      <View style={[st.foot, { paddingBottom: bottom }]}>
        <DialogButton title={action} size="lg" onPress={onPress} />
      </View>
    </View>
  );
}
