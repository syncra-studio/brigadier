// The phone's mic [D151, D163]: records an AAC m4a, mono, 16 kHz, 24 kbps, and the computer turns it into text, as the
// desktop's mic does. Its states and words are app/shared/session/voice.ts; how it looks is the composer's.
import { useEffect, useRef, useState } from "react";
import { Linking } from "react-native";
import * as Haptics from "expo-haptics";
import { AudioQuality, IOSOutputFormat, type RecordingOptions, requestRecordingPermissionsAsync, setAudioModeAsync, useAudioRecorder } from "expo-audio";
import { File } from "expo-file-system";
import type { Runner } from "../../../app/shared/session/run";
import { type Recording, VOICE, VOICE_LIMIT_MS, VOICE_WORDS as W } from "../../../app/shared/session/voice";
import { confirm } from "../ask";

const CLIP: RecordingOptions = {
  extension: ".m4a",
  sampleRate: 16_000,
  numberOfChannels: 1,
  bitRate: 24_000,
  isMeteringEnabled: true,
  android: { outputFormat: "mpeg4", audioEncoder: "aac" },
  ios: { outputFormat: IOSOutputFormat.MPEG4AAC, audioQuality: AudioQuality.MEDIUM },
  web: {},
};
export const VOICE_BARS = 60;
const tap = () => void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
/** The meter's dBFS as 0..1: -50 dB and under is quiet. */
export const loudness = (db: number | undefined) => Math.max(0, Math.min(1, ((db ?? -160) + 50) / 50));

/**
 * Tap to record; `finish` stops and puts the words in (`andThen`, as ↑, sends them after); `cancel` drops the clip, even
 * while it turns into text. A failed clip stays for `retry`. `notice` is what to tell the user (offline, no mic, a
 * failure), for the composer to show.
 */
export function useVoice(run: Runner, onText: (text: string) => void, empty: boolean) {
  const recorder = useAudioRecorder(CLIP);
  const [mode, setMode] = useState<Recording>("idle");
  const [pct, setPct] = useState(0);
  const [notice, setNotice] = useState<{ text: string; settings?: boolean } | null>(null);
  const clip = useRef<string | null>(null);
  const then = useRef<(() => void) | undefined>(undefined);
  const turn = useRef(0);
  const opening = useRef(false);
  const recording = useRef(false);
  const live = useRef(true);
  useEffect(() => () => void ((live.current = false), recording.current && void recorder.stop().then(drop)), [recorder]);
  /** A clip let go is deleted, never kept on the phone. */
  const drop = () => {
    const uri = recorder.uri;
    if (uri) new File(uri).delete();
  };

  const fail = (reply: Record<string, any>) => setNotice({ text: reply.offline ? W.offline : (reply.error ?? reply.message ?? W.failed) });
  const cancel = () => {
    opening.current = false;
    turn.current++;
    then.current = undefined;
    clip.current = null;
    if (recording.current) void recorder.stop().then(() => (drop(), quiet()));
    recording.current = false;
    setMode("idle");
  };
  const send = () => {
    setMode("turning");
    const mine = ++turn.current;
    void run([...VOICE.transcribe(clip.current ?? "")]).then((heard) => {
      if (!live.current || mine !== turn.current) return;
      if (heard.ok) {
        clip.current = null;
        setMode("idle");
        if (heard.text) onText(heard.text);
        const next = then.current;
        then.current = undefined;
        if (next && (heard.text || !empty)) setTimeout(next);
      } else if (heard.missing) {
        clip.current = null;
        then.current = undefined;
        setMode("idle");
        void ask();
      } else {
        fail(heard);
        setMode("failed");
      }
    });
  };
  const finish = async (andThen?: () => void) => {
    if (!recording.current) return;
    recording.current = false;
    then.current = andThen;
    setMode("turning");
    tap();
    const mine = turn.current;
    await recorder.stop();
    await quiet();
    const uri = recorder.uri;
    const file = uri ? new File(uri) : null;
    const data = file ? await file.base64() : null;
    file?.delete();
    if (!live.current || mine !== turn.current) return;
    if (!data) return void (setNotice({ text: W.failed }), setMode("idle"));
    clip.current = data;
    send();
  };
  const record = async () => {
    const allowed = await requestRecordingPermissionsAsync();
    if (!allowed.granted) {
      opening.current = false;
      return setNotice({ text: W.denied, settings: true });
    }
    try {
      await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
      await recorder.prepareToRecordAsync();
    } catch {
      // Another app (a call) may hold the mic: say so, and the next tap tries again.
      opening.current = false;
      void quiet();
      return setNotice({ text: W.denied });
    }
    if (!live.current || !opening.current) return;
    opening.current = false;
    recorder.record();
    recording.current = true;
    setMode("recording");
    tap();
  };
  // The computer gets the model once the user says so; the mic is then ready for a tap.
  const ask = async () => {
    if (!(await confirm({ title: W.askTitle, body: W.ask, confirm: W.download }))) return;
    const got = await run([...VOICE.get]);
    if (!got.ok) return fail(got);
    await getting();
  };
  const getting = async () => {
    setMode("getting");
    for (;;) {
      const model = await run([...VOICE.status]);
      if (!live.current) return;
      if (!model.ok || model.state !== "downloading") {
        setMode("idle");
        if (!model.ok || model.state === "failed") fail(model);
        return;
      }
      setPct(Math.floor((model.done / model.size) * 100));
      await new Promise((done) => setTimeout(done, 1000));
    }
  };
  const start = async () => {
    if (opening.current || mode !== "idle") return;
    opening.current = true;
    setNotice(null);
    const model = await run([...VOICE.status]);
    if (!live.current || !opening.current) return;
    if (model.ok && model.state === "ready") return void record();
    opening.current = false;
    if (!model.ok) return fail(model);
    void (model.state === "downloading" ? getting() : ask());
  };

  return { mode, recorder, pct, notice, start, finish, cancel, retry: send, settings: () => void Linking.openSettings() };
}

const quiet = () => setAudioModeAsync({ allowsRecording: false });
