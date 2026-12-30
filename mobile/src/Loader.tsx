// The phone's loader, matching desktop's #splash & IntroMark (app/ui/index.html, splash.tsx, onboarding/mark.tsx, app/shared/brand-mark.ts):
// starts at the exact 56pt white 15-stripe mark on --color-ground where the native splash screen leaves off,
// softly brings in the desktop's graphite ambient pools, sweeps left to right across the 10 project colours
// on a 4.6s loop, and fades out smoothly (120ms hold + 220ms ease-out, matching --splash-hold / --splash-reveal).
import { useEffect, useId, useMemo, useState } from "react";
import { ActivityIndicator, type ActivityIndicatorProps, StyleSheet, Text, View } from "react-native";
import Reanimated, { Easing, type SharedValue, cancelAnimation, useAnimatedStyle, useSharedValue, withDelay, withRepeat, withTiming } from "react-native-reanimated";
import Svg, { Defs, RadialGradient, Rect, Stop } from "react-native-svg";
import { COLUMN_GAP, CORE_BARS, CORE_RADIUS, FIRST_COLUMN_X, STRIPES } from "../../app/shared/brand-mark";
import { PROJECT_SPECTRUM } from "../../app/shared/projects";
import { store } from "../../app/shared/store";
import { BrigadierMark } from "./BrandMark";
import { Shimmer, useStill } from "./compose/motion";
import { mixHex } from "./lists/ground";
import { color, colorOf, space } from "./theme";

export { useStill };
/** Home waits on its computer: the big loader covers the whole app, as the launch screen left it [D20]. */
export const covering = store(false);

/** Matches app.json's expo-splash-screen imageWidth so Splash -> Loader -> Intro never shifts a single pixel. */
export const SPLASH_MARK_SIZE = 56;

const LOOP_S = 4.6;
// Desktop #splash hold + reveal timings (theme.css --splash-hold / --splash-reveal).
const SPLASH_HOLD_MS = 120;
const SPLASH_REVEAL_MS = 220;

// Graphite backdrop tones matching desktop #splash & Intro (derived from --color-ground-graphite & --color-ground).
const BG_LIGHT = mixHex(color.groundGraphite, color.ground, 68);
const BG_MID = mixHex(color.groundGraphite, color.ground, 34);

/** The 10 desktop project spectrum colours in hue order, mapped across the 15 columns. */
export const SPECTRUM_COLORS: readonly string[] = PROJECT_SPECTRUM.map((name) => colorOf(`tile-${name.toLowerCase()}`));

function spectrumAt(pos: number): string {
  const scaled = pos * (SPECTRUM_COLORS.length - 1);
  const idx = Math.min(SPECTRUM_COLORS.length - 2, Math.floor(scaled));
  return mixHex(SPECTRUM_COLORS[idx + 1]!, SPECTRUM_COLORS[idx]!, (scaled - idx) * 100);
}

const COLUMN_COLORS: readonly string[] = STRIPES.map((_, i) => spectrumAt(i / (STRIPES.length - 1)));

function segWorklet(t: number, a: number, b: number): number {
  "worklet";
  return Math.min(1, Math.max(0, (t - a) / (b - a)));
}

type Sweep = { clock: SharedValue<number>; loop: boolean; still: boolean; sweepAt: number; drainAt: number };

/** How far a column's colour is in, as the sweep passes it. */
function useTint(column: number, { clock, loop, still, sweepAt, drainAt }: Sweep) {
  const pos = column / (STRIPES.length - 1);
  return useAnimatedStyle(() => {
    if (still) return { opacity: 0 };
    const t = clock.value;
    const turn = loop ? t % LOOP_S : t;
    const sweepStart = loop ? 0.18 + pos * 0.45 : sweepAt + pos * 0.45;
    const drainStart = loop ? LOOP_S / 2 + pos * 0.45 : drainAt + pos * 0.38;
    const lit = segWorklet(turn, sweepStart, sweepStart + 0.22) * (1 - segWorklet(turn, drainStart, drainStart + 0.28));
    return { opacity: lit };
  });
}

/** One column's share of the solid core, in that column's colour. */
function CoreSlice({ left, width, tint, column, ...sweep }: { left: number; width: number; tint: string; column: number } & Sweep) {
  const tintStyle = useTint(column, sweep);
  return <Reanimated.View style={[{ position: "absolute", left, top: 0, bottom: 0, width, backgroundColor: tint }, tintStyle]} />;
}

