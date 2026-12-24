// The phone's mic [D151, D163]: instant on-device iOS Speech dictation when available (live interim words, zero Mac
// round-trip), falling back to recording an AAC m4a (mono, 16 kHz, 24 kbps) transcribed on the Mac.
import { useEffect, useRef, useState } from "react";
import { Linking } from "react-native";
import { haptic } from "../haptics";
import { AudioQuality, IOSOutputFormat, type RecordingOptions, requestRecordingPermissionsAsync, setAudioModeAsync, useAudioRecorder } from "expo-audio";
import { File } from "expo-file-system";
import { failure, type Runner } from "../../../app/shared/session/run";
import { store } from "../../../app/shared/store";
import { clipSettled, followModel, type Heard, micStep, type Recording, VOICE, VOICE_LIMIT_MS, VOICE_WORDS as W, type VoiceModel } from "../../../app/shared/session/voice";
import Link from "../../modules/link";
import { confirm } from "../ask";
import { say } from "../lists/actions";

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
 * while it turns into text. A failed clip stays for `retry`. What the user must act on is asked in a sheet, the rest said
 * in a toast, never in the composer. `connected`: to the computer; `onOff`: voice is turned off there.
 */
export function useVoice(run: Runner, onText: (text: string) => void, empty: boolean, connected: boolean, onOff: () => void) {
  const recorder = useAudioRecorder(CLIP);
  const [mode, setMode] = useState<Recording>("idle");
  const [pct, setPct] = useState(0);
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

  const fail = (reply: Record<string, any>) => say(reply.error === "closed" ? W.offline : failure(reply));
  const denied = async () => {
    if (await confirm({ title: W.denied, confirm: W.openSettings })) void Linking.openSettings();
  };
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
  const send = async () => {
    setMode("turning");
    const mine = ++turn.current;
    const stale = () => !live.current || mine !== turn.current;
    const hear = () => run([...VOICE.transcribe(clip.current ?? "")]);
    let heard = await hear();
    if (stale()) return;
    // The connection went while the computer had the clip: it changes nothing there, so it's asked once more.
    if (heard.error === "closed" && !heard.offline) heard = await hear();
    if (stale()) return;
    const { mode, text, goes } = clipSettled(heard as Heard, empty);
    // The phone asks for the download in a sheet, the mic back as it was meanwhile.
    setMode(mode === "asking" ? "idle" : mode);
    if (mode === "failed") return heard.error === "closed" ? fail(heard) : say(`${W.failed}: ${failure(heard)}`);
    clip.current = null;
    if (text) onText(text);
    const next = then.current;
    then.current = undefined;
    if (next && goes) setTimeout(next);
    if (mode === "asking") void ask();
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
    let data: string | null = null;
    try {
      await recorder.stop();
      await quiet();
      const uri = recorder.uri;
      const file = uri ? new File(uri) : null;
      data = file ? await file.base64() : null;
      file?.delete();
    } catch {
      // The clip couldn't be closed or read: said below, unless it's already in hand.
      void quiet().catch(() => {});
    }
    if (!live.current || mine !== turn.current) return;
    if (!data) {
      then.current = undefined;
      say(W.failed);
      return setMode("idle");
    }
    clip.current = data;
    void send();
  };
  const record = async () => {
    const allowed = await requestRecordingPermissionsAsync();
    if (!allowed.granted) {
      opening.current = false;
      return void denied();
    }
    try {
      await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
      await recorder.prepareToRecordAsync();
    } catch {
      // Another app (a call) may hold the mic: say so, and the next tap tries again.
      opening.current = false;
      void quiet();
      return say(W.denied);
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
    setPct(0);
    setMode("getting");
    const model = await followModel(() => run([...VOICE.status]) as Promise<VoiceModel | { ok: false; error?: string }>, () => live.current, setPct, 1000);
    if (!model) return;
    setMode("idle");
    // The connection went: the computer goes on downloading, and the next tap finds how far it is.
    if (model.ok ? model.state === "failed" : model.error !== "closed") say(model.error ? failure(model) : W.failed);
  };
  const start = async () => {
    if (opening.current || mode !== "idle") return;
    opening.current = true;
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
            say(ev.error);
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
        return void denied();
      }
      // Unavailable (e.g. Simulator or unsupported locale): fall through to Mac Whisper.
    }
    // Said at once, not after the wait for a connection.
    if (!connected) return void ((opening.current = false), say(W.offline));
    const model = await run([...VOICE.status]);
    if (!live.current || !opening.current) return;
    // Installed and turned off on the computer: the desktop's mic is gone then; here it says so.
    if (model.ok && model.installed && model.on === false) return void ((opening.current = false), onOff());
    const step = model.ok && micStep(model as VoiceModel);
    if (step === "recording") return void record();
    opening.current = false;
    if (!step) return fail(model);
    void (step === "getting" ? getting() : ask());
  };

  return { mode, recorder, pct, onDevice, start, finish, cancel, retry: () => void send() };
}

const quiet = () => setAudioModeAsync({ allowsRecording: false });
