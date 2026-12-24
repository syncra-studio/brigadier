// Space badge (image, emoji, glyph, or tinted initials) + floating Liquid Glass bottom Space dock with 120fps sliding indicator.
import { useEffect, useRef, useSyncExternalStore } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import Reanimated, { Extrapolation, interpolate, type SharedValue, useAnimatedStyle } from "react-native-reanimated";
import { SafeAreaView } from "react-native-safe-area-context";
import { projectInitials } from "../../../app/shared/rows";
import { type GLYPHS, iconOf } from "../../../app/shared/sidebar";
import { ALL_SPACES, type Space } from "../../../app/shared/spaces";
import {
  BarChart, Bell, Bolt, Bug, Chat, Code, ComposeEditSquare, Cursor, Desktop, Document, Folder, Globe, House, Key,
  Lightbulb, Moon, Nodes, Phone, Pin, Plug, Plus, Sparkle, Stack, Star, Storage, Sun, Tag, Terminal, Tools, Tray, TrayFilled,
} from "../../../app/ui/src/icons";
import { Camera, Images, Lock, MapPin, Mic } from "../../../app/ui/src/icons/browser";
import { SpacesIcon } from "../../../app/ui/src/icons/sidebar";
import { DialogButton } from "../Button";
import { Glass, ToastLayer } from "../Glass";
import { haptic } from "../haptics";
import { color, fontWeight, opacity, shadow, space as sp } from "../theme";
import { archived, noted, undoArchive } from "./actions";
import { spaceTintColor } from "./ground";
import { LogoImage, useLogo } from "./rows";

/** Our icons a space can wear, by the shared names (shared/sidebar.ts GLYPHS). */
export const SPACE_GLYPHS: Record<(typeof GLYPHS)[number], React.ComponentType<{ width?: number; height?: number; color?: string }>> = {
  House, Star, Bolt, Lightbulb, Sparkle, Globe, MapPin, Pin,
  Code, Terminal, Tools, Bug, Nodes, Plug, Storage, Desktop,
  Chat, Bell, Document, Folder, Tag, BarChart, Images, Camera,
  Mic, Phone, Key, Lock, Cursor, Sun, Moon, Stack,
};

const SLOT_W = 38;
const SLOT_GAP = 4;
const SLOT_STEP = SLOT_W + SLOT_GAP;

/** A space's badge, the desktop's SpaceMark: its picked image, its emoji, one of our icons or its initials on its colour. The Inbox's
 *  own icon is the tray (`filled` where it's the one showing); with no colour its icon stands bare, `bare` its size then. */
export function SpaceMark({ space, size = 20, filled, bare = Math.round(size * 0.9) }: { space: Pick<Space, "name" | "icon" | "colour"> & { id?: string; mac?: string }; size?: number; filled?: boolean; bare?: number }) {
  const icon = space.icon;
  const { kind, value } = iconOf(icon);
  const logo = useLogo(space.id !== undefined && kind === "image" ? { id: space.id, icon, mac: space.mac } : undefined);
  if (logo) return <LogoImage logo={logo} size={size} />;
  if (kind === "emoji") {
    return (
      <View style={[s.badge, { width: size, height: size, borderRadius: Math.round(size * 0.28), backgroundColor: color.fill }]}>
        <Text style={{ fontSize: Math.round(size * 0.78), lineHeight: size, textAlign: "center" }}>{value}</Text>
      </View>
    );
  }
  const tile = spaceTintColor(space);
  const rad = Math.round(size * 0.28);
  const inbox = space.id === ALL_SPACES;
  // All spaces' own is no space's to pick.
  const Glyph = (kind === "glyph" ? (value === "Spaces" ? SpacesIcon : SPACE_GLYPHS[value as keyof typeof SPACE_GLYPHS]) : undefined) ?? (inbox ? (filled ? TrayFilled : Tray) : undefined);
  if (Glyph && inbox && space.colour == null) return <Glyph width={bare} height={bare} color={color.foreground} />;
  if (Glyph) {
    const g = Math.round(size * 0.62);
    return (
      <View style={[s.badge, { width: size, height: size, borderRadius: rad, backgroundColor: tile }]}>
        <Glyph width={g} height={g} color={color.tileInk} />
      </View>
    );
  }
  return (
    <View style={[s.badge, { width: size, height: size, borderRadius: rad, backgroundColor: tile }]}>
      <Text style={[s.initials, { fontSize: Math.max(9, Math.round(size * 0.45)) }]} numberOfLines={1}>
        {projectInitials(space.name)}
      </Text>
    </View>
  );
}