/** One column bar (thin stripe or core bar) running at 120fps on the UI thread. */
function Bar({
  left,
  top,
  width,
  height,
  tint,
  column,
  coreIndex,
  clock,
  loop,
  still,
  sweepAt,
  drainAt,
}: {
  left: number;
  top: number;
  width: number;
  height: number;
  tint: string;
  column: number;
  coreIndex: number;
} & Sweep) {
  const pos = column / (STRIPES.length - 1);
  const amp = coreIndex >= 0 ? 0.1 : 0.22;
  const phase = coreIndex >= 0 ? coreIndex * 0.6 - 1.2 : column * 0.5;

  const barStyle = useAnimatedStyle(() => {
    if (still) return { transform: [{ scaleY: 1 }] };
    const t = clock.value;
    const turn = loop ? t % LOOP_S : t;
    const sweepStart = loop ? 0.18 + pos * 0.45 : sweepAt + pos * 0.45;
    const drainStart = loop ? LOOP_S / 2 + pos * 0.45 : drainAt + pos * 0.38;
    const lit = segWorklet(turn, sweepStart, sweepStart + 0.22) * (1 - segWorklet(turn, drainStart, drainStart + 0.28));
    const wave = loop ? lit : segWorklet(t, sweepAt - 0.18, sweepAt + 0.05) * (1 - segWorklet(t, drainAt, drainAt + 0.6));
    const scaleY = 1 + wave * amp * Math.sin(t * 6.5 - phase);
    return { transform: [{ scaleY }] };
  });

  const tintStyle = useTint(column, { clock, loop, still, sweepAt, drainAt });

  const radius = width / 2;
  return (
    <Reanimated.View style={[{ position: "absolute", left, top, width, height, borderRadius: radius, backgroundColor: color.introWhite, overflow: "hidden" }, barStyle]}>
      <Reanimated.View style={[StyleSheet.absoluteFill, { backgroundColor: tint, borderRadius: radius }, tintStyle]} />
    </Reanimated.View>
  );
}

/**
 * Desktop's exact IntroMark (15 thin stripes + 11 core bars round a solid core) rendered natively on UI thread:
 * starts pure white on frame 0 (matching native splash.png), waves and sweeps left to right across
 * the 10 project colours, then drains cleanly back to white.
 */
export function SpectrumMark({
  size,
  loop = true,
  clock: externalClock,
  still: forceStill = false,
  sweepAt = 0,
  drainAt = LOOP_S / 2,
}: {
  size: number;
  loop?: boolean;
  /** Optional external clock (seconds) driven by Intro; when omitted, runs its own 4.6s loop. */
  clock?: SharedValue<number>;
  still?: boolean;
  sweepAt?: number;
  drainAt?: number;
}) {
  const reduced = useStill();
  const still = reduced || forceStill;
  const internalClock = useSharedValue(0);
  const clock = externalClock ?? internalClock;

  useEffect(() => {
    if (externalClock || still) {
      cancelAnimation(internalClock);
      internalClock.value = 0;
      return;
    }
    internalClock.value = 0;
    internalClock.value = withRepeat(withTiming(LOOP_S, { duration: LOOP_S * 1000, easing: Easing.linear }), -1, false);
    return () => cancelAnimation(internalClock);
  }, [externalClock, still, internalClock]);

  const bars = useMemo(() => {
    const u = size / 256;
    const out: { key: string; left: number; top: number; width: number; height: number; tint: string; column: number; coreIndex: number }[] = [];
    let coreIdx = 0;
    for (let i = 0; i < STRIPES.length; i++) {
      const cx = (FIRST_COLUMN_X + i * COLUMN_GAP) * u;
      const thinW = Math.max(1.2, 4.4 * u);
      const thinH = STRIPES[i]! * u;
      out.push({ key: `t${i}`, left: cx - thinW / 2, top: (size - thinH) / 2, width: thinW, height: thinH, tint: COLUMN_COLORS[i]!, column: i, coreIndex: -1 });
      const coreH = CORE_BARS[i]! * u;
      if (coreH > 0) {
        const coreW = Math.max(2, 9.6 * u);
        out.push({ key: `c${i}`, left: cx - coreW / 2, top: (size - coreH) / 2, width: coreW, height: coreH, tint: COLUMN_COLORS[i]!, column: i, coreIndex: coreIdx++ });
      }
    }
    return out;
  }, [size]);

  const u = size / 256;
  const core = CORE_RADIUS * u;
  const sweep = { clock, loop, still, sweepAt, drainAt };
  return (
    <View style={{ width: size, height: size }}>
      {bars.map((b) => (
        <Bar
          key={b.key}
          left={b.left}
          top={b.top}
          width={b.width}
          height={b.height}
          tint={b.tint}
          column={b.column}
          coreIndex={b.coreIndex}
          {...sweep}
        />
      ))}
      {/* Over the bars, so none of their edges shows through it. */}
      <View style={{ position: "absolute", left: size / 2 - core, top: size / 2 - core, width: core * 2, height: core * 2, borderRadius: core, backgroundColor: color.introWhite, overflow: "hidden" }}>
        {STRIPES.map((_, i) => {
          const left = (FIRST_COLUMN_X + (i - 0.5) * COLUMN_GAP) * u - (size / 2 - core);
          const width = COLUMN_GAP * u;
          return left + width > 0 && left < core * 2 && <CoreSlice key={i} left={left} width={width} tint={COLUMN_COLORS[i]!} column={i} {...sweep} />;
        })}
      </View>
    </View>
  );
}

