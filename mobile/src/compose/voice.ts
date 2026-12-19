// The phone's mic [D151, D163]: instant on-device iOS Speech dictation when available (live interim words, zero Mac
// round-trip), falling back to recording an AAC m4a (mono, 16 kHz, 24 kbps) transcribed on the Mac.
import { useEffect, useRef, useState } from "react";
import { Linking } from "react-native";
import { haptic } from "../haptics";
import { AudioQuality, IOSOutputFormat, type RecordingOptions, requestRecordingPermissionsAsync, setAudioModeAsync, useAudioRecorder } from "expo-audio";
import { File } from "expo-file-system";
import type { Runner } from "../../../app/shared/session/run";
import { store } from "../../../app/shared/store";
import { type Recording, VOICE, VOICE_LIMIT_MS, VOICE_WORDS as W } from "../../../app/shared/session/voice";
import Link from "../../modules/link";
import { confirm } from "../ask";

/** Live on-device speech meter + interim transcript isolated from Composer state so 12.5 Hz audio ticks never re-render the Composer. */
export const speechFeed = store<{ text: string; level: number | null }>({ text: "", level: null });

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
const tap = () => haptic.light();
/** The meter's dBFS as 0..1: -50 dB and under is quiet. */
export const loudness = (db: number | undefined) => Math.max(0, Math.min(1, ((db ?? -160) + 50) / 50));

/** Whether instant on-device iOS speech recognition is available on this device. */
export const canDictateLocally = () => Boolean(Link.speechSupported?.());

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
  const [onDevice, setOnDevice] = useState(false);
  const clip = useRef<string | null>(null);
  const then = useRef<(() => void) | undefined>(undefined);
  const turn = useRef(0);
  const opening = useRef(false);
  const recording = useRef(false);
  const native = useRef(false);
  const heardText = useRef("");
  const finishTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // On-device dictation's 5-minute limit, as a recording's (Mic.tsx): it finishes there.
  const limit = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const speechSub = useRef<{ remove: () => void } | null>(null);
  const live = useRef(true);

  const clearSpeech = () => {
    clearTimeout(limit.current);
    if (finishTimer.current) {
      clearTimeout(finishTimer.current);
      finishTimer.current = null;
    }
    speechSub.current?.remove();
    speechSub.current = null;
    native.current = false;
    setOnDevice(false);
    speechFeed.set({ text: "", level: null });
  };

  useEffect(
    () => () => {
      live.current = false;
      if (native.current) {
        clearSpeech();
        Link.speechCancel?.();
      } else if (recording.current) {
        void recorder.stop().then(drop);
      }
    },
    [recorder],
  );
  /** A clip let go is deleted, never kept on the phone. */
  const drop = () => {
    const uri = recorder.uri;
    if (uri) new File(uri).delete();
  };

  const commitLocal = (text: string) => {
    const finalWords = text.trim();
    const next = then.current;
    then.current = undefined;
    clearSpeech();
    recording.current = false;
    setMode("idle");
    if (finalWords) onText(finalWords);
    if (next && (finalWords || !empty)) setTimeout(next);
  };

  const fail = (reply: Record<string, any>) => setNotice({ text: reply.offline ? W.offline : (reply.error ?? reply.message ?? W.failed) });
  const cancel = () => {
    haptic.soft();
    opening.current = false;
    turn.current++;
    then.current = undefined;
    clip.current = null;
    heardText.current = "";
    if (native.current) {
      clearSpeech();
      Link.speechCancel?.();
    } else if (recording.current) {
      void recorder.stop().then(() => (drop(), quiet()));
    }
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
    tap();
    if (native.current) {
      setMode("turning");
      Link.speechStop?.();
      // Give SFSpeechRecognizer a brief moment to deliver its final refined transcript; otherwise commit what we heard.
      finishTimer.current = setTimeout(() => {
        if (!live.current || !native.current) return;
        Link.speechCancel?.();
        commitLocal(heardText.current);
      }, 350);
      return;
    }
    setMode("turning");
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
    if (Link.speechStart && Link.speechSupported?.()) {
      heardText.current = "";
      speechSub.current?.remove();
      speechSub.current = Link.addListener("speech", (ev) => {
        if (!live.current || !native.current) return;
        if (typeof ev.level === "number" || typeof ev.text === "string") {
          const prev = speechFeed.get();
          const nextText = typeof ev.text === "string" ? ev.text : prev.text;
          const nextLevel = typeof ev.level === "number" ? ev.level : prev.level;
          if (typeof ev.text === "string") heardText.current = ev.text;
          speechFeed.set({ text: nextText, level: nextLevel });
        }
        if (ev.final) {
          if (ev.error && !heardText.current.trim()) {
            clearSpeech();
            recording.current = false;
            setMode("idle");
            setNotice({ text: ev.error });
          } else {
            commitLocal(ev.text ?? heardText.current);
          }
        }
      });
      const res = await Link.speechStart();
      if (!live.current || !opening.current) {
        clearSpeech();
        if (res.ok) Link.speechCancel?.();
        return;
      }
      if (res.ok) {
        opening.current = false;
        native.current = true;
        recording.current = true;
        setOnDevice(true);
        setMode("recording");
        tap();
        limit.current = setTimeout(() => void finish(), VOICE_LIMIT_MS);
        return;
      }
      clearSpeech();
      if (res.error === "denied") {
        opening.current = false;
        return setNotice({ text: W.denied, settings: true });
      }
      // Unavailable (e.g. Simulator or unsupported locale): fall through to Mac Whisper.
    }
    const model = await run([...VOICE.status]);
    if (!live.current || !opening.current) return;
    // Installed and turned off on the computer: the desktop's mic is gone then; here it says so.
    if (model.ok && model.installed && model.on === false) return void ((opening.current = false), setNotice({ text: W.off }));
    if (model.ok && model.state === "ready") return void record();
    opening.current = false;
    if (!model.ok) return fail(model);
    void (model.state === "downloading" ? getting() : ask());
  };

  return { mode, recorder, pct, notice, onDevice, start, finish, cancel, retry: send, settings: () => void Linking.openSettings() };
}

const quiet = () => setAudioModeAsync({ allowsRecording: false });