/** Smoothly scales & brightens each dock icon in sync with continuous pager `progress` on the UI thread. */
function DockSlotIcon({ index, progress, children }: { index: number; progress: SharedValue<number>; children: React.ReactNode }) {
  const anim = useAnimatedStyle(() => {
    const d = Math.abs(progress.value - index);
    return {
      opacity: interpolate(d, [0, 1], [1, 0.58], Extrapolation.CLAMP),
      transform: [{ scale: interpolate(d, [0, 1], [1.05, 0.94], Extrapolation.CLAMP) }],
    };
  });
  return <Reanimated.View style={anim}>{children}</Reanimated.View>;
}

/** A space in the dock; `attention`: one of its chats needs you, failed or has news (shared attentionOf). */
export type DockSpace = { key: string; space: Space; attention: boolean };

/**
 * Floating Liquid Glass Space switcher positioned above iOS 26's bottom search bar:
 * A Reanimated active capsule glides smoothly at 120fps under each Space icon as you swipe or tap.
 */
export function SpaceDock({
  active,
  progress,
  spaces,
  onPick,
  onLongPressSpace,
  onAddSpace,
  onCompose,
}: {
  active: string;
  progress: SharedValue<number>;
  spaces: readonly DockSpace[];
  onPick: (key: string) => void;
  onLongPressSpace?: (key: string) => void;
  onAddSpace?: () => void;
  onCompose?: () => void;
}) {
  const strip = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const activeIdx = spaces.findIndex((item) => item.key === active);
  useEffect(() => {
    if (activeIdx >= 0) strip.current?.scrollTo({ x: Math.max(0, activeIdx * SLOT_STEP - 60), animated: true });
  }, [activeIdx]);

  const maxIdx = spaces.length - 1;
  const indicatorStyle = useAnimatedStyle(() => {
    const clamped = Math.max(0, Math.min(maxIdx, progress.value));
    return { transform: [{ translateX: clamped * SLOT_STEP }] };
  });

  return (
    <SafeAreaView edges={{ bottom: "maximum" }} pointerEvents="box-none" style={s.wrap}>
      <View pointerEvents="box-none" style={s.row}>
        <Glass style={s.pill}>
          <ScrollView ref={strip} horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.strip}>
            <Reanimated.View pointerEvents="none" style={[s.activePill, indicatorStyle]} />
            {spaces.map((item, idx) => {
              const selected = active === item.key;
              return (
                <Pressable
                  key={item.key}
                  accessibilityRole="tab"
                  accessibilityLabel={item.space.name}
                  accessibilityState={{ selected }}
                  onPress={() => {
                    if (!selected) haptic.select();
                    onPick(item.key);
                  }}
                  onLongPress={() => {
                    if (!onLongPressSpace) return;
                    haptic.light();
                    onLongPressSpace(item.key);
                  }}
                  delayLongPress={320}
                  style={({ pressed }) => [s.slot, pressed && s.slotPressed]}
                >
                  <DockSlotIcon index={idx} progress={progress}>
                    <SpaceMark space={item.space} size={20} />
                  </DockSlotIcon>
                  {!selected && item.attention ? <View style={s.dot} /> : null}
                </Pressable>
              );
            })}
            {onAddSpace ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="New space"
                onPress={() => (haptic.soft(), onAddSpace())}
                style={({ pressed }) => [s.slot, pressed && s.slotPressed]}
              >
                <Plus width={16} height={16} color={color.mutedForeground} />
              </Pressable>
            ) : null}
          </ScrollView>
        </Glass>
        {onCompose ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="New chat"
            onPress={() => (haptic.light(), onCompose())}
            style={({ pressed }) => pressed && s.composePressed}
          >
            <Glass interactive style={s.compose}>
              <ComposeEditSquare width={19} height={19} color={color.foreground} />
            </Glass>
          </Pressable>
        ) : null}
      </View>
    </SafeAreaView>
  );
}

export function SpaceWelcomeCard({ space, onNewChat, onAddProject }: { space: Space; onNewChat: () => void; onAddProject: () => void }) {
  return (
    <View style={s.welcome}>
      <SpaceMark space={space} size={44} />
      <Text style={s.welcomeLine}>Start a chat or bring in a project.</Text>
      <View style={s.welcomeBtns}>
        <DialogButton title="New chat" size="sm" onPress={onNewChat} />
        <DialogButton title="Add project" variant="soft" size="sm" onPress={onAddProject} />
      </View>
    </View>
  );
}

