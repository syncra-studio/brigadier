// Desktop-style cinematic intro with the welcome soundtrack (intro only, no onboarding or button):
// 1. Feathered graphite orb fades in at 0.5s and swells through the musical build-up
// 2. Orb bursts right on the beat drop at 4.80s as Brigadier's 15-stripe mark lands
// 3. One beat later (89 BPM) the bars light up left-to-right across the 10 project colours, then drain to white as the mark glides up
// 4. "Brigadier, / at your command." glides in word by word over a softly drifting project-colour wash
// 5. After a brief beat to read the headline, the overlay fades straight into the app while the music fades out gently.
// Tapping anywhere during playback skips straight into the app.
import { createAudioPlayer, setAudioModeAsync, type AudioPlayer } from "expo-audio";
import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { Pressable, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import Reanimated, { Easing, type SharedValue, cancelAnimation, interpolate, useAnimatedStyle, useSharedValue, withRepeat, withTiming } from "react-native-reanimated";
import Svg, { Defs, RadialGradient, Rect, Stop } from "react-native-svg";
import { store } from "../../app/shared/store";
import { haptic } from "./haptics";
import { SPECTRUM_COLORS, SPLASH_MARK_SIZE, SpectrumMark, useStill } from "./Loader";
import { mixHex } from "./lists/ground";
import { color, fontWeight, space } from "./theme";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const WELCOME_SOUND = require("../assets/welcome-sound.m4a") as number;

const SEEN_KEY = "intro-seen";
const SOUND_WAIT_MS = 1500;
const SKIP_FADE_MS = 600;
const OUTRO_FADE_MS = 1600;
const EXIT_VISUAL_MS = 550;

function hasSeenIntro(): boolean {
  try {
    return localStorage.getItem(SEEN_KEY) === "1";
  } catch {
    return true;
  }
}

function markIntroSeen(): void {
  try {
    localStorage.setItem(SEEN_KEY, "1");
  } catch {}
}

/** Whether the intro overlay is currently showing (automatically shown on first launch). */
export const introOpen = store(!hasSeenIntro());

// Exact desktop audio-synced timeline (seconds from track start; beat drop at 4.80s, 89 BPM).
const INTRO_DROP = 4.8;
const INTRO_BEAT = 60 / 89;
const T = {
  // Native splash handoff: 56pt white mark sits at exact screen center on frame 0 and melts directly into the emerging orb.
  splashOut: [0.12, 1.05] as const,
  orbIn: [0.22, 1.35] as const,
  bloom: [INTRO_DROP - 0.18, INTRO_DROP] as const,
  haze: [INTRO_DROP, INTRO_DROP + 0.8] as const,
  markIn: [INTRO_DROP, INTRO_DROP + 0.22] as const,
  sweep: INTRO_DROP + INTRO_BEAT,
  markUp: [6.6, 7.5] as const,
  words: 7.6,
  wordGap: 0.26,
  wordDur: 0.75,
  // Words finish at 7.6 + 4*0.26 + 0.75 = 9.39s; hold briefly, then transition straight into the app.
  leave: 10.35,
  end: 11.0,
} as const;

// Graphite pool & feathered orb tones derived from desktop theme tokens (--color-ground, --color-ground-graphite, --color-foreground).
const BG_LIGHT = mixHex(color.groundGraphite, color.ground, 68);
const BG_MID = mixHex(color.groundGraphite, color.ground, 34);
const ORB_CORE = mixHex(color.foreground, color.groundGraphite, 88);
const ORB_MID = mixHex(color.foreground, color.groundGraphite, 42);
const ORB_EDGE = mixHex(color.groundGraphite, color.ground, 62);

function seg(t: number, a: number, b: number): number {
  "worklet";
  return Math.min(1, Math.max(0, (t - a) / (b - a)));
}

function easeOutCubic(x: number): number {
  "worklet";
  return 1 - (1 - x) * (1 - x) * (1 - x);
}

function easeInOutCubic(x: number): number {
  "worklet";
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
}

/** Smoothly fades `player` volume to 0 over `durationMs`, then pauses and releases it. */
function fadeOutPlayer(player: AudioPlayer, durationMs: number): () => void {
  const startVol = Math.max(0, Math.min(1, player.volume ?? 1));
  const steps = Math.max(1, Math.round(durationMs / 40));
  let step = 0;
  const interval = setInterval(() => {
    step++;
    const next = startVol * Math.max(0, 1 - step / steps);
    try {
      player.volume = next;
    } catch {}
    if (step >= steps) {
      clearInterval(interval);
      try {
        player.pause();
        player.remove();
      } catch {}
    }
  }, 40);
  return () => clearInterval(interval);
}

/** Ambient glowing colour pools cycling through the desktop's 10 project colours behind the hero. */
function AmbientWash({ clock, drift, still }: { clock: SharedValue<number>; drift: SharedValue<number>; still: boolean }) {
  const id = useId();
  const [colourIdx, setColourIdx] = useState(0);
  useEffect(() => {
    if (still) return;
    const timer = setInterval(() => setColourIdx((n) => (n + 1) % SPECTRUM_COLORS.length), Math.round(2 * INTRO_BEAT * 1000));
    return () => clearInterval(timer);
  }, [still]);

  const primary = SPECTRUM_COLORS[colourIdx]!;
  const secondary = SPECTRUM_COLORS[(colourIdx + 3) % SPECTRUM_COLORS.length]!;

  const washStyle = useAnimatedStyle(() => {
    const reveal = still ? 1 : easeOutCubic(seg(clock.value, T.words - 0.35, T.words + 2.2));
    const dx = still ? 0 : Math.sin(drift.value * Math.PI * 2) * 28;
    const dy = still ? 0 : Math.cos(drift.value * Math.PI * 2) * 20;
    return {
      opacity: 0.32 * reveal,
      transform: [{ translateX: dx }, { translateY: dy }],
    };
  });

  const basePoolsStyle = useAnimatedStyle(() => {
    const reveal = still ? 1 : easeOutCubic(seg(clock.value, T.bloom[0], T.haze[1]));
    return { opacity: 0.65 * reveal };
  });

  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      <Reanimated.View style={[StyleSheet.absoluteFill, basePoolsStyle]}>
        <Svg style={StyleSheet.absoluteFill} width="100%" height="100%" preserveAspectRatio="none">
          <Defs>
            <RadialGradient id={`${id}-g1`} cx="22%" cy="24%" r="62%">
              <Stop offset="0%" stopColor={BG_LIGHT} stopOpacity={0.38} />
              <Stop offset="55%" stopColor={BG_MID} stopOpacity={0.18} />
              <Stop offset="100%" stopColor={color.ground} stopOpacity={0} />
            </RadialGradient>
            <RadialGradient id={`${id}-g2`} cx="82%" cy="76%" r="58%">
              <Stop offset="0%" stopColor={BG_MID} stopOpacity={0.34} />
              <Stop offset="100%" stopColor={color.ground} stopOpacity={0} />
            </RadialGradient>
          </Defs>
          <Rect x="0" y="0" width="100%" height="100%" fill={`url(#${id}-g1)`} />
          <Rect x="0" y="0" width="100%" height="100%" fill={`url(#${id}-g2)`} />
        </Svg>
      </Reanimated.View>

      <Reanimated.View style={[st.washWrap, washStyle]}>
        <Svg style={StyleSheet.absoluteFill} width="100%" height="100%" preserveAspectRatio="none">
          <Defs>
            <RadialGradient id={`${id}-c1`} cx="35%" cy="32%" r="56%">
              <Stop offset="0%" stopColor={primary} stopOpacity={0.55} />
              <Stop offset="55%" stopColor={primary} stopOpacity={0.16} />
              <Stop offset="100%" stopColor={color.ground} stopOpacity={0} />
            </RadialGradient>
            <RadialGradient id={`${id}-c2`} cx="72%" cy="68%" r="54%">
              <Stop offset="0%" stopColor={secondary} stopOpacity={0.42} />
              <Stop offset="60%" stopColor={secondary} stopOpacity={0.1} />
              <Stop offset="100%" stopColor={color.ground} stopOpacity={0} />
            </RadialGradient>
          </Defs>
          <Rect x="0" y="0" width="100%" height="100%" fill={`url(#${id}-c1)`} />
          <Rect x="0" y="0" width="100%" height="100%" fill={`url(#${id}-c2)`} />
        </Svg>
      </Reanimated.View>
    </View>
  );
}