/** The Brigadier mark: desktop's spectrum-sweeping IntroMark at full sizes, crisp small-cut SVG under 28pt. */
export function Mark({ size }: { size: number }) {
  const still = useStill();
  const pulse = useSharedValue(0);
  useEffect(() => {
    if (size >= 28 || still) {
      cancelAnimation(pulse);
      pulse.value = 0;
      return;
    }
    pulse.value = withRepeat(withTiming(1, { duration: 900, easing: Easing.inOut(Easing.sin) }), -1, true);
    return () => cancelAnimation(pulse);
  }, [size, still, pulse]);

  const smallAnim = useAnimatedStyle(() => ({
    opacity: still ? 1 : 1 - pulse.value * 0.4,
    transform: [{ scale: still ? 1 : 1 + pulse.value * 0.04 }],
  }));

  if (size >= 28) return <SpectrumMark size={size} loop />;
  return (
    <Reanimated.View style={smallAnim}>
      <BrigadierMark width={size} height={size} color={color.foreground} />
    </Reanimated.View>
  );
}

/** Subtle graphite ambient glow fading in softly over --color-ground so frame 0 matches native splash seamlessly. */
function LoaderBackdrop() {
  const id = useId();
  const still = useStill();
  const glow = useSharedValue(0);
  useEffect(() => {
    if (still) {
      glow.value = 0.55;
      return;
    }
    glow.value = withTiming(0.65, { duration: 480, easing: Easing.out(Easing.cubic) });
    return () => cancelAnimation(glow);
  }, [still, glow]);
  const glowStyle = useAnimatedStyle(() => ({ opacity: glow.value }));
  return (
    <Reanimated.View pointerEvents="none" style={[StyleSheet.absoluteFill, glowStyle]}>
      <Svg style={StyleSheet.absoluteFill} width="100%" height="100%" preserveAspectRatio="none">
        <Defs>
          <RadialGradient id={`${id}-l1`} cx="22%" cy="24%" r="62%">
            <Stop offset="0%" stopColor={BG_LIGHT} stopOpacity={0.36} />
            <Stop offset="55%" stopColor={BG_MID} stopOpacity={0.16} />
            <Stop offset="100%" stopColor={color.ground} stopOpacity={0} />
          </RadialGradient>
          <RadialGradient id={`${id}-l2`} cx="82%" cy="76%" r="58%">
            <Stop offset="0%" stopColor={BG_MID} stopOpacity={0.32} />
            <Stop offset="100%" stopColor={color.ground} stopOpacity={0} />
          </RadialGradient>
        </Defs>
        <Rect x="0" y="0" width="100%" height="100%" fill={`url(#${id}-l1)`} />
        <Rect x="0" y="0" width="100%" height="100%" fill={`url(#${id}-l2)`} />
      </Svg>
    </Reanimated.View>
  );
}

