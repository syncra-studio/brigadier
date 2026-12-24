// What the drawer's computer rows say, as the desktop's Settings › Connections does (settings/connections.tsx,
// connections-device.tsx): each one's name (two of one name numbered), how it stands, and the relay's use while on
// it. The page that listed them is gone: the drawer is where computers are managed [phone-polish D29, D39].
import { useSyncExternalStore } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { current, mb, nearly, pausedLine, REACH_WORDS, used } from "../../../app/shared/away";
import { store } from "../../../app/shared/store";
import { CONNECTION_WORDS, sentAt } from "../../../app/shared/words";
import { askText } from "../ask";
import type { Mac } from "../../modules/link";
import { macNow, way, ways } from "../link";
import { haptic } from "../haptics";
import { Card } from "../kit";
import { Chevron, Row, st as page } from "../settings/parts";
import { PROBLEMS } from "../Notice";
import type { Problem } from "../pair/pair";
import { color } from "../theme";

/**
 * `seen`: the relay says the Mac is offline, and when it was last there (unix s, 0 if never). `paused`: the relay
 * carries none of its streams until then (0: no date).
 */
export type Status = "connecting" | "connected" | Problem | "cancelled" | { seen: number } | { paused: number };

const said = (s: Status, name: string) =>
  typeof s === "object" ? ("paused" in s ? pausedLine(s.paused, name) : s.seen ? `Offline · last online ${sentAt(s.seen * 1000)}` : "Offline")
  : s === "connected" ? CONNECTION_WORDS.ready : s === "connecting" ? CONNECTION_WORDS.connecting : s === "cancelled" ? "Not connected" : PROBLEMS[s].title;

/**
 * Each computer's name as the phone shows it: two of one name (two Macs called "MacBook Pro" is real life) get "2", "3"
 * after it in the order they were paired, the same in the drawer, the title and here [phone-polish D29].
 */
export function namesOf(list: { pk: string; name: string }[]): Record<string, string> {
  const own = renamed.get();
  list = list.map((each) => ({ pk: each.pk, name: own[each.pk] ?? each.name }));
  const seen: Record<string, number> = {};
  const total = (name: string) => list.filter((each) => each.name === name).length;
  return Object.fromEntries(list.map((each) => [each.pk, total(each.name) > 1 ? `${each.name} ${(seen[each.name] = (seen[each.name] ?? 0) + 1)}` : each.name]));
}

/** The phone's own names for its computers, by key, kept across launches; the computer's own stays as it is [D23]. */
const renamed = store<Record<string, string>>(JSON.parse(localStorage.getItem("computer-names") ?? "{}"));

/** `namesOf`, drawn again when one is renamed. */
export const useNames = (list: { pk: string; name: string }[]) => (useSyncExternalStore(renamed.subscribe, renamed.get), namesOf(list));

/** Asks for a new name for computer `pk`; an empty one goes back to the computer's own. */
export function renameComputer(pk: string, shown: string) {
  void askText("Rename computer", shown, { message: "Only this iPhone uses this name.", confirm: "Rename" }).then((typed) => {
    if (typed === null) return;
    const { [pk]: _, ...next } = renamed.get();
    if (typed.trim()) next[pk] = typed.trim();
    localStorage.setItem("computer-names", JSON.stringify(next));
    renamed.set(next);
  });
}

/** How a paired computer stands, in one line: Connected · Wi-Fi, Connecting…, Offline · last online …, or what went wrong. */
export function useStanding() {
  const routes = useSyncExternalStore(ways.subscribe, ways.get);
  return (s: Status, mac: Mac) => (s === "connected" && routes[mac.pk]?.via ? `${CONNECTION_WORDS.ready} · ${REACH_WORDS.routeNames[routes[mac.pk].via!]}` : said(s, renamed.get()[mac.pk] ?? mac.name));
}

/**
 * The relay use of the computer in front, only while it is on the relay; changed only on the computer [D11, D18]. What
 * lifts its limit is under it, and there on its own while the relay has a computer paused.
 */
export function RelayUse({ macs, status, onUnlimited }: { macs: Mac[]; status: Record<string, Status>; onUnlimited: () => void }) {
  const { via, usage: last } = useSyncExternalStore(way.subscribe, way.get);
  const on = macs.find((mac) => mac.pk === macNow() && status[mac.pk] === "connected");
  const usage = on && via === "relay" && last ? current(last) : null;
  const share = usage?.ceiling ? Math.min(100, (usage.used / usage.ceiling) * 100) : 0;
  const stopped = macs.some((mac) => typeof status[mac.pk] === "object" && "paused" in (status[mac.pk] as object));
  const limited = usage !== null && (usage.ceiling > 0 || usage.paused !== null);
  if (!usage && !stopped) return null;
  return (
    <View style={st.section}>
      <Text accessibilityRole="header" style={st.sectionTitle}>{REACH_WORDS.relayUse}</Text>
      <Card>
        {usage && on ? <View style={[st.row, st.info]}>
          <Text style={[st.rowLine, st.grow, (usage.paused !== null || nearly(usage)) && st.warning]}>{usage.paused !== null ? pausedLine(usage.paused === "budget" ? 0 : usage.until, on.name) : usage.ceiling > 0 && !usage.paid ? `${mb(usage.used)} of ${mb(usage.ceiling)} MB` : used(usage)}</Text>
          {usage.ceiling > 0 && (
            <View accessibilityLabel="Used this month" accessibilityValue={{ min: 0, max: 100, now: Math.round(share) }} style={st.bar}>
              <View style={[st.fill, { width: `${share}%` }, (usage.paused !== null || share >= 80) && st.fillWarning]} />
            </View>
          )}
        </View> : null}
        {limited || stopped ? (
          <Pressable accessibilityRole="button" onPress={() => (haptic.soft(), onUnlimited())} style={({ pressed }) => pressed && page.pressed}>
            <Row label={`Get ${REACH_WORDS.unlimited}`}><Chevron /></Row>
          </Pressable>
        ) : null}
      </Card>
    </View>
  );
}

const st = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center" },
  rowLine: { fontSize: 15, color: color.mutedForeground },
  warning: { color: color.warning },
  grow: { flexGrow: 1, flexShrink: 1 },
  // A row that only tells: 16 in, at least 44 tall.
  info: { gap: 12, minHeight: 44, paddingHorizontal: 16, paddingVertical: 10 },
  // iOS's grouped section: a grey 13 pt heading over its card, a grey 13 pt footer under it.
  section: { gap: 8 },
  sectionTitle: { fontSize: 13, color: color.mutedForeground, paddingHorizontal: 16, textTransform: "uppercase" },
  bar: { width: 96, height: 6, borderRadius: 3, backgroundColor: color.divider, overflow: "hidden" },
  fill: { height: "100%", backgroundColor: color.foreground },
  fillWarning: { backgroundColor: color.warning },
});
