// Space tint & frame-ground gradients matching desktop app/ui/src/theme.css (lines 1919-1961, 3009-3016).
// Zero raw hex literals: every colour is derived from theme.css tokens (color.ground, color.background, color.tag1..10).
import { useId, useSyncExternalStore } from "react";
import { StyleSheet, useWindowDimensions, View } from "react-native";
import Reanimated, { Extrapolation, interpolate, type SharedValue, useAnimatedStyle } from "react-native-reanimated";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";
import { store } from "../../../app/shared/store";
import type { Space } from "../../../app/shared/spaces";
import { computers } from "../mac/mac";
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

/** The 10 desktop Space/Project palette tokens in theme.css's exact order (matching rows.tsx TILES). */
export const TAG_COLORS: readonly string[] = Object.keys(color)
  .filter((name) => name.startsWith("tile") && name !== "tileInk")
  .map((name) => color[name]!);

export function hashName(name: string): number {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) | 0;
  return Math.abs(h) % TAG_COLORS.length;
}

/** Resolve a Space's base tag colour token (matching desktop tintOf). */
export function spaceTintColor(space: Pick<Space, "name" | "colour">): string {
  const idx = typeof space.colour === "number" && space.colour >= 0 && space.colour < TAG_COLORS.length ? space.colour : hashName(space.name);
  return TAG_COLORS[idx]!;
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

/**
 * Exact desktop frame-ground stops (app/ui/src/theme.css lines 1919-1961):
 * - Inbox / intensity 0: graphite-lifted dark ground fading cleanly to --color-ground.
 * - Tinted Space: top wash -> mid wash -> deep dark foot, scaled by space.intensity (0..100, default 100).
 */
export function groundStops(space: Pick<Space, "name" | "colour" | "intensity"> | null | undefined) {
  const ground = color.ground;
  const graphite = color.groundGraphite;
  const intensity = space ? (space.intensity ?? 100) / 100 : 0;
  if (!space || intensity <= 0.01) {
    return {
      top: mixHex(graphite, ground, 22),
      mid: mixHex(graphite, ground, 14),
      low: mixHex(graphite, ground, 5),
      foot: ground,
    };
  }
  const tint = spaceTintColor(space);
  const deep = shadeHex(tint, 54);
  return {
    top: mixHex(deep, ground, 44 * intensity),
    mid: mixHex(deep, ground, 24 * intensity),
    low: mixHex(deep, ground, 10 * intensity),
    foot: mixHex(deep, ground, 4 * intensity),
  };
}

/** Exact desktop --tint-ground for Thread / New chat pages: 3% space tint over --color-background. */
export function pageTint(space: Pick<Space, "name" | "colour" | "intensity"> | null | undefined): string {
  if (!space) return color.background;
  const intensity = (space.intensity ?? 100) / 100;
  if (intensity <= 0.01) return color.background;
  return mixHex(spaceTintColor(space), color.background, 3 * intensity);
}

/** Full-bleed Space ground gradient flowing seamlessly from pixel 0 behind status bar & Dynamic Island (zero seam). */
export function SpaceGround({ space }: { space: Pick<Space, "name" | "colour" | "intensity"> | null | undefined }) {
  const gradId = useId();
  const stops = groundStops(space);
  return (
    <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: stops.foot }]}>
      <Svg style={StyleSheet.absoluteFill} width="100%" height="100%" preserveAspectRatio="none">
        <Defs>
          <LinearGradient id={gradId} x1="0.15" y1="0" x2="0.85" y2="1">
            <Stop offset="0" stopColor={stops.top} />
            <Stop offset="0.34" stopColor={stops.mid} />
            <Stop offset="0.68" stopColor={stops.low} />
            <Stop offset="1" stopColor={stops.foot} />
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
export function SpaceGroundPager({ slides, progress }: { slides: readonly (Space | null)[]; progress: SharedValue<number> }) {
  return (
    <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: color.ground }]}>
      {slides.map((space, index) => (
        <GroundLayer key={space ? space.id : "__inbox__"} space={space} index={index} progress={progress} />
      ))}
    </View>
  );
}

/** Resolves the active Space (or null for Inbox) from `activeSpace` + `computers` with narrow subscriptions. */
export function useActiveSpace(): Pick<Space, "name" | "colour" | "intensity"> | null {
  const key = useSyncExternalStore(activeSpace.subscribe, activeSpace.get);
  const found = useSyncExternalStore(computers.subscribe, () => {
    if (key === INBOX_SPACE) return null;
    const at = key.indexOf(":");
    if (at <= 0) return null;
    const [mk, sid] = [key.slice(0, at), key.slice(at + 1)];
    return computers.get()[mk]?.spaces?.find((s) => s.id === sid) ?? null;
  });
  if (key === INBOX_SPACE) return null;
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
  const { width, height } = useWindowDimensions();
  // The Svg's line, from 15% of the top edge to 85% of the bottom one, as a CSS angle and the places its stops fall on it.
  const run = 0.7 * width;
  const whole = run * width + height * height;
  const at = (stop: number) => `${(100 * (0.15 * width * run + stop * (run * run + height * height))) / whole}%`;
  const image = `linear-gradient(${180 - (Math.atan2(run, height) * 180) / Math.PI}deg, ${stops.top} ${at(0)}, ${stops.mid} ${at(0.34)}, ${stops.low} ${at(0.68)}, ${stops.foot} ${at(1)})`;
  return { top: stops.top, style: { backgroundColor: stops.foot, experimental_backgroundImage: image } };
}

/** Full-bleed Space ground automatically matching the currently selected Space / Inbox (used by Drawer). */
export function ActiveSpaceGround() {
  const space = useActiveSpace();
  return <SpaceGround space={space} />;
}