/** The big loader, matching native splash & desktop #splash: 56pt spectrum mark at exact screen center on --color-ground. */
export function Loader({ words, transparent }: { words?: string; transparent?: boolean }) {
  return (
    <View accessibilityRole="progressbar" accessibilityLabel={words ?? "Loading"} style={[st.fill, transparent && { backgroundColor: "transparent" }]}>
      {!transparent ? <LoaderBackdrop /> : null}
      <View style={st.markBox}>
        <Mark size={SPLASH_MARK_SIZE} />
      </View>
      {words && <View style={st.under}><Shimmer style={st.words}>{words}</Shimmer></View>}
    </View>
  );
}

/** Full-screen launch/connecting cover that fades out smoothly (120ms hold + 220ms ease-out) instead of hard-cutting. */
export function CoverLoader({ visible, words }: { visible: boolean; words?: string }) {
  const still = useStill();
  const [mounted, setMounted] = useState(visible);
  const opacity = useSharedValue(visible ? 1 : 0);

  useEffect(() => {
    if (visible) {
      setMounted(true);
      cancelAnimation(opacity);
      opacity.value = 1;
      return;
    }
    if (!mounted) return;
    if (still) {
      opacity.value = 0;
      setMounted(false);
      return;
    }
    opacity.value = withDelay(SPLASH_HOLD_MS, withTiming(0, { duration: SPLASH_REVEAL_MS, easing: Easing.out(Easing.cubic) }));
    const timer = setTimeout(() => setMounted(false), SPLASH_HOLD_MS + SPLASH_REVEAL_MS + 20);
    return () => clearTimeout(timer);
  }, [visible, mounted, still, opacity]);

  const anim = useAnimatedStyle(() => ({ opacity: opacity.value }));
  if (!mounted) return null;
  return (
    <Reanimated.View style={[StyleSheet.absoluteFill, st.cover, anim]} pointerEvents={visible ? "auto" : "none"}>
      <Loader words={words} />
    </Reanimated.View>
  );
}

/** The small one, beside its words, while a computer comes back. */
export const Connecting = ({ words }: { words: string }) => (
  <View style={st.small}>
    <Mark size={14} />
    <Text style={st.smallWords}>{words}</Text>
  </View>
);

/** One in-place wait, with a still indicator under Reduce Motion. */
export function Spinning({ words, style, ...props }: ActivityIndicatorProps & { words?: string }) {
  const still = useStill();
  return (
    <View accessible accessibilityRole="progressbar" accessibilityLabel={words ?? props.accessibilityLabel ?? "Loading"} style={[st.spinning, style]}>
      <ActivityIndicator color={color.mutedForeground} {...props} animating={!still} hidesWhenStopped={false} />
      {words && <Text style={st.smallWords}>{words}</Text>}
    </View>
  );
}

/** Quiet placeholder rows; no shimmer, including under Reduce Motion. */
export function Skeleton({ rows = 4, words = "Loading" }: { rows?: number; words?: string }) {
  return (
    <View accessible accessibilityRole="progressbar" accessibilityLabel={words} pointerEvents="none" style={st.skeleton}>
      {Array.from({ length: rows }, (_, i) => (
        <View key={i} style={st.bars}>
          <View style={[st.bar, { width: i % 2 ? "55%" : "70%" }]} />
          <View style={[st.bar, st.short]} />
        </View>
      ))}
    </View>
  );
}

const st = StyleSheet.create({
  // Exact desktop --color-ground matching native splash screen.
  fill: { backgroundColor: color.ground, flex: 1, alignItems: "center", justifyContent: "center" },
  cover: { zIndex: 90 },
  markBox: { width: SPLASH_MARK_SIZE, height: SPLASH_MARK_SIZE, alignItems: "center", justifyContent: "center" },
  skeleton: { alignSelf: "stretch", padding: space(4), gap: space(6) },
  bars: { gap: space(2) },
  bar: { height: space(3), borderRadius: space(1), backgroundColor: color.fillHover },
  short: { width: "35%", height: space(2), backgroundColor: color.fill },
  under: { position: "absolute", top: "50%", marginTop: 70 },
  words: { fontSize: 15, color: color.mutedForeground },
  spinning: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: space(2) },
  small: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 8, paddingVertical: 6 },
  smallWords: { fontSize: 13, color: color.mutedForeground },
});
