// The composer's mic and, while it records, the row that takes the composer's bottom row's place [D151, D163]:
// ✕ · a waveform scrolling in from the right · ■ (a spinner while the words are made) · ↑. It lies over that row, so
// the box keeps its size and the keyboard stays as it was.
import { useContext, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ActivityIndicator, Animated, Pressable, StyleSheet, Text, View } from "react-native";
import { type AudioRecorder, useAudioRecorderState } from "expo-audio";
import { ArrowUp, X } from "../../../app/ui/src/icons";
import { Mic } from "../../../app/ui/src/icons/browser";
import { VOICE_LIMIT_MS, VOICE_WORDS as W } from "../../../app/shared/session/voice";
import { haptic } from "../haptics";
import { RaiseAction } from "../thread/rows/raise";
import { SessionOfThread } from "../thread/session-context";
import { color, opacity, radius, touch } from "../theme";
import type { Runner } from "../../../app/shared/session/run";
import { canDictateLocally, loudness, speechFeed, useVoice, VOICE_BARS } from "./voice";

type Voice = ReturnType<typeof useVoice>;
/** `text` into `now` at `at`, a space where it would touch a word on either side [D163]: the words, and the caret after it. */
export function spliceAt(now: string, at: number, text: string) {
  const put = `${at > 0 && !/\s$/.test(now.slice(0, at)) ? " " : ""}${text}${/^\S/.test(now.slice(at)) && !/\s$/.test(text) ? " " : ""}`;
  return { next: now.slice(0, at) + put + now.slice(at), caret: at + put.length };
}
/** Recording, turning into text, or failed: the mic's row is up. */
export const voiceUp = (voice: Voice) => voice.mode === "recording" || voice.mode === "turning" || voice.mode === "failed";

/**
 * The mic as a composer has it: its button, the row over its bottom row while up, what it has to say under it, and
 * `up` to dim the words. ↑ (`onSend`, undefined while sending waits) goes through the composer's send of that moment.
 */
export function useMic({ run, onText, empty, connected, onSend, style }: { run: Runner; onText: (text: string) => void; empty: boolean; connected: boolean; onSend?: () => void; style: object }) {
  const voice = useVoice(run, onText, empty);
  const sendNow = useRef(onSend);
  sendNow.current = onSend;
  const up = voiceUp(voice);
  return { up, mic: <MicButton voice={voice} connected={connected} />, row: up ? <VoiceRow voice={voice} onSend={onSend && (() => sendNow.current?.())} /> : null, notice: <VoiceNotice voice={voice} style={style} /> };
}

/** A plain outline mic; dimmed only when offline without on-device dictation. */
export function MicButton({ voice, connected }: { voice: Voice; connected: boolean }) {
  const busy = voice.mode === "getting";
  const ready = connected || canDictateLocally();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={W.mic}
      accessibilityState={{ disabled: busy }}
      disabled={busy}
      onPress={() => void voice.start()}
      hitSlop={(touch - 36) / 2}
      style={({ pressed }) => [st.mic, (!ready || busy) && { opacity: opacity.disabled }, pressed && { opacity: 0.6 }]}
    >
      <Mic width={20} height={20} color={color.foreground} />
    </Pressable>
  );
}

/** Isolated waveform meter for fallback Mac-transcribed recording (zero polling when idle). */
function RecorderWave({ recorder, active, onLimit }: { recorder: AudioRecorder; active: boolean; onLimit: () => void }) {
  const [levels, setLevels] = useState<number[]>(() => Array(VOICE_BARS).fill(0));
  const limitRef = useRef(onLimit);
  limitRef.current = onLimit;
  const state = useAudioRecorderState(recorder, active ? 80 : 1000);
  useEffect(() => {
    if (!active) return;
    setLevels((was) => [...was.slice(1), loudness(state.metering)]);
    if (state.durationMillis >= VOICE_LIMIT_MS) limitRef.current();
  }, [active, state.durationMillis]);
  return (
    <View style={st.wave} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      {levels.map((level, i) => (
        <View key={i} style={[st.bar, { height: 2 + Math.round(level * 18), opacity: Math.min(1, 0.3 + (i / levels.length) * 2) }]} />
      ))}
    </View>
  );
}

/** On-device live speech readout + reactive level bars (subscribed directly to speechFeed so Composer never re-renders on audio ticks). */
function NativeSpeechView() {
  const { text, level } = useSyncExternalStore(speechFeed.subscribe, speechFeed.get);
  const [levels, setLevels] = useState<number[]>(() => Array(24).fill(0));
  useEffect(() => {
    if (level === null) return;
    setLevels((was) => [...was.slice(1), level]);
  }, [level]);
  if (text.trim()) {
    return (
      <View style={st.liveWrap}>
        <Text style={st.liveText} numberOfLines={1} ellipsizeMode="head">{text}</Text>
      </View>
    );
  }
  return (
    <View style={st.wave} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      {levels.map((lv, i) => (
        <View key={i} style={[st.bar, { height: 2 + Math.round(lv * 18), opacity: Math.min(1, 0.3 + (i / levels.length) * 2) }]} />
      ))}
    </View>
  );
}

