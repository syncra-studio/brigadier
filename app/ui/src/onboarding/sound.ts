/*
 * The first launch's welcome sound, through Web Audio so it doesn't show in Now Playing. It comes
 * inlined in a chunk of its own, loaded only for the first launch: the page's content security
 * policy doesn't let it fetch its own files.
 */

import { intro } from "./api";
import { INTRO_T } from "./intro-canvas";

const GAIN = 1;
/** Lookahead before playback starts, so the audio graph settles before beat 0. */
const START_LEAD_S = 0.05;
/** How long it fades out over when the welcome closes before it has finished. */
const FADE_S = 0.6;
/** How long it fades out over by itself, from the moment the Continue button has landed. */
const OUTRO_S = 5;

let loading: Promise<{ context: AudioContext; buffer: AudioBuffer }> | null = null;

/** Starts loading and decoding the sound, so the intro can start with it. Safe to call again. */
export function preloadWelcomeSound(): Promise<{ context: AudioContext; buffer: AudioBuffer }> {
  loading ??= (async () => {
    if (!(await intro.canSound())) throw new Error("the speaker is also a microphone");
    const context = new AudioContext();
    try {
      const { default: dataUrl } = await import("./welcome-sound.m4a?inline");
      const bytes = Uint8Array.from(atob(dataUrl.slice(dataUrl.indexOf(",") + 1)), (c) => c.charCodeAt(0));
      return { context, buffer: await context.decodeAudioData(bytes.buffer) };
    } catch (error) {
      void context.close().catch(() => {});
      throw error;
    }
  })();
  loading.catch(() => (loading = null));
  return loading;
}

type PlayedWelcomeSound = {
  /** Fades the track out and stops it. */
  stop: () => void;
  /** Elapsed seconds from the track's start, driven by the audio clock and continuing smoothly after playback ends. */
  clock: () => number;
};

/** Plays it once; resolves, as it starts, to its stop handle and audio clock. Rejects if it can't play. */
export async function playWelcomeSound(): Promise<PlayedWelcomeSound> {
  const { context, buffer } = await preloadWelcomeSound();
  await context.resume();
  if (context.state !== "running") throw new Error(`the welcome sound can't play (${context.state})`);
  const gain = context.createGain();
  gain.gain.value = GAIN;
  gain.connect(context.destination);
  const source = context.createBufferSource();
  source.buffer = buffer;
  source.connect(gain);
  const startAt = context.currentTime + START_LEAD_S;
  let stopped = false;
  let handoff: { at: number; wall: number } | null = null;
  const lockHandoff = () => {
    handoff ??= { at: Math.max(0, context.currentTime - startAt), wall: performance.now() };
  };
  source.addEventListener("ended", () => {
    stopped = true;
    lockHandoff();
    source.disconnect();
    gain.disconnect();
    loading = null;
    void context.close().catch(() => {});
  });
  // The welcome is all there once Continue lands, so the track bows out then instead of playing on to its end.
  const outroAt = startAt + INTRO_T.go[1];
  gain.gain.setValueAtTime(GAIN, outroAt);
  gain.gain.linearRampToValueAtTime(0, outroAt + OUTRO_S);
  source.start(startAt);
  source.stop(outroAt + OUTRO_S);
  return {
    clock: () =>
      handoff
        ? handoff.at + (performance.now() - handoff.wall) / 1000
        : Math.max(0, context.currentTime - startAt),
    stop: () => {
      if (stopped) return;
      stopped = true;
      const now = context.currentTime;
      gain.gain.cancelAndHoldAtTime(now);
      gain.gain.linearRampToValueAtTime(0, now + FADE_S);
      source.stop(Math.min(now + FADE_S, outroAt + OUTRO_S));
    },
  };
}
