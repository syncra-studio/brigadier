// While another chat's agent works on a device, this chat's view only looks on (Rust's holder.rs `looking`): the
// desktop's status pill (app/ui/src/device/driver.tsx StatusPill) as a phone bar, and Rust's refusal when one arrives.
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import type { Frame } from "../../../app/shared/client";
import { DEVICE_WORDS as W, type Listed } from "../../../app/shared/device";
import { hueOf } from "../../../app/shared/rows";
import { TILES } from "../lists/rows";
import { lists } from "../mac/mac";
import { color, fontWeight, space } from "../theme";

/** Chat `id`'s view of `device`: the chat it only looks on (Rust's word, from the list or its watch), and Rust's last refusal. */
export function useLooking(device: Listed | undefined, reload: () => void) {
  // `undefined`: the watch hasn't said since the list last read, so the list's word stands; the newer one wins.
  const [pushed, setPushed] = useState<string | null | undefined>(undefined);
  const [refused, setRefused] = useState<string | null>(null);
  const looking = (pushed === undefined ? device?.looking : pushed) || undefined;
  const ref = useRef(false);
  ref.current = Boolean(looking);

  useEffect(() => setPushed(undefined), [device?.id, device?.looking]);
  useEffect(() => {
    if (!refused) return;
    const gone = setTimeout(() => setRefused(null), 4000);
    return () => clearTimeout(gone);
  }, [refused]);

  /** A reply Rust refused because this chat only looks: said, and the list reread. */
  const onRefused = useCallback((reply: Frame) => {
    if (!reply.looking) return false;
    setRefused(String(reply.error ?? ""));
    reload();
    return true;
  }, [reload]);

  return { looking, lookingRef: ref, refused, onRefused, onLooking: setPushed };
}

/** The working chat's dot, name and what it does, and Open chat, where its Stop and Take over are; then a refusal. */
export function LookingBar({ looking, paused, refused, onOpenChat }: { looking?: string; paused: boolean; refused: string | null; onOpenChat: (chat: string, title: string) => void }) {
  const chat = useSyncExternalStore(lists.subscribe, () => (looking ? lists.get().rows.find((r) => r.id === looking) : undefined));
  const project = useSyncExternalStore(lists.subscribe, () => lists.get().projects.find((p) => p.id === chat?.project));
  const title = chat?.title || W.agent;
  return (
    <>
      {looking ? (
        <View style={st.bar}>
          <View style={[st.dot, { backgroundColor: project ? (TILES[project.colour ?? hueOf(project.name, TILES.length)] ?? TILES[0]) : color.mutedForeground }]} />
          {chat?.mark === "working" ? <ActivityIndicator size="small" color={color.mutedForeground} /> : null}
          <Text style={st.line} numberOfLines={1}>
            <Text style={st.title}>{title}</Text>
            {` · ${paused ? W.waits : W.working}`}
          </Text>
          <Pressable onPress={() => onOpenChat(looking, title)} hitSlop={8}><Text style={st.link}>{W.openChat}</Text></Pressable>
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
