// Space tint & ground gradients: the desktop's frame-ground, [data-tint] and space-tint (app/ui/src/theme.css), in numbers.
// Zero raw hex literals: every colour is derived from theme.css tokens (color.ground, color.background, color.tag1..10).
import { useId, useMemo, useSyncExternalStore } from "react";
import { StyleSheet, View } from "react-native";
import Reanimated, { Extrapolation, interpolate, type SharedValue, useAnimatedStyle } from "react-native-reanimated";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";
import { hueOf } from "../../../app/shared/rows";
import { store } from "../../../app/shared/store";
import { INBOX, type Space } from "../../../app/shared/spaces";
import { computers, type ListedSpace, showing } from "../mac/mac";
import { color } from "../theme";

/** Active slide on the mobile list: Inbox ("__all__") or `${mac}:${space.id}` for a specific Space. */
export const INBOX_SPACE = "__all__";
const SPACE_KEY = "active-space";

function readActiveSpace(): string {
  try {
    return localStorage.getItem(SPACE_KEY) || INBOX_SPACE;
  } catch {
    return INBOX_SPACE;
  }
}

export const activeSpace = store(readActiveSpace());
activeSpace.subscribe(() => {
  try {
    localStorage.setItem(SPACE_KEY, activeSpace.get());
  } catch {}
});

/** The computer whose Inbox look shows: the picked one, on All computers the first whose Inbox was changed. */
const inboxMac = () =>
  showing.get() !== "all"
    ? showing.get()
    : Object.entries(computers.get()).find(([, { inbox }]) => inbox && (inbox.icon || inbox.colour != null || inbox.name !== INBOX.name))?.[0];

/** The Inbox's name, icon and colour as its settings on the computer have them. */
export function useInboxLook(): Space & { mac?: string } {
  useSyncExternalStore(showing.subscribe, showing.get);
  const mac = useSyncExternalStore(computers.subscribe, inboxMac);
  const look = useSyncExternalStore(computers.subscribe, () => (mac ? computers.get()[mac]?.inbox : undefined)) ?? INBOX;
  return useMemo(() => ({ ...look, mac }), [look, mac]);
}

/** What the Inbox's ground is tinted by: nothing till a colour is picked. */
const worn = (inbox: Space) => (inbox.colour == null ? null : inbox);

/** The 10 desktop Space/Project palette tokens in theme.css's exact order (matching rows.tsx TILES). */
export const TAG_COLORS: readonly string[] = Object.keys(color)
  .filter((name) => name.startsWith("tile") && name !== "tileInk")
  .map((name) => color[name]!);

/** A Space's place in TAG_COLORS: its picked colour, else its name's, as the desktop's tintOf. */
export const tintOf = (space: Pick<Space, "name" | "colour">) => space.colour ?? hueOf(space.name, TAG_COLORS.length);

/** A Space's colour. */
export function spaceTintColor(space: Pick<Space, "name" | "colour">): string {
  return TAG_COLORS[tintOf(space)] ?? TAG_COLORS[0]!;
}