/** ✕ · waveform (or live interim words) · ■ · ↑ over the composer's bottom row; a failed clip shows why, with Retry. */
export function VoiceRow({ voice, onSend }: { voice: Voice; onSend?: () => void }) {
  const fade = useRef(new Animated.Value(0)).current;
  useEffect(() => void Animated.timing(fade, { toValue: 1, duration: 200, useNativeDriver: true }).start(), [fade]);
  const turning = voice.mode === "turning";
  return (
    <View style={st.row}>
      <Animated.View style={{ opacity: fade }}>
        <Pressable accessibilityRole="button" accessibilityLabel={W.cancel} onPress={voice.cancel} hitSlop={(touch - 36) / 2} style={st.dark}>
          <X width={16} height={16} color={color.foreground} />
        </Pressable>
      </Animated.View>
      {voice.mode === "failed" ? (
        <>
          <Text style={st.failed} numberOfLines={2}>{voice.notice?.text ?? W.failed}</Text>
          <Pressable accessibilityRole="button" onPress={() => (haptic.light(), voice.retry())} hitSlop={8} style={st.retry}>
            <Text style={st.retryText}>{W.retry}</Text>
          </Pressable>
        </>
      ) : (
        <>
          {voice.onDevice ? (
            <NativeSpeechView />
          ) : (
            <RecorderWave recorder={voice.recorder} active={voice.mode === "recording"} onLimit={() => void voice.finish()} />
          )}
          <Animated.View style={{ opacity: fade }}>
            <Pressable accessibilityRole="button" accessibilityLabel={W.stop} accessibilityState={{ busy: turning }} disabled={turning} onPress={() => void voice.finish()} hitSlop={(touch - 36) / 2} style={st.dark}>
              {turning ? <ActivityIndicator size="small" color={color.foreground} /> : <View style={st.square} />}
            </Pressable>
          </Animated.View>
          <Pressable accessibilityRole="button" accessibilityLabel={W.send} accessibilityState={{ disabled: !onSend || turning }} disabled={!onSend || turning} onPress={() => void voice.finish(onSend)} hitSlop={(touch - 36) / 2} style={[st.send, (!onSend || turning) && { opacity: opacity.disabled }]}>
            <ArrowUp width={17} height={17} color={color.primaryFg} />
          </Pressable>
        </>
      )}
    </View>
  );
}

/** What the mic has to say under the composer: offline, no mic access (with Settings), turned off (with its card), the model's download. */
export function VoiceNotice({ voice, style }: { voice: Voice; style: object }) {
  const chat = useContext(SessionOfThread);
  if (voice.mode === "getting") return <Text style={style}>{W.phoneGetting(voice.pct)}</Text>;
  if (!voice.notice || voice.mode === "failed") return null;
  // In a chat, its setup card turns it on there.
  if (chat && voice.notice.text === W.off)
    return (
      <View>
        <Text style={style}>{W.offHere}</Text>
        <RaiseAction to={{ feature: "dictation" }} label={W.turnOn} />
      </View>
    );
  return (
    <Text style={style} onPress={voice.notice.settings ? voice.settings : undefined}>
      {voice.notice.text}
      {voice.notice.settings ? <Text style={{ color: color.link }}>{` ${W.openSettings}`}</Text> : null}
    </Text>
  );
}

const st = StyleSheet.create({
  mic: { width: 36, height: 36, alignItems: "center", justifyContent: "center" },
  row: { ...StyleSheet.absoluteFill, flexDirection: "row", alignItems: "center", gap: 6, backgroundColor: color.composer, borderRadius: radius.composer },
  dark: { width: 36, height: 36, borderRadius: 18, backgroundColor: color.fill, alignItems: "center", justifyContent: "center" },
  square: { width: 12, height: 12, borderRadius: 2, backgroundColor: color.foreground },
  send: { width: 36, height: 36, borderRadius: 18, backgroundColor: color.primary, alignItems: "center", justifyContent: "center" },
  wave: { flex: 1, height: 24, flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 2, overflow: "hidden" },
  liveWrap: { flex: 1, paddingHorizontal: 8, justifyContent: "center" },
  liveText: { color: color.foreground, fontSize: 15 },
  bar: { width: 2, borderRadius: 1, backgroundColor: color.mutedForeground },
  failed: { flex: 1, color: color.destructive, fontSize: 13 },
  retry: { paddingHorizontal: 12, height: 36, borderRadius: 18, backgroundColor: color.fill, alignItems: "center", justifyContent: "center" },
  retryText: { color: color.foreground, fontSize: 14, fontWeight: "600" },
});
