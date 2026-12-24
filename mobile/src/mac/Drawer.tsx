// The drawer behind the sessions list's Sidebar button, as Claude's [phone-polish D30]: React Navigation's own drawer,
// sliding in from the left and pushing the page right, opened and shut by the button, an edge swipe, a swipe back or a
// tap on the page [D126 D134 D146]. It picks what the list shows (All, or one computer) and stays open as it does. It is
// the connections list too: rows of one height, All computers one of them, each with its live dot and route, ⋯ or a hold
// for Try again or Forget, the picked one ringed and the front computer's grown by its Usage and Keep awake; Add a
// computer, the front computer's favorites, the relay's use while on it, and a dock of Pull requests, Scheduled, Notes,
// Feedback and Settings, each pushed over it [phone-polish D31 D38 D120 D135 D136].
import { type DrawerContentComponentProps, useDrawerProgress, useDrawerStatus } from "@react-navigation/drawer";
import { type ComponentType, type ReactNode, useSyncExternalStore } from "react";
import { Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { haptic } from "../haptics";
import { TopFade } from "../kit";
import Reanimated, { interpolate, useAnimatedStyle } from "react-native-reanimated";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";
import { type IconProps, Plus, PullRequestOpen, Settings, StickyNote, ThumbMixed } from "../../../app/ui/src/icons";
import { Clock } from "../../../app/ui/src/icons/source";
import { openFeedback } from "../feedback/Feedback";
import { ComputerCard, ROW_TEXT } from "./Computer";
import { Favorites } from "./Favorites";
import { Foot } from "./Foot";
import type { Mac } from "../../modules/link";
import { notesAsk, settingsAsk } from "../lists/Sessions";
import { ActiveSpaceGround, useActiveGround } from "../lists/ground";
import { prPage } from "../prs/open";
import { scheduledPage } from "../scheduled/open";
import { RelayUse, renameComputer, type Status, useNames, useStanding } from "../macs/Macs";
import { focus, macNow } from "../link";
import { showing } from "./mac";
import { color } from "../theme";

export type Paired = { macs: Mac[]; status: Record<string, Status> };

/** The drawer's width on a screen `width` wide. */
export const drawerWidth = (width: number) => Math.min(width * 0.82, 340);

/** The page the drawer pushes aside: its edge rounds as it goes, as Claude's does. */
export function Pushed({ children }: { children: ReactNode }) {
  const progress = useDrawerProgress();
  const round = useAnimatedStyle(() => ({ borderRadius: interpolate(progress.value, [0, 1], [0, 40]), borderWidth: progress.value > 0 ? StyleSheet.hairlineWidth : 0 }));
  const width = drawerWidth(useWindowDimensions().width);
  return (
    <>
      {/* The drawer's ground goes on behind the rounded corners, mirrored so its colours meet at the drawer's edge. */}
      <View style={[st.behind, { width }]}><ActiveSpaceGround /></View>
      <Reanimated.View style={[st.page, round]}>{children}</Reanimated.View>
    </>
  );
}

export function Drawer({ navigation, paired, onConnect, onForget, onAdd }: DrawerContentComponentProps & { paired: Paired; onConnect: (mac: Mac) => void; onForget: (mac: Mac) => void; onAdd: () => void }) {
  const open = useDrawerStatus() === "open";
  const w = drawerWidth(useWindowDimensions().width);
  const top = useSafeAreaInsets().top;
  const ground = useActiveGround();
  const foot = ground.style.backgroundColor;
  const pc = useSyncExternalStore(showing.subscribe, showing.get);
  const line = useStanding();
  const names = useNames(paired.macs);
  // The ring moves on the tap's frame; the grown line shuts on the row it leaves as it opens on the new front row
  // (ComputerCard's Grow).
  const pick = (key: string) => {
    if (key !== pc) haptic.select();
    if (key !== "all") focus(key);
    showing.set(key);
  };
  const connected = paired.macs.filter((mac) => paired.status[mac.pk] === "connected").length;
  // A page from the drawer pushes over it, still open, and back shows it again as it was [D136].
  const away = (go: () => void) => (pc !== "all" && focus(pc), go());
  // The grown row's computer: the one in front, which its Usage and Keep awake read and change.
  const front = paired.macs.find((mac) => mac.pk === macNow() && paired.status[mac.pk] === "connected");
  return (
    <View style={{ flex: 1, backgroundColor: color.ground }}>
      <ActiveSpaceGround />
      <SafeAreaView edges={["bottom"]} style={{ flex: 1 }}>
        <ScrollView contentContainerStyle={[st.list, { paddingTop: top + 12 }]}>
          <Text accessibilityRole="header" style={st.title} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.6}>Computers</Text>
          <View style={st.rows}>
            <ComputerCard name="All computers" kind="all" line={`${connected} of ${paired.macs.length} connected`} dot={connected ? color.success : color.faintForeground} width={w - 28} lit={pc === "all"} again={false} onPress={() => pick("all")} />
            {paired.macs.map((mac) => {
              const s = paired.status[mac.pk] ?? "cancelled";
              // Connected, a tap shows only its sessions; not, a tap tries again; while it connects, nothing.
              const again = s !== "connected" && s !== "connecting";
              const lit = pc === mac.pk;
              return (
                <ComputerCard
                  key={mac.pk}
                  name={names[mac.pk]!}
                  line={line(s, mac)}
                  dot={s === "connected" ? color.success : s === "connecting" ? color.warning : color.faintForeground}
                  width={w - 28}
                  lit={lit}
                  again={again}
                  onPress={() => (s === "connected" ? pick(mac.pk) : again ? (haptic.light(), onConnect(mac)) : undefined)}
                  onConnect={() => (haptic.light(), onConnect(mac))}
                  onRename={() => renameComputer(mac.pk, names[mac.pk]!)}
                  onForget={() => onForget(mac)}
                  grown={mac.pk === front?.pk ? <Foot pk={mac.pk} open={open} away={away} /> : undefined}
                />
              );
            })}
          </View>
          {/* The sheet opens over the drawer, which is still there once it shuts [D60]. */}
          <Pressable accessibilityRole="button" onPress={() => (haptic.light(), onAdd())} style={({ pressed }) => [st.add, pressed && st.addOn]}>
            <Plus width={20} height={20} color={color.link} />
            <Text style={st.addText} maxFontSizeMultiplier={ROW_TEXT}>Add a computer</Text>
          </Pressable>
          {front ? <Favorites key={front.pk} pk={front.pk} of={paired.macs.length > 1 ? names[front.pk] : undefined} width={w - 28} open={open} navigation={navigation} /> : null}
          <RelayUse macs={paired.macs} status={paired.status} onUnlimited={() => away(() => settingsAsk.set({ at: { page: "unlimited" } }))} />
        </ScrollView>
        <View style={st.dock}>
          {/* The rows fade out into the dock, within the list's own room under its last card. */}
          <View pointerEvents="none" style={[st.fade, { experimental_backgroundImage: `linear-gradient(to top, ${foot}, transparent)` }]} />
          <Dock icon={PullRequestOpen} label="Pull requests" onPress={() => away(() => prPage.set(true))} />
          <Dock icon={Clock} label="Scheduled" onPress={() => away(() => scheduledPage.set(true))} />
          <Dock icon={StickyNote} label="Notes" onPress={() => away(() => notesAsk.set(true))} />
          <Dock icon={ThumbMixed} label="Feedback" onPress={() => away(openFeedback)} />
          <Dock icon={Settings} label="Settings" onPress={() => away(() => settingsAsk.set({}))} />
        </View>
      </SafeAreaView>
      <TopFade top={top} head={top} bg={ground.top} />
    </View>
  );
}