function parseColor(input: string): [number, number, number] {
  const rgb = /rgba?\(\s*(\d+(?:\.\d+)?)[,\s]+(\d+(?:\.\d+)?)[,\s]+(\d+(?:\.\d+)?)/.exec(input);
  if (rgb) return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
  const clean = input.replace("#", "").trim();
  if (clean.length === 3) {
    return [parseInt(clean[0]! + clean[0]!, 16), parseInt(clean[1]! + clean[1]!, 16), parseInt(clean[2]! + clean[2]!, 16)];
  }
  if (clean.length >= 6) {
    return [parseInt(clean.slice(0, 2), 16), parseInt(clean.slice(2, 4), 16), parseInt(clean.slice(4, 6), 16)];
  }
  return [19, 19, 20];
}

function toHex(r: number, g: number, b: number): string {
  const c = (n: number) => Math.max(0, Math.min(255, Math.round(Number.isFinite(n) ? n : 0))).toString(16).padStart(2, "0");
  return `#${c(r)}${c(g)}${c(b)}`;
}

/** sRGB colour mix matching CSS sRGB mixing of a% over (100 - a)%. */
export function mixHex(a: string, b: string, pctA: number): string {
  const [ar, ag, ab] = parseColor(a);
  const [br, bg, bb] = parseColor(b);
  const t = Math.max(0, Math.min(1, pctA / 100));
  return toHex(ar * t + br * (1 - t), ag * t + bg * (1 - t), ab * t + bb * (1 - t));
}

function shadeHex(hex: string, pct: number): string {
  const [r, g, b] = parseColor(hex);
  const t = Math.max(0, Math.min(1, pct / 100));
  return toHex(r * t, g * t, b * t);
}

type Tinted = Pick<Space, "name" | "colour" | "intensity"> | null | undefined;

/** The desktop's --tint: graphite with none (the Inbox till it has a colour), else the space's colour eased into the ground, 45% of it at full intensity. */
const groundTint = (space: Tinted) => (space ? mixHex(spaceTintColor(space), color.ground, 0.45 * (space.intensity ?? 100)) : color.groundGraphite);

/** frame-ground's gradient, top to foot, and where each colour falls. */
export function groundStops(space: Tinted) {
  const tint = groundTint(space);
  return { top: shadeHex(tint, 54), mid: mixHex(tint, color.ground, 22), foot: mixHex(tint, color.ground, 5) };
}
const MID = 35;
const FOOT = 80;

/** The desktop's --tint-ground, for Thread and New chat pages. */
export const pageTint = (space: Tinted) => mixHex(groundTint(space), color.background, 8);

/** Full-bleed Space ground gradient flowing seamlessly from pixel 0 behind status bar & Dynamic Island (zero seam). */
export function SpaceGround({ space }: { space: Tinted }) {
  const gradId = useId();
  const stops = groundStops(space);
  return (
    <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: stops.foot }]}>
      <Svg style={StyleSheet.absoluteFill} width="100%" height="100%" preserveAspectRatio="none">
        <Defs>
          <LinearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0" stopColor={stops.top} />
            <Stop offset={MID / 100} stopColor={stops.mid} />
            <Stop offset={FOOT / 100} stopColor={stops.foot} />
          </LinearGradient>
        </Defs>
        <Rect x="0" y="0" width="100%" height="100%" fill={`url(#${gradId})`} />
      </Svg>
    </View>
  );
}

/** Smoothly crossfading layer driven by horizontal pager `progress` (0 = Inbox, 1..N = Spaces). */
function GroundLayer({ space, index, progress }: { space: Space | null; index: number; progress: SharedValue<number> }) {
  const anim = useAnimatedStyle(() => ({
    opacity: interpolate(progress.value, [index - 1, index, index + 1], [0, 1, 0], Extrapolation.CLAMP),
  }));
  return (
    <Reanimated.View pointerEvents="none" style={[StyleSheet.absoluteFill, anim]}>
      <SpaceGround space={space} />
    </Reanimated.View>
  );
}

/** Real-time 120fps crossfading Space ground behind the swipeable pager (matches desktop smooth space tint transition). */
export function SpaceGroundPager({ slides, progress }: { slides: readonly (ListedSpace | null)[]; progress: SharedValue<number> }) {
  const inbox = worn(useInboxLook());
  return (
    <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: color.ground }]}>
      {slides.map((space, index) => (
        <GroundLayer key={space ? `${space.mac}:${space.id}` : INBOX_SPACE} space={space ?? inbox} index={index} progress={progress} />
      ))}
    </View>
  );
}

/** Resolves the active Space (the Inbox: its look, or null with no colour) from `activeSpace` + `computers` with narrow subscriptions. */
export function useActiveSpace(): Pick<Space, "name" | "colour" | "intensity"> | null {
  const key = useSyncExternalStore(activeSpace.subscribe, activeSpace.get);
  const inbox = useInboxLook();
  const found = useSyncExternalStore(computers.subscribe, () => {
    if (key === INBOX_SPACE) return null;
    const at = key.indexOf(":");
    if (at <= 0) return null;
    const [mk, sid] = [key.slice(0, at), key.slice(at + 1)];
    return computers.get()[mk]?.spaces?.find((s) => s.id === sid) ?? null;
  });
  if (key === INBOX_SPACE) return worn(inbox);
  const at = key.indexOf(":");
  if (at <= 0) return null;
  return found ?? (key.slice(at + 1) === "main" ? { name: "Default", colour: 4, intensity: 100 } : null);
}

/**
 * `SpaceGround`'s gradient for the selected Space / Inbox as a ScrollView's own background (Settings' pages): a view laid
 * behind it would be the screen's first, and react-native-screens looks for the ScrollView only there. `top`: its colour
 * under the bar, for the rows' fade there.
 */
export function useActiveGround() {
  const stops = groundStops(useActiveSpace());
  const image = `linear-gradient(180deg, ${stops.top} 0%, ${stops.mid} ${MID}%, ${stops.foot} ${FOOT}%)`;
  return { top: stops.top, style: { backgroundColor: stops.foot, experimental_backgroundImage: image } };
}

/** Full-bleed Space ground automatically matching the currently selected Space / Inbox (used by Drawer). */
export function ActiveSpaceGround() {
  const space = useActiveSpace();
  return <SpaceGround space={space} />;
}
