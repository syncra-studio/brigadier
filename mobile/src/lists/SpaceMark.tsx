// Space badge (image, emoji, glyph, or tinted initials) + floating Liquid Glass bottom Space dock with 120fps sliding indicator.
import { useEffect, useRef, useSyncExternalStore } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import Reanimated, { Extrapolation, interpolate, type SharedValue, useAnimatedStyle } from "react-native-reanimated";
import { SafeAreaView } from "react-native-safe-area-context";
import { Button as UIButton, Host, Image as UIImage, Menu, Section as UISection, Toggle } from "@expo/ui/swift-ui";
import { accessibilityLabel, aspectRatio, frame, resizable } from "@expo/ui/swift-ui/modifiers";
import { projectInitials } from "../../../app/shared/rows";
import { INBOX, type Space } from "../../../app/shared/spaces";
import {
  BarChart, Bell, Bolt, Bug, Chat, Code, ComposeEditSquare, Cursor, Desktop, Document, Folder, Globe, House, Key,
  Lightbulb, Moon, Nodes, Phone, Pin, Plug, Plus, Sparkle, Stack, Star, Storage, Sun, Tag, Terminal, Tools, Tray, TrayFilled,
} from "../../../app/ui/src/icons";
import { Camera, Images, Lock, MapPin, Mic } from "../../../app/ui/src/icons/browser";
import { DialogButton } from "../Button";
import { DeskLabel } from "../desk";
import { Glass, ToastLayer } from "../Glass";
import { haptic } from "../haptics";
import type { ListedProject } from "../mac/mac";
import { color, fontWeight, opacity, shadow, space as sp } from "../theme";
import { archived, noted, undoArchive } from "./actions";
import { INBOX_SPACE, spaceTintColor, useInboxLook } from "./ground";
import { LogoImage, useLogo } from "./rows";
import { setView, type View as ListView } from "./view";

