import type { ReactNode } from "react";
import { KeyboardAvoidingView, Linking, ScrollView, StyleSheet, Text, View } from "react-native";
import Link from "../modules/link";
import { DialogButton } from "./Button";
import { type Problem } from "./pair/pair";
import { color, space, text } from "./theme";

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
    body: `Check that your computer is on with Brigadier open. On the same Wi-Fi, Brigadier needs the local network (Settings › Brigadier); away from it, your computer needs Away from home on (Settings › Connections).`,
  },
  noOffer: {
    title: `No computer is waiting for a code`,
    body: `On your computer, open Brigadier › Settings › Connections, where the code shows. The first time, be on the same Wi-Fi as your computer.`,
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
  badQr: { title: "That isn't a Brigadier code", body: `Scan the code in Brigadier › Settings › Connections on your computer.` },
};

/**
 * A pairing step as the whole screen: the desktop's Add dialog (settings/connections.tsx) without its card, as the
 * screen is the dialog: an icon, its Head, what the step shows, then its buttons, centred and 20 apart (gap-5 p-6
 * text-center). A field in it stays above the keyboard; at a Larger Text size it scrolls, clear of the status bar, and its
 * buttons wrap.
 */
export function Screen({ icon, title, line, children, actions }: { icon?: ReactNode; title: string; line?: string; children?: ReactNode; /** The dialog's buttons, secondary first. */ actions?: ReactNode }) {
  return (
    <KeyboardAvoidingView behavior="padding" style={st.fill}>
      <ScrollView contentContainerStyle={st.page} contentInsetAdjustmentBehavior="automatic" keyboardShouldPersistTaps="handled">
        {icon ? <View style={st.icon}>{icon}</View> : null}
        <View style={st.head}>
          <Text accessibilityRole="header" style={st.title}>{title}</Text>
          {line ? <Text style={st.line}>{line}</Text> : null}
        </View>
        {children}
        {actions ? <View style={st.actions}>{actions}</View> : null}
      </ScrollView>
    </KeyboardAvoidingView>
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

/** A whole-screen message with one way on. */
export function Notice({ icon, title, body, action, onPress }: { icon?: ReactNode; title: string; body: string; action: string; onPress: () => void }) {
  return <Screen icon={icon} title={title} line={body} actions={<DialogButton title={action} onPress={onPress} />} />;
}

export const st = StyleSheet.create({
  fill: { flex: 1, backgroundColor: color.background },
  page: { flexGrow: 1, justifyContent: "center", gap: space(5), padding: space(6), backgroundColor: color.background },
  icon: { alignSelf: "center" },
  // Head as iOS's own setup screens [D4]: a 28 pt bold title over 17 pt grey words, 8 apart.
  head: { gap: space(2) },
  title: { fontSize: 28, lineHeight: 34, fontWeight: "700", color: color.foreground, textAlign: "center" },
  line: { fontSize: 17, lineHeight: 22, color: color.mutedForeground, textAlign: "center" },
  // A warning over what the step shows (text-label text-warning).
  warning: { ...text.label, color: color.warning, textAlign: "center" },
  // Faint, at the Enter code link's text-xs, side by side.
  legal: { flexDirection: "row", justifyContent: "center", gap: space(4) },
  // Full-width capsules stacked, the main one (given last) on top, as iOS's setup screens have them.
  actions: { flexDirection: "column-reverse", alignSelf: "stretch", gap: space(3) },
});