/** One of the dock's round buttons at the drawer's foot, its name under it. */
function Dock({ icon: Icon, label, onPress }: { icon: ComponentType<IconProps>; label: string; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={() => (haptic.soft(), onPress())} style={st.dockItem}>
      {({ pressed }) => (
        <>
          <View style={[st.dockRound, pressed && st.addOn]}><Icon width={22} height={22} color={color.foreground} /></View>
          {/* Fixed under Larger Text, as iOS tab bar labels are; the button keeps its spoken name. */}
          <Text style={st.dockLabel} numberOfLines={2} maxFontSizeMultiplier={1}>{label}</Text>
        </>
      )}
    </Pressable>
  );
}

const st = StyleSheet.create({
  list: { paddingHorizontal: 14, paddingBottom: 16, gap: 10 },
  title: { fontSize: 34, fontWeight: "700", color: color.foreground, paddingLeft: 6, paddingBottom: 4 },
  rows: { gap: 8 },
  add: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 48, paddingHorizontal: 18, borderRadius: 20, borderWidth: 1.5, borderStyle: "dashed", borderColor: color.border },
  addOn: { backgroundColor: color.fill },
  addText: { fontSize: 17, color: color.link },
  dock: { flexDirection: "row", justifyContent: "space-around", paddingHorizontal: 8, paddingTop: 8, paddingBottom: 4 },
  fade: { position: "absolute", left: 0, right: 0, bottom: "100%", height: 16 },
  dockItem: { alignItems: "center", gap: 6, flex: 1 },
  dockRound: { width: 52, height: 52, borderRadius: 26, alignItems: "center", justifyContent: "center", backgroundColor: color.fillSubtle },
  // One size for all five on the narrowest iPhone: Pull requests takes two lines.
  dockLabel: { fontSize: 11, textAlign: "center", color: color.mutedForeground },
  behind: { position: "absolute", top: 0, bottom: 0, left: 0, transform: [{ scaleX: -1 }] },
  page: { flex: 1, overflow: "hidden", backgroundColor: color.ground, borderColor: color.border },
});