export const SPACE_GLYPHS: Record<string, React.ComponentType<{ width?: number; height?: number; color?: string }>> = {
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
  const logo = useLogo(space.id !== undefined && icon?.startsWith("image:") ? { id: space.id, icon, mac: space.mac } : undefined);
  if (logo) return <LogoImage logo={logo} size={size} />;
  if (icon?.startsWith("emoji:")) {
    return (
      <View style={[s.badge, { width: size, height: size, borderRadius: Math.round(size * 0.28), backgroundColor: color.fill }]}>
        <Text style={{ fontSize: Math.round(size * 0.78), lineHeight: size, textAlign: "center" }}>{icon.slice(6)}</Text>
      </View>
    );
  }
  const tile = spaceTintColor(space);
  const rad = Math.round(size * 0.28);
  const inbox = space.id === INBOX.id;
  const Glyph = (icon?.startsWith("glyph:") ? SPACE_GLYPHS[icon.slice(6)] : undefined) ?? (inbox ? (filled ? TrayFilled : Tray) : undefined);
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

export type DockSpace = { key: string; space: Space; waiting: number };

/**
 * Floating Liquid Glass Space switcher positioned above iOS 26's bottom search bar:
 * A Reanimated active capsule glides smoothly at 120fps under Inbox + each Space icon as you swipe or tap.
 */
export function SpaceDock({
  active,
  progress,
  inboxWaiting,
  spaces,
  onPick,
  onLongPressSpace,
  onAddSpace,
  onCompose,
}: {
  active: string;
  progress: SharedValue<number>;
  inboxWaiting: number;
  spaces: readonly DockSpace[];
  onPick: (key: string) => void;
  onLongPressSpace?: (key: string) => void;
  onAddSpace?: () => void;
  onCompose?: () => void;
}) {
  const strip = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const activeIdx = active === INBOX_SPACE ? 0 : spaces.findIndex((item) => item.key === active) + 1;
  useEffect(() => {
    if (activeIdx >= 0) strip.current?.scrollTo({ x: Math.max(0, activeIdx * SLOT_STEP - 60), animated: true });
  }, [activeIdx]);

  const maxIdx = spaces.length;
  const indicatorStyle = useAnimatedStyle(() => {
    const clamped = Math.max(0, Math.min(maxIdx, progress.value));
    return { transform: [{ translateX: clamped * SLOT_STEP }] };
  });

  const onInbox = active === INBOX_SPACE;
  const inbox = useInboxLook();
  return (
    <SafeAreaView edges={{ bottom: "maximum" }} pointerEvents="box-none" style={s.wrap}>
      <View pointerEvents="box-none" style={s.row}>
        <Glass style={s.pill}>
          <ScrollView ref={strip} horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.strip}>
            <Reanimated.View pointerEvents="none" style={[s.activePill, indicatorStyle]} />
            <Pressable
              accessibilityRole="tab"
              accessibilityLabel={inbox.name}
              accessibilityState={{ selected: onInbox }}
              onPress={() => {
                if (!onInbox) haptic.select();
                onPick(INBOX_SPACE);
              }}
              style={({ pressed }) => [s.slot, pressed && s.slotPressed]}
            >
              <DockSlotIcon index={0} progress={progress}>
                <SpaceMark space={inbox} filled={onInbox} />
              </DockSlotIcon>
              {!onInbox && inboxWaiting > 0 ? (
                <View style={s.countBadge}>
                  <Text style={s.countText}>{inboxWaiting > 9 ? "9+" : inboxWaiting}</Text>
                </View>
              ) : null}
            </Pressable>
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
                  <DockSlotIcon index={idx + 1} progress={progress}>
                    <SpaceMark space={item.space} size={20} />
                  </DockSlotIcon>
                  {!selected && item.waiting > 0 ? <View style={s.dot} /> : null}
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

export function ListViewMenu({ v, projects, counts }: { v: ListView; projects: readonly ListedProject[]; counts: ReadonlyMap<string, number> }) {
  return (
    <Host matchContents>
      <Menu label={<UIImage assetName="Desk/SettingsSlider" size={13} color={color.faintForeground} modifiers={[resizable(), aspectRatio({ contentMode: "fit" }), frame({ width: 13, height: 13 })]} />} modifiers={[accessibilityLabel("View")]}>
        <UISection title="Organize">
          <Toggle label="By projects" isOn={v.grouping === "projects"} onIsOnChange={() => (haptic.select(), setView({ grouping: "projects" }))} />
          <Toggle label="By chats" isOn={v.grouping === "sessions"} onIsOnChange={() => (haptic.select(), setView({ grouping: "sessions" }))} />
        </UISection>
        <UISection title="Sort by">
          <Toggle label="Your last message" isOn={v.sort === "sent"} onIsOnChange={() => (haptic.select(), setView({ sort: "sent" }))} />
          <Toggle label="Last activity" isOn={v.sort === "updated"} onIsOnChange={() => (haptic.select(), setView({ sort: "updated" }))} />
        </UISection>
        <Menu label={<DeskLabel title="Show" icon="Eye" />}>
          {projects.map((p) => {
            const key = `${p.mac}:${p.id}`;
            const on = !v.hidden.includes(key);
            return <Toggle key={key} label={`${p.name} · ${counts.get(key) ?? 0}`} isOn={on} onIsOnChange={() => (haptic.select(), setView({ hidden: on ? [...v.hidden, key] : v.hidden.filter((each) => each !== key) }))} />;
          })}
          <Toggle label={`Chats without a project · ${counts.get("__none__") ?? 0}`} isOn={!v.hideChats} onIsOnChange={() => (haptic.select(), setView({ hideChats: !v.hideChats }))} />
          {v.hidden.length || v.hideChats ? <UIButton label="Show all" onPress={() => (haptic.select(), setView({ hidden: [], hideChats: false }))} /> : null}
        </Menu>
      </Menu>
    </Host>
  );
}

export function ListActionBar({ pickedCount, onDone, onArchive, onDelete }: {
  pickedCount: number;
  onDone: () => void;
  onArchive: () => void;
  onDelete: () => void;
}) {
  return (
    <SafeAreaView edges={{ bottom: "maximum" }} pointerEvents="box-none" style={s.wrap}>
      <Glass style={s.actionBar}>
        <Pressable accessibilityRole="button" onPress={() => (haptic.soft(), onDone())}><Text style={s.actionBtn}>Done</Text></Pressable>
        <Text style={s.actionText}>{`${pickedCount} selected`}</Text>
        <View style={s.actionEnd}>
          <Pressable accessibilityRole="button" disabled={pickedCount === 0} onPress={() => (haptic.light(), onArchive())} style={pickedCount === 0 && { opacity: opacity.disabled }}><Text style={s.actionBtn}>Archive</Text></Pressable>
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
  countBadge: { position: "absolute", top: 3, right: 3, minWidth: 15, height: 15, borderRadius: 8, paddingHorizontal: 3, backgroundColor: color.link, alignItems: "center", justifyContent: "center" },
  countText: { fontSize: 9, fontWeight: fontWeight.semibold, color: color.primaryFg },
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
