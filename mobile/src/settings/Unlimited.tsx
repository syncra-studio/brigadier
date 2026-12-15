// Settings › Brigadier Unlimited: what Apple sells, at Apple's own price, and once bought how each computer stands.
import { useEffect, useState, useSyncExternalStore } from "react";
import { Linking, Pressable, Text, View } from "react-native";
import { REACH_WORDS } from "../../../app/shared/away";
import { Link } from "../../../app/ui/src/icons";
import Purchase, { type Product } from "../../modules/purchase";
import { DialogButton } from "../Button";
import { haptic } from "../haptics";
import { Live } from "../kit";
import { Legal } from "../pair/Connect";
import { claim, paidLine, type Place, plan, refresh } from "../plan";
import { color } from "../theme";
import { ErrorLine } from "../thread/rows/parts";
import { Chevron, Page, Row, Section, st } from "./parts";

const standing = (place: Place | undefined) =>
  place === undefined ? "Connecting to the relay…"
  : place === "failed" ? "The relay didn't answer."
  : place === "off" ? "Not on the relay. To use it away from home, turn that on in Brigadier on this computer."
  : place.state === "on" ? "Unlimited"
  : place.state === "full" ? `All ${place.of} places are taken. Forget a computer to free its place.`
  : "The relay says this subscription has ended.";

export function Unlimited({ computers }: { computers: Record<string, string> }) {
  const { receipt, places } = useSyncExternalStore(plan.subscribe, plan.get);
  // Null: the App Store didn't answer.
  const [product, setProduct] = useState<Product | null | undefined>(undefined);
  const [busy, setBusy] = useState<"buy" | "restore" | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const ask = () => (setProduct(undefined), void Purchase.product().then(setProduct, () => setProduct(null)));
  useEffect(() => (ask(), void refresh().catch(() => plan.set({ ...plan.get(), receipt: null }))), []);
  const doing = (what: "buy" | "restore", go: () => Promise<string | null>) => {
    setBusy(what);
    setSaid(null);
    void go().catch((e: Error) => e.message).then((words) => (setSaid(words), setBusy(null)));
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
  return (
    <Page
      title={REACH_WORDS.unlimited}
      hero={{ art: <Link width={44} height={44} color={color.foreground} />, live: receipt ? <Live center tone="ready" words={paidLine(receipt)} /> : undefined }}
      line="Your computers stay within reach away from home, with no monthly limit on Brigadier's relay."
      foot={
        <>
          {receipt ? (
            <Section>
              <Pressable accessibilityRole="link" onPress={() => void Linking.openURL("https://apps.apple.com/account/subscriptions")} style={({ pressed }) => pressed && st.pressed}>
                <Row label="Manage or cancel" line="In your Apple account."><Chevron /></Row>
              </Pressable>
            </Section>
          ) : (
            <>
              {receipt === null && product === null ? (
                <DialogButton title="The App Store didn't answer. Try again" variant="soft" size="lg" onPress={ask} />
              ) : (
                <>
                  <DialogButton title={product ? `Subscribe for ${product.price} a ${product.period}` : "Subscribe"} size="lg" busy={busy === "buy" || !product || receipt === undefined} disabled={busy !== null} onPress={buy} />
                  <Text style={[st.footer, { textAlign: "center" }]}>Renews every month until you cancel in your Apple account.</Text>
                </>
              )}
              <View style={{ alignItems: "center" }}><ErrorLine error={said} xs /></View>
              <DialogButton title="Restore purchases" variant="ghost" busy={busy === "restore"} disabled={busy !== null} onPress={restore} />
            </>
          )}
          <Legal />
        </>
      }
    >
      {receipt ? (
        <Section title="Your computers">
          {Object.entries(computers).map(([pk, name]) => (
            <Row key={pk} label={name} line={standing(places[pk])}>
              {places[pk] === "failed" ? <DialogButton title="Try again" variant="soft" size="sm" onPress={() => void claim(pk)} /> : null}
            </Row>
          ))}
        </Section>
      ) : (
        <Section title="What you get">
          <Row label="No monthly limit" line="The relay doesn't pause your computers, however much you use it." />
          <Row label="Up to 3 computers" line="The ones paired with this iPhone." />
          <Row label="Wi-Fi and Tailscale stay free" line="They never had a limit." />
        </Section>
      )}
    </Page>
  );
}
