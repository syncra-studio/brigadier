// Settings › Brigadier Unlimited: what Apple sells, at Apple's own price, and once bought how each computer stands.
import { useEffect, useState, useSyncExternalStore } from "react";
import { Linking, Pressable, StyleSheet, Text, View } from "react-native";
import { REACH_WORDS } from "../../../app/shared/away";
import { CheckCircle, Link } from "../../../app/ui/src/icons";
import LinkModule from "../../modules/link";
import { BrigadierMark } from "../BrandMark";
import Purchase, { type Product } from "../../modules/purchase";
import { DialogButton } from "../Button";
import { haptic } from "../haptics";
import { Live } from "../kit";
import { Legal } from "../pair/Connect";
import { claim, paidLine, type Place, plan, refresh } from "../plan";
import { color, fontWeight, space, text, tracking } from "../theme";
import { ErrorLine } from "../thread/rows/parts";
import { Chevron, Page, Row, Section, st } from "./parts";

const standing = (place: Place | undefined) =>
  place === undefined ? "Connecting to the relay…"
  : place === "failed" ? "The relay didn't answer."
  : place === "off" ? "Not on the relay. To use it away from home, turn that on in Brigadier on this computer."
  : place.state === "on" ? "Unlimited"
  : place.state === "full" ? `All ${place.of} places are taken. Forget a computer to free its place.`
  : "The relay says this subscription has ended.";

// The simulator's App Store sells nothing: `-screen unlimited` shows a made-up price.
const SAMPLE: Product = { price: "$5.99", period: "month" };

export function Unlimited({ computers }: { computers: Record<string, string> }) {
  const { receipt, places } = useSyncExternalStore(plan.subscribe, plan.get);
  // Null: the App Store didn't answer.
  const [product, setProduct] = useState<Product | null | undefined>(undefined);
  const [busy, setBusy] = useState<"buy" | "restore" | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const ask = () => (setProduct(undefined), void (LinkModule.screen === "unlimited" ? Promise.resolve(SAMPLE) : Purchase.product()).then(setProduct, () => setProduct(null)));
  useEffect(() => (ask(), void refresh().catch(() => plan.set({ ...plan.get(), receipt: null }))), []);
  const doing = (what: "buy" | "restore", go: () => Promise<string | null>) => {
    setBusy(what);
    setSaid(null);
    void go().catch((e: Error) => (/cancel/i.test(e.message) ? null : e.message)).then((words) => (setSaid(words), setBusy(null)));
  };
  const buy = () => doing("buy", async () => {
    const answer = await Purchase.buy();
    if (answer === "pending") return "Waiting for someone to approve it. It starts by itself once they do.";
    if (answer === "cancelled") return null;
    haptic.success();
    return void refresh(), null;
  });
  const restore = () => doing("restore", async () => {
    await Purchase.restore();
    await refresh();
    return plan.get().receipt ? null : "This Apple account has no running subscription.";
  });
  if (receipt) return (
    <Page
      title={REACH_WORDS.unlimited}
      hero={{ art: <Link width={44} height={44} color={color.foreground} />, live: <Live center tone="ready" words={paidLine(receipt)} /> }}
      line="Your computers stay within reach away from home, with no monthly limit on Brigadier's relay."
      foot={
        <>
          <Section>
            <Pressable accessibilityRole="link" onPress={() => void Linking.openURL("https://apps.apple.com/account/subscriptions")} style={({ pressed }) => pressed && st.pressed}>
              <Row label="Manage or cancel" line="In your Apple account."><Chevron /></Row>
            </Pressable>
          </Section>
          <Legal />
        </>
      }
    >
      <Section title="Your computers">
        {Object.entries(computers).map(([pk, name]) => (
          <Row key={pk} label={name} line={standing(places[pk])}>
            {places[pk] === "failed" ? <DialogButton title="Try again" variant="soft" size="sm" onPress={() => void claim(pk)} /> : null}
          </Row>
        ))}
      </Section>
    </Page>
  );
  const failed = receipt === null && product === null;
  const price = product ? <View style={{ alignItems: "center" }}><Text style={o.price}>{product.price}<Text style={o.per}>{` / ${product.period}`}</Text></Text></View> : null;
  return (
    <Page
      title={REACH_WORDS.unlimited}
      foot={
        <>
          {failed ? <DialogButton title="Try again" variant="soft" size="lg" onPress={ask} /> : <>{price}<DialogButton title="Subscribe" size="lg" busy={busy === "buy" || !product || receipt === undefined} disabled={busy !== null} onPress={buy} /></>}
          <Text style={o.note}>{failed ? "Couldn't reach the App Store. Check your connection and try again." : "Renews monthly. Cancel anytime in your Apple account."}</Text>
          <View style={{ alignItems: "center" }}><ErrorLine error={said} xs /></View>
          <View style={o.small}>
            <DialogButton title="Restore purchases" variant="link-blue" size="inline" busy={busy === "restore"} disabled={busy !== null} onPress={restore} />
            <Legal />
          </View>
        </>
      }
    >
      <View style={o.top}>
        <BrigadierMark size={72} spectrum />
        <Text accessibilityRole="header" style={o.headline}>Never get cut off away from home</Text>
        <Text style={o.sub}>Brigadier's relay keeps your computers within reach, however much you use it.</Text>
      </View>
      <View style={o.ticks}>
        {BENEFITS.map(([label, line]) => (
          <View key={label} style={o.tick}>
            <CheckCircle width={22} height={22} color={color.success} />
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={st.rowTitle}>{label}</Text>
              <Text style={st.rowLine}>{line}</Text>
            </View>
          </View>
        ))}
      </View>
    </Page>
  );
}

const BENEFITS = [
  ["No monthly limit", "The relay never pauses your computers."],
  ["Up to 3 computers", "The ones paired with this iPhone."],
  ["Wi-Fi and Tailscale stay free", "They never had a limit."],
] as const;

const o = StyleSheet.create({
  top: { alignItems: "center", gap: space(3), paddingHorizontal: space(2) },
  headline: { ...text.hero, fontWeight: "700", letterSpacing: tracking.hero * text.hero.fontSize, color: color.foreground, textAlign: "center" },
  sub: { fontSize: 17, lineHeight: 23, color: color.mutedForeground, textAlign: "center" },
  ticks: { gap: space(4), paddingHorizontal: space(2) },
  tick: { flexDirection: "row", gap: space(3), alignItems: "flex-start" },
  price: { fontSize: 34, lineHeight: 40, fontWeight: "700", color: color.foreground, fontVariant: ["tabular-nums"] },
  per: { fontSize: 17, fontWeight: fontWeight.normal, color: color.mutedForeground },
  note: { fontSize: 13, lineHeight: 18, color: color.mutedForeground, textAlign: "center", paddingHorizontal: space(4) },
  small: { alignItems: "center", gap: space(3) },
});