/** One word of the desktop headline ("Brigadier," / "at your command.") gliding softly into place. */
function RevealWord({ text, index, clock, still, dim = false }: { text: string; index: number; clock: SharedValue<number>; still: boolean; dim?: boolean }) {
  const start = T.words + index * T.wordGap;
  const end = start + T.wordDur;
  const anim = useAnimatedStyle(() => {
    if (still) return { opacity: 1, transform: [{ translateY: 0 }] };
    const p = easeOutCubic(seg(clock.value, start, end));
    return {
      opacity: p,
      transform: [{ translateY: interpolate(p, [0, 1], [14, 0]) }],
    };
  });

  return (
    <Reanimated.Text style={[st.title, dim && st.titleSub, anim]}>
      {text}
    </Reanimated.Text>
  );
}

/** Full-screen intro overlay matching desktop's welcome intro & soundtrack, transitioning directly into the app on finish. */
export function Intro({ disabled = false }: { disabled?: boolean }) {
  const open = useSyncExternalStore(introOpen.subscribe, introOpen.get);
  const still = useStill();
  const { width, height } = useWindowDimensions();
  const id = useId();
  const [leaving, setLeaving] = useState(false);

  const clock = useSharedValue(0);
  const drift = useSharedValue(0);
  const overlayOpacity = useSharedValue(1);
  // Exact offset from resting mark center to full-screen geometric center: (headlineHeight + gap) / 2.
  const dropY = useSharedValue((86 + HERO_GAP) / 2);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const playerRef = useRef<AudioPlayer | null>(null);
  const leavingRef = useRef(false);

  const clearTimers = useCallback(() => {
    timers.current.forEach(clearTimeout);
    timers.current = [];
  }, []);

  const stopSound = useCallback((fadeMs: number) => {
    const player = playerRef.current;
    playerRef.current = null;
    if (!player) return;
    if (fadeMs <= 0) {
      try {
        player.pause();
        player.remove();
      } catch {}
      return;
    }
    // Let the fade run cleanly even after Intro unmounts so audio never cuts abruptly on transition.
    fadeOutPlayer(player, fadeMs);
  }, []);

  const dismiss = useCallback((visualMs: number, audioFadeMs: number) => {
    if (leavingRef.current) return;
    leavingRef.current = true;
    markIntroSeen();
    setLeaving(true);
    clearTimers();
    stopSound(audioFadeMs);
    if (visualMs <= 0) {
      introOpen.set(false);
      return;
    }
    overlayOpacity.value = withTiming(0, { duration: visualMs, easing: Easing.out(Easing.cubic) });
    timers.current.push(setTimeout(() => introOpen.set(false), visualMs + 20));
  }, [clearTimers, stopSound, overlayOpacity]);

  useEffect(() => {
    if (!open || disabled) return;
    if (still) {
      markIntroSeen();
      introOpen.set(false);
      return;
    }

    let live = true;
    leavingRef.current = false;
    clearTimers();
    setLeaving(false);
    overlayOpacity.value = 1;
    clock.value = 0;

    let started = false;
    const beginTimeline = (fromSec = 0) => {
      if (started || !live) return;
      started = true;
      const startAt = Math.max(0, Math.min(T.end, fromSec));
      clock.value = startAt;
      clock.value = withTiming(T.end, { duration: Math.max(0, (T.end - startAt) * 1000), easing: Easing.linear });
      drift.value = 0;
      drift.value = withRepeat(withTiming(1, { duration: 14_000, easing: Easing.linear }), -1, false);

      const dropMs = Math.max(0, Math.round((INTRO_DROP - startAt) * 1000));
      const leaveMs = Math.max(0, Math.round((T.leave - startAt) * 1000));
      timers.current.push(setTimeout(() => haptic.medium(), dropMs));
      timers.current.push(setTimeout(() => dismiss(EXIT_VISUAL_MS, OUTRO_FADE_MS), leaveMs));
    };

    // Fallback so the intro never stalls if audio can't load or start within 1.5s (matches desktop SOUND_WAIT_MS).
    timers.current.push(setTimeout(() => beginTimeline(0), SOUND_WAIT_MS));

    let sub: { remove: () => void } | null = null;
    void (async () => {
      try {
        await setAudioModeAsync({ playsInSilentMode: true, interruptionMode: "mixWithOthers", shouldPlayInBackground: false });
        if (!live) return;
        const player = createAudioPlayer(WELCOME_SOUND, { updateInterval: 50 });
        if (!live) {
          player.remove();
          return;
        }
        player.volume = 1;
        playerRef.current = player;
        sub = player.addListener("playbackStatusUpdate", (status) => {
          if (!live || started) return;
          if (status.playing) {
            beginTimeline(typeof status.currentTime === "number" ? status.currentTime : 0);
            sub?.remove();
            sub = null;
          }
        });
        player.play();
      } catch {
        beginTimeline(0);
      }
    })();

    return () => {
      live = false;
      sub?.remove();
      clearTimers();
      cancelAnimation(clock);
      cancelAnimation(drift);
      if (!leavingRef.current) stopSound(0);
    };
  }, [open, disabled, still, clearTimers, stopSound, dismiss, clock, drift, overlayOpacity]);

  const orbSize = Math.round(Math.min(width, height) * 0.72);

  const rootStyle = useAnimatedStyle(() => ({ opacity: overlayOpacity.value }));

  // Frame-0 handoff mark matching native splash.png pixel-for-pixel at exact geometric screen center, melting into the orb.
  const splashHandoffStyle = useAnimatedStyle(() => {
    if (still) return { opacity: 0 };
    const p = easeInOutCubic(seg(clock.value, T.splashOut[0], T.splashOut[1]));
    return {
      opacity: 1 - p,
      transform: [{ scale: interpolate(p, [0, 1], [1, 0.84]) }],
    };
  });

  // Graphite orb emerges directly out of the dissolving splash mark, swells through the build-up, and bursts on the 4.80s drop.
  const orbStyle = useAnimatedStyle(() => {
    if (still) return { opacity: 0 };
    const t = clock.value;
    const fadeIn = easeOutCubic(seg(t, T.orbIn[0], T.orbIn[1]));
    const build = seg(t, T.orbIn[0], T.bloom[0]);
    const bloom = easeInOutCubic(seg(t, T.bloom[0], T.bloom[1]));
    const fadeOut = 1 - easeOutCubic(seg(t, T.haze[0], T.haze[1]));
    const swell = 0.52 + fadeIn * 0.30 + build * 0.28 + Math.sin(t * 2.4) * 0.03 * fadeIn;
    const scale = swell + bloom * 1.45;
    return {
      opacity: fadeIn * fadeOut * 0.85,
      transform: [{ scale }],
    };
  });

  // Mark drops at exact full-screen geometric center (matching splash & loader) on the 4.80s drop, then glides up cleanly.
  const markStyle = useAnimatedStyle(() => {
    if (still) return { opacity: 1, transform: [{ translateY: 0 }, { scale: 1 }] };
    const t = clock.value;
    const mi = easeOutCubic(seg(t, T.markIn[0], T.markIn[1]));
    const mu = easeInOutCubic(seg(t, T.markUp[0], T.markUp[1]));
    return {
      opacity: mi,
      transform: [
        { translateY: (1 - mu) * dropY.value },
        { scale: interpolate(mi, [0, 1], [1.22, 1]) },
      ],
    };
  });

  if (!open || disabled || still) return null;

  return (
    <Reanimated.View style={[StyleSheet.absoluteFill, st.root, rootStyle]} pointerEvents={leaving ? "none" : "auto"}>
      <AmbientWash clock={clock} drift={drift} still={still} />

      <View pointerEvents="none" style={st.orbLayer}>
        <Reanimated.View style={[{ width: orbSize, height: orbSize }, orbStyle]}>
          <Svg width={orbSize} height={orbSize} viewBox="0 0 200 200">
            <Defs>
              <RadialGradient id={`${id}-orb`} cx="50%" cy="50%" r="50%">
                <Stop offset="0%" stopColor={ORB_CORE} stopOpacity={0.9} />
                <Stop offset="34%" stopColor={ORB_MID} stopOpacity={0.55} />
                <Stop offset="68%" stopColor={ORB_EDGE} stopOpacity={0.22} />
                <Stop offset="100%" stopColor={color.ground} stopOpacity={0} />
              </RadialGradient>
            </Defs>
            <Rect x="0" y="0" width="200" height="200" fill={`url(#${id}-orb)`} />
          </Svg>
        </Reanimated.View>
      </View>

      {/* Pixel-exact native splash handoff at full-screen geometric center (zero SafeArea offset) */}
      <View pointerEvents="none" style={st.orbLayer}>
        <Reanimated.View style={splashHandoffStyle}>
          <SpectrumMark size={SPLASH_MARK_SIZE} still />
        </Reanimated.View>
      </View>

      <Pressable style={st.tapStage} onPress={() => dismiss(300, SKIP_FADE_MS)}>
        <View style={st.hero}>
          <Reanimated.View style={[st.markWrap, markStyle]}>
            <SpectrumMark
              size={88}
              loop={false}
              clock={clock}
              still={still}
              sweepAt={T.sweep}
              drainAt={T.markUp[0]}
            />
          </Reanimated.View>

          <View
            style={st.headline}
            accessible
            accessibilityLabel="Brigadier, at your command."
            onLayout={(e) => {
              const h = e.nativeEvent.layout.height;
              if (h > 0) dropY.value = (h + HERO_GAP) / 2;
            }}
          >
            <View style={st.line}>
              <RevealWord text="Brigadier," index={0} clock={clock} still={still} />
            </View>
            <View style={st.line}>
              <RevealWord text="at" index={1} clock={clock} still={still} dim />
              <Text style={[st.title, st.titleSub]}> </Text>
              <RevealWord text="your" index={2} clock={clock} still={still} dim />
              <Text style={[st.title, st.titleSub]}> </Text>
              <RevealWord text="command" index={3} clock={clock} still={still} dim />
              <RevealWord text="." index={4} clock={clock} still={still} dim />
            </View>
          </View>
        </View>
      </Pressable>
    </Reanimated.View>
  );
}

const HERO_GAP = space(7);

const st = StyleSheet.create({
  root: { backgroundColor: color.ground, zIndex: 100 },
  washWrap: { position: "absolute", left: -40, right: -40, top: -40, bottom: -40 },
  orbLayer: { position: "absolute", left: 0, right: 0, top: 0, bottom: 0, alignItems: "center", justifyContent: "center" },
  tapStage: { flex: 1 },
  hero: { flex: 1, paddingHorizontal: space(6), alignItems: "center", justifyContent: "center", gap: HERO_GAP },
  markWrap: { alignItems: "center", justifyContent: "center" },
  headline: { alignItems: "center", gap: 2 },
  line: { flexDirection: "row", alignItems: "baseline", justifyContent: "center" },
  title: { fontSize: 36, lineHeight: 42, fontWeight: fontWeight.semibold, letterSpacing: -0.9, color: color.foreground },
  titleSub: { color: color.mutedForeground },
});
