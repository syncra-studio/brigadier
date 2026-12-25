// The front computer's Usage and Keep awake, the line its drawer row grows by, live as the desktop sidebar foot's
// (sidebar/foot.tsx UsageMenu, KeepAwakeMenu) [phone-polish D38, D53, D120, D135]: Usage the tightest limit of the
// accounts in use with a bar and when it resets, tinted from 80%; Keep awake how it stands, its switch Off or While
// agents work, a tap choosing when. That computer's kept values show on the tap's frame; live ones fill in place.
import { pick } from "../ask";
import { useEffect, useState, useSyncExternalStore } from "react";
import { Alert, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { Switch } from "../kit";
import { countdown, type UsageEntry as Entry, usageEntries } from "../../../app/shared/accounts";
import { KEEP_AWAKE, type Settings } from "../../../app/shared/settings";
import { CANT_RUN } from "../../../app/shared/words";
import { BarChart, Lightbulb } from "../../../app/ui/src/icons";
import { signed } from "../act/act";
import { cached, keep } from "../cache";
import { forMac } from "../compose/state";
import { macNow } from "../link";
import { settingsAsk } from "../lists/Sessions";
import { refusal } from "../powers/powers";
import { color } from "../theme";
import { Chip, ROW_TEXT } from "./Computer";
import { computers } from "./mac";
import { keepSettings, readOrder, settings as saved } from "../settings/state";

// Each computer's accounts stamp Usage and Settings were last read at: tapping through the computers shows the kept ones at once.
const read = new Map<string, number>();
// Taps through the computers faster than this ask nothing; the one left in front is read.
const SETTLE_MS = 300;

/** `pk`: the computer in front, whose row this grows. */
export function Foot({ pk, open, away }: { pk: string; open: boolean; away: (go: () => void) => void }) {
  const { run } = forMac(pk);
  const [entries, setEntries] = useState<Entry[]>(() => cached<Entry[]>(pk, "usage") ?? []);
  const [pending, setPending] = useState<Settings["awake"] | null>(null);
  // The live Settings store is the front computer's only once its reply lands: this computer's kept copy until then.
  useSyncExternalStore(saved.subscribe, saved.get);
  const settings = cached<Settings>(pk, "settings");
  const stamp = useSyncExternalStore(computers.subscribe, () => computers.get()[pk]?.usage);
  const night = useSyncExternalStore(computers.subscribe, () => Boolean(computers.get()[pk]?.rows.some((row) => row.overnight?.state === "night")));
  const working = useSyncExternalStore(computers.subscribe, () => computers.get()[pk]?.rows.filter((row) => row.works).length ?? 0);
  // Read as it opens, and again while open each time the computer says its accounts changed [D213].
  useEffect(() => {
    if (!open || (stamp !== undefined && read.get(pk) === stamp)) return;
    const settle = setTimeout(() => {
      const current = readOrder(pk, "usage");
      void Promise.all([run(["accounts", "--cached"]).then((reply) => reply.error === "Not from the phone" ? run(["accounts"]) : reply), run(["agents", "--cached"])]).then(([accounts, agents]) => {
        if (!current() || !accounts.ok) return;
        read.set(pk, stamp ?? 0);
        const next = usageEntries(accounts.agents, agents.ok ? agents.agents : []);
        keep(pk, "usage", next);
        setEntries(next);
      });
    }, SETTLE_MS);
    return () => clearTimeout(settle);
  }, [open, pk, stamp]);
  // Keep awake lives outside the accounts stamp: read on every open.
  useEffect(() => {
    if (!open) return;
    const settle = setTimeout(() => void run(["settings"]).then(keepSettings(pk)), SETTLE_MS);
    return () => clearTimeout(settle);
  }, [open, pk]);
  const top = entries[0];
  const used = top?.limit?.used ?? 0;
  const alert = top && !top.limit ? color.warning : used >= 90 ? color.destructive : used >= 80 ? color.warning : undefined;
  const usage = !top ? "No usage yet" : !top.limit ? (top.status === "limited" && top.error ? CANT_RUN.short : "Sign in") : used >= 100 ? "At limit" : `${used}%`;
  const resets = top?.limit?.resets != null ? countdown(top.limit.resets, Date.now()) : null;
  // A night holds it whatever the setting, as the daemon does.
  const mode = pending ?? settings?.awake;
  const on = night || mode === "always" || (mode !== undefined && mode !== "off" && working > 0);
  const option = KEEP_AWAKE.find((each) => each.value === mode);
  const awake = on ? "Awake" : "Sleeps";
  // Its word whole beside the bulb and switch: too narrow a drawer or too large a text puts the chip on its own line.
  const awakeWidth = 88 + 48 * Math.min(ROW_TEXT, useWindowDimensions().fontScale);
  // Keep awake is set on the computer in front, which must still be this one.
  const set = (value: Settings["awake"]) => {
    if (macNow() !== pk) return;
    setPending(value);
    void signed(["awake", value]).then((reply) => {
      setPending(null);
      if (!reply.ok) return Alert.alert("Couldn't change Keep awake", refusal(reply));
      const next = settings && { ...settings, awake: reply.awake ?? value };
      if (next) (keep(pk, "settings", next), saved.set(next));
    });
  };
  const choose = () =>
    pick({ title: "Keep awake", options: [...KEEP_AWAKE.map((each) => each.label), "More in Settings"], note: option?.hint, selected: KEEP_AWAKE.findIndex((each) => each.value === mode) }).then((index) => {
      if (index === null) return;
      if (index === KEEP_AWAKE.length) return away(() => settingsAsk.set({ at: { page: "general" } }));
      const picked = KEEP_AWAKE[index];
      if (picked && picked.value !== mode) set(picked.value);
    });
  return (
    <>
      <Chip label={[top ? `${top.label} usage` : "Usage", top?.account, usage, resets && `resets in ${resets}`].filter(Boolean).join(", ")} onPress={() => away(() => settingsAsk.set({ at: { page: "providers" } }))}>
        <BarChart width={16} height={16} color={alert ?? color.mutedForeground} />
        <Text style={[f.value, f.used, alert ? { color: alert } : null]} numberOfLines={1} maxFontSizeMultiplier={ROW_TEXT}>{usage}</Text>
        {/* The account the meter is of, masked; it shortens before the percent. */}
        {top?.limit && top.account ? <Text style={f.resets} numberOfLines={1} maxFontSizeMultiplier={ROW_TEXT}>{top.account}</Text> : null}
        {top?.limit ? <View style={f.bar}><View style={[f.fill, { width: `${Math.min(100, used)}%` }, alert ? { backgroundColor: alert } : null]} /></View> : null}
        {resets ? <Text style={f.resets} numberOfLines={1} maxFontSizeMultiplier={ROW_TEXT} adjustsFontSizeToFit minimumFontScale={0.8}>{resets}</Text> : null}
      </Chip>
      <Chip label={["Keep awake", awake, option?.label].filter(Boolean).join(", ")} minWidth={awakeWidth} onPress={choose}>
        <Lightbulb width={16} height={16} color={on ? color.success : color.mutedForeground} />
        <Text style={[f.value, { flex: 1 }]} numberOfLines={1} maxFontSizeMultiplier={ROW_TEXT} adjustsFontSizeToFit minimumFontScale={0.8}>{awake}</Text>
        {mode !== undefined ? <Switch label="Keep awake" on={mode !== "off"} onChange={(next) => set(next ? "work" : "off")} /> : null}
      </Chip>
    </>
  );
}

const f = StyleSheet.create({
  value: { flexShrink: 1, fontSize: 14, fontWeight: "500", color: color.foreground },
  // The percent never shortens; the reset time shrinks to fit first.
  used: { flexShrink: 0 },
  resets: { flexShrink: 1, fontSize: 13, color: color.mutedForeground },
  bar: { width: 16, height: 4, borderRadius: 2, backgroundColor: color.border, overflow: "hidden" },
  fill: { height: 4, borderRadius: 2, backgroundColor: color.foreground },
});