export function ListActionBar({ pickedCount, archived: unarchive, low, onDone, onArchive, onDelete }: {
  pickedCount: number;
  /** The picked chats are archived: Archive is Unarchive. */
  archived?: boolean;
  /** Search is away: the bar sits in its place. */
  low?: boolean;
  onDone: () => void;
  /** None: nothing picked can be archived or unarchived. */
  onArchive?: () => void;
  onDelete: () => void;
}) {
  return (
    <SafeAreaView edges={{ bottom: "maximum" }} pointerEvents="box-none" style={[s.wrap, low && { bottom: 0 }]}>
      <Glass style={s.actionBar}>
        <Pressable accessibilityRole="button" onPress={() => (haptic.soft(), onDone())}><Text style={s.actionBtn}>Done</Text></Pressable>
        <Text style={s.actionText}>{`${pickedCount} selected`}</Text>
        <View style={s.actionEnd}>
          <Pressable accessibilityRole="button" disabled={!onArchive} onPress={onArchive} style={!onArchive && { opacity: opacity.disabled }}><Text style={s.actionBtn}>{unarchive ? "Unarchive" : "Archive"}</Text></Pressable>
          <Pressable accessibilityRole="button" disabled={pickedCount === 0} onPress={() => (haptic.warning(), onDelete())} style={pickedCount === 0 && { opacity: opacity.disabled }}><Text style={[s.actionBtn, { color: color.destructive }]}>Delete</Text></Pressable>
        </View>
      </Glass>
    </SafeAreaView>
  );
}

/** Keep feedback above the navigation stack when a chat opens before Undo expires. */
export function ActionToasts() {
  const undo = useSyncExternalStore(archived.subscribe, archived.get);
  const note = useSyncExternalStore(noted.subscribe, noted.get);
  if (!undo && !note) return null;
  return (
    <ToastLayer>
      {undo && (
        <View style={[s.actionBar, s.toast]}>
          <Text style={[s.actionText, { textAlign: "left" }]}>{undo.rows.length === 1 ? "Archived" : `Archived ${undo.rows.length} chats`}</Text>
          <Pressable accessibilityRole="button" hitSlop={sp(3)} onPress={undoArchive}><Text style={s.actionBtn}>Undo</Text></Pressable>
        </View>
      )}
      {note && <View pointerEvents="none" style={[s.actionBar, s.toast]}><Text accessibilityRole="alert" style={s.actionText}>{note}</Text></View>}
    </ToastLayer>
  );
}

const s = StyleSheet.create({
  badge: { alignItems: "center", justifyContent: "center", overflow: "hidden" },
  initials: { fontWeight: fontWeight.semibold, color: color.tileInk },
  wrap: { position: "absolute", left: 0, right: 0, bottom: 64, paddingHorizontal: sp(4), paddingBottom: sp(2) },
  row: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: sp(2.5) },
  pill: { flexShrink: 1, borderRadius: 999, paddingHorizontal: 5, paddingVertical: 4 },
  strip: { position: "relative", flexDirection: "row", alignItems: "center", gap: SLOT_GAP },
  activePill: { position: "absolute", left: 0, top: 0, width: SLOT_W, height: 36, borderRadius: 999, backgroundColor: color.fillHover },
  slot: { width: SLOT_W, height: 36, borderRadius: 999, alignItems: "center", justifyContent: "center" },
  slotPressed: { opacity: 0.72 },
  dot: { position: "absolute", top: 5, right: 6, width: 6, height: 6, borderRadius: 3, backgroundColor: color.link },
  compose: { width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center" },
  composePressed: { opacity: 0.75 },
  welcome: { alignItems: "center", justifyContent: "center", paddingTop: 96, paddingHorizontal: 28, gap: 14 },
  welcomeLine: { fontSize: 15, color: color.mutedForeground, textAlign: "center" },
  welcomeBtns: { flexDirection: "row", gap: 10, marginTop: 4 },
  actionBar: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: sp(3), paddingHorizontal: sp(4), minHeight: 48, borderRadius: 24 },
  toast: { backgroundColor: color.popover, borderColor: color.popoverEdge, borderWidth: StyleSheet.hairlineWidth, paddingVertical: sp(2), boxShadow: shadow.overlay },
  actionEnd: { flexDirection: "row", alignItems: "center", gap: sp(4) },
  actionText: { flex: 1, fontSize: 15, color: color.foreground, textAlign: "center" },
  actionBtn: { fontSize: 15, fontWeight: fontWeight.semibold, color: color.link },
});
