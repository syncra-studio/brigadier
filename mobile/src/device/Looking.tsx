// While another chat's agent works on a device, this chat's view only looks on (Rust's holder.rs `looking`): the
// desktop's status pill (app/ui/src/device/driver.tsx StatusPill) as a phone bar, and Rust's refusal when one arrives.
import * as Haptics from "expo-haptics";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ActivityIndicator, Alert, Pressable, StyleSheet, Text, View } from "react-native";
import type { Frame } from "../../../app/shared/client";
import { DEVICE_WORDS as W, lookingOn, type DeviceState, type Listed } from "../../../app/shared/device";
import { hueOf } from "../../../app/shared/rows";
import { ask } from "../link";
import { TILES } from "../lists/rows";
import { lists } from "../mac/mac";
import { color, fontWeight, space } from "../theme";

/** Chat `id`'s view of `device`: whether it only looks, the lease its watch said, and Rust's last refusal. */
export function useLooking(id: string, device: Listed | undefined, devState: DeviceState, reload: () => void) {
  // `undefined`: the watch hasn't said since the list last read, so the list's lease stands; the newer one wins.
  const [pushed, setPushed] = useState<string | null | undefined>(undefined);
  const [refused, setRefused] = useState<string | null>(null);
  const lease = pushed === undefined ? device?.lease : pushed;
  const driver = devState.kind === "live" || devState.kind === "paused" ? devState.driver : undefined;
  const looking = lookingOn(lease, id, driver || device?.holder);
  const isLooking = Boolean(looking);
  const ref = useRef(false);
  ref.current = isLooking;

  useEffect(() => setPushed(undefined), [device?.id, device?.lease]);
  useEffect(() => {
    if (!refused) return;
    const gone = setTimeout(() => setRefused(null), 4000);
    return () => clearTimeout(gone);
  }, [refused]);
  // The lease is reread every 3 s while it looks, as the desktop's panel does.
  useEffect(() => {
    if (!isLooking) return;
    const again = setInterval(reload, 3000);
    return () => clearInterval(again);
  }, [isLooking, reload]);

  /** A reply Rust refused because this chat only looks: said, and the lease reread. */
  const onRefused = useCallback((reply: Frame) => {
    if (!reply.looking) return false;
    setRefused(String(reply.error ?? ""));
    reload();
    return true;
  }, [reload]);

  const useHere = async () => {
    void Haptics.selectionAsync();
    try {
      const reply = await ask({ op: "sim_lease", device: device?.id, session: id });
      if (reply.ok) (setPushed(typeof reply.lease === "string" ? reply.lease : id), setRefused(null));
      else Alert.alert(W.useHere, String(reply.error ?? "Unknown error"));
    } catch {
      Alert.alert("Not connected", "Reconnect to your computer to control the simulator.");
    }
    reload();
  };

  return { looking, lookingRef: ref, refused, onRefused, useHere, onLease: setPushed };
}

/** The driving chat's dot, name and what it does, Use here while no agent drives, Open chat; then a refusal. */
export function LookingBar({ looking, paused, refused, onUseHere, onOpenChat }: { looking?: { chat: string; useHere: boolean }; paused: boolean; refused: string | null; onUseHere: () => void; onOpenChat: (chat: string, title: string) => void }) {
  const chat = useSyncExternalStore(lists.subscribe, () => (looking ? lists.get().rows.find((r) => r.id === looking.chat) : undefined));
  const project = useSyncExternalStore(lists.subscribe, () => lists.get().projects.find((p) => p.id === chat?.project));
  const title = chat?.title || W.agent;
  return (
    <>
      {looking ? (
        <View style={st.bar}>
          <View style={[st.dot, { backgroundColor: project ? (TILES[project.colour ?? hueOf(project.name, TILES.length)] ?? TILES[0]) : color.mutedForeground }]} />
          {!looking.useHere && chat?.mark === "working" ? <ActivityIndicator size="small" color={color.mutedForeground} /> : null}
          <Text style={st.line} numberOfLines={1}>
            <Text style={st.title}>{title}</Text>
            {looking.useHere ? "" : ` · ${paused ? W.waits : W.working}`}
          </Text>
          {looking.useHere ? <Pressable onPress={onUseHere} hitSlop={8}><Text style={st.link}>{W.useHere}</Text></Pressable> : null}
          <Pressable onPress={() => onOpenChat(looking.chat, title)} hitSlop={8}><Text style={st.link}>{W.openChat}</Text></Pressable>
        </View>
      ) : null}
      {refused ? (
        <View style={st.bar} accessibilityLiveRegion="polite"><Text style={st.error}>{refused}</Text></View>
      ) : null}
    </>
  );
}

const st = StyleSheet.create({
  bar: { flexDirection: "row", alignItems: "center", gap: space(2), paddingHorizontal: space(4), paddingVertical: space(1.5), backgroundColor: color.card, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: color.border },
  dot: { width: 8, height: 8, borderRadius: 4 },
  line: { flex: 1, fontSize: 13, color: color.mutedForeground },
  title: { color: color.foreground },
  link: { fontSize: 13, fontWeight: fontWeight.semibold, color: color.link },
  error: { fontSize: 14, color: color.destructive },
});
