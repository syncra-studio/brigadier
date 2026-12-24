// Space tint & ground gradients: the desktop's frame-ground, [data-tint] and space-tint (app/ui/src/theme.css), in numbers.
// Zero raw hex literals: every colour is derived from theme.css tokens (color.ground, color.background, color.tag1..10).
import { useId, useMemo, useSyncExternalStore } from "react";
import { StyleSheet, View } from "react-native";
import Reanimated, { Extrapolation, interpolate, type SharedValue, useAnimatedStyle } from "react-native-reanimated";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";
import { store } from "../../../app/shared/store";
import { tintOf } from "../../../app/shared/sidebar";
import { ALL_SPACES, type AllSpaces, type Space } from "../../../app/shared/spaces";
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
/** The last of the user's own spaces shown, where new things go from All spaces. */
let last = "";
try {
  last = localStorage.getItem("last-space") ?? "";
} catch {}
export const ownSpace = () => (activeSpace.get() === INBOX_SPACE ? last : activeSpace.get());
activeSpace.subscribe(() => {
  last = ownSpace();
  try {
    localStorage.setItem(SPACE_KEY, activeSpace.get());
    localStorage.setItem("last-space", last);
  } catch {}
});

/** All spaces' look till a computer says its own; one that still calls it the Inbox sends that with no icon. */
const INBOX: Space = { id: ALL_SPACES, name: "All spaces", icon: "glyph:Spaces", colour: 4, view: "projects" };
const changed = ({ name, icon, colour, intensity, hue, depth, view, folded, hidden_live }: Space) =>
  ((name !== INBOX.name || icon !== INBOX.icon || colour !== INBOX.colour) && (name !== "Inbox" || Boolean(icon) || colour != null)) || view === "inbox" || Boolean(folded || hue != null || depth || hidden_live?.length) || (intensity ?? 100) !== 100;

/** The computer whose Inbox look shows: the picked one, on All computers the first whose Inbox was changed. */
const inboxMac = () =>
  showing.get() !== "all"
    ? showing.get()
    : Object.entries(computers.get()).find(([, { inbox }]) => inbox && changed(inbox))?.[0];

/** The Inbox's name, icon and colour as its settings on the computer have them. */
export function useInboxLook(): Space & { mac?: string } {
  useSyncExternalStore(showing.subscribe, showing.get);
  const mac = useSyncExternalStore(computers.subscribe, inboxMac);
  const look = useSyncExternalStore(computers.subscribe, () => (mac ? computers.get()[mac]?.inbox : undefined)) ?? INBOX;
  return useMemo(() => ({ ...look, mac }), [look, mac]);
}

/** The computers shown that All spaces can be changed on: connected, and new enough to have it. */
export const allSpacesMacs = () => Object.entries(computers.get()).flatMap(([pk, { ready, inbox }]) => (ready && inbox && (showing.get() === "all" || showing.get() === pk) ? [pk] : []));
/** Removed on every computer that can say so now, else as last heard; one too old to have it says nothing. */
function allOff() {
  const its = Object.entries(computers.get()).flatMap(([pk, each]) => (each.inbox && (showing.get() === "all" || showing.get() === pk) ? [each] : []));
  const now = its.some((each) => each.ready) ? its.filter((each) => each.ready) : its;
  return now.length > 0 && now.every(({ inbox }: { inbox?: AllSpaces }) => inbox?.off);
}
/** All spaces, the list's first slide; null once removed. */
export function useAllSpaces(): ListedSpace | null {
  const look = useInboxLook();
  const off = useSyncExternalStore(computers.subscribe, allOff);
  return useMemo(() => (off ? null : { ...look, mac: look.mac ?? "" }), [look, off]);
}

/** What the Inbox's ground is tinted by: nothing till a colour is picked. */
const worn = (inbox: Space) => (inbox.colour == null ? null : inbox);

/** The 10 desktop Space/Project palette tokens in theme.css's exact order (matching rows.tsx TILES). */
export const TAG_COLORS: readonly string[] = Object.keys(color)
  .filter((name) => name.startsWith("tile") && name !== "tileInk")
  .map((name) => color[name]!);

/** A Space's place in TAG_COLORS: its picked colour, else its name's (shared/sidebar.ts). */
export { tintOf };

/** A Space's colour: its tile's. */
export function spaceTintColor(space: Pick<Space, "name" | "colour">): string {
  return TAG_COLORS[tintOf(space)] ?? TAG_COLORS[0]!;
}

/** theme.css's [data-tint="own"]: a hue of its own at the tiles' calm lightness (0.8) and chroma (0.13). */
function ownHue(hue: number): string {
  const [a, b] = [0.13 * Math.cos((hue * Math.PI) / 180), 0.13 * Math.sin((hue * Math.PI) / 180)];
  const [l, m, s] = [0.8 + 0.3963377774 * a + 0.2158037573 * b, 0.8 - 0.1055613458 * a - 0.0638541728 * b, 0.8 - 0.0894841775 * a - 1.291485548 * b].map((x) => x ** 3) as [number, number, number];
  const lit = (x: number) => 255 * (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055);
  return toHex(lit(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s), lit(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s), lit(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s));
}

/** The colour a space tints with, theme.css's --tint-shade: its own hue or its tile, mixed into black by its depth, up to half. */
const shadeOf = (space: NonNullable<Tinted>) => shadeHex(space.hue != null ? ownHue(space.hue) : spaceTintColor(space), 100 - 0.5 * (space.depth ?? 0));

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

type Tinted = Pick<Space, "name" | "colour" | "intensity"> & Partial<Pick<Space, "hue" | "depth">> | null | undefined;

/** The desktop's --tint: graphite with none (the Inbox till it has a colour), else the space's colour eased into the ground, 45% of it at full intensity. */
const groundTint = (space: Tinted) => (space ? mixHex(shadeOf(space), color.ground, 0.45 * (space.intensity ?? 100)) : color.groundGraphite);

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
export function useActiveSpace(): Tinted {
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
