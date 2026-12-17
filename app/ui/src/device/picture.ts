/** A device view's picture: how it's drawn, and the last one handed between its views in a window. */
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";

import type { Edge, SimPush } from "../../../shared/device";

export type Picture = VideoFrame | ImageBitmap;

/** `avc1.PPCCLL` from the key frame's SPS (NAL type 7): its profile, constraints and level bytes. */
export function codecOf(data: Uint8Array): string | null {
  for (let at = 0; at + 6 < data.length; at++) {
    if (data[at] === 0 && data[at + 1] === 0 && data[at + 2] === 1 && (data[at + 3] & 0x1f) === 7) {
      return `avc1.${[data[at + 4], data[at + 5], data[at + 6]].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
    }
  }
  return null;
}

/** Where the picture sits inside its `object-contain` canvas. */
export function placed(canvas: HTMLCanvasElement) {
  const box = canvas.getBoundingClientRect();
  const scale = Math.min(box.width / canvas.width, box.height / canvas.height);
  const [width, height] = [canvas.width * scale, canvas.height * scale];
  return { left: box.left + (box.width - width) / 2, top: box.top + (box.height - height) / 2, width, height, box };
}

/** An image already turned by `rot` quarter turns (the emulator's SkinRotation): where a point on it is unturned. */
export function unturn(u: number, v: number, rot: number): [number, number] {
  return rot === 1 ? [1 - v, u] : rot === 2 ? [1 - u, 1 - v] : rot === 3 ? [v, 1 - u] : [u, v];
}

/**
 * The system edge a press at `u`, `v` of the screen as shown starts from: the home indicator's band at the bottom,
 * the status bar's top and a sliver at each side; as the unturned screen's edge, which is the one the device takes. None elsewhere.
 */
export function edgeOf(u: number, v: number, rot: number): Edge | undefined {
  const side = v >= 0.96 ? [0.5, 1] : v <= 0.03 ? [0.5, 0] : u <= 0.02 ? [0, 0.5] : u >= 0.98 ? [1, 0.5] : undefined;
  if (!side) return undefined;
  const [x, y] = unturn(side[0]!, side[1]!, rot);
  return y === 0 ? "top" : y === 1 ? "bottom" : x === 0 ? "left" : "right";
}

/**
 * A watch's H.264 frames, decoded by WebCodecs, to `show` with how each is turned. `ask` asks the helper for a key frame
 * (false if it can't yet); one is asked once until it comes, and again after a loss.
 */
export function h264Frames(show: (picture: Picture, turns: [number, number]) => void, ask: () => boolean, now: () => [number, number]) {
  let decoder: VideoDecoder | undefined;
  let configured = "";
  let asked = false;
  let skipping = false;
  // Each frame's turns, by its timestamp, till it's decoded: the picture and how it's turned show together, so a
  // press meanwhile never maps through the next frame's turn.
  const turns = new Map<number, [number, number]>();
  const keyframe = () => void (asked ||= ask());
  const frame = (push: Extract<SimPush, { data: string }>) => {
    const data = Uint8Array.fromBase64(push.data);
    const codec = push.key ? codecOf(data) : null;
    if (codec && `${codec} ${push.w}x${push.h}` !== configured) {
      if (decoder && decoder.state !== "closed") decoder.close();
      decoder = new VideoDecoder({
        output: (frame) => (show(frame, turns.get(frame.timestamp) ?? now()), turns.forEach((_, at) => at <= frame.timestamp && turns.delete(at))),
        // A lost place starts again from the next key frame.
        error: () => ((configured = ""), (asked = false), keyframe()),
      });
      decoder.configure({ codec, optimizeForLatency: true });
      configured = `${codec} ${push.w}x${push.h}`;
    }
    if (push.key) [asked, skipping] = [false, false];
    if (!decoder || decoder.state !== "configured") return keyframe();
    // A decoder falling behind skips to the next key frame rather than showing ever later frames (Orca caps at 8).
    if (!push.key && (skipping || decoder.decodeQueueSize > 3)) return ((skipping = true), keyframe());
    const timestamp = Math.round(performance.now() * 1000);
    turns.set(timestamp, [push.rot ?? push.turn ?? 0, push.turn ?? 0]);
    decoder.decode(new EncodedVideoChunk({ type: push.key ? "key" : "delta", timestamp, data }));
  };
  const close = () => void (decoder && decoder.state !== "closed" && decoder.close());
  return { frame, keyframe, close };
}

// A view's last frame, handed to its device's next view in this window, so a move to another place shows it at once, not
// Starting up (D107). Taken only within a second, so a view opened later never shows an old frame as live.
// shortcut: one frame per device stays held until its next view, or for good if none comes; fine at a few devices.
export const handed = new Map<string, { picture: Picture; rot: number; turn: number; at: number }>();
export const take = (id: string | undefined) => {
  const was = id === undefined ? undefined : handed.get(id);
  if (!was || id === undefined) return undefined;
  handed.delete(id);
  if (performance.now() - was.at < 1000) return was;
  was.picture.close();
  return undefined;
};
// Drawn by a <video> fed each decoded frame (D130): Chromium composites it as a video layer, with no canvas copy and
// commit per frame; the canvas over it is the touch surface. Five devices measured: 23% less CPU, 44% less in the GPU process.
declare const MediaStreamTrackGenerator: { new (init: { kind: "video" }): MediaStreamTrack & { writable: WritableStream<VideoFrame> } };

export const sizeOf = (picture: Picture) => (picture instanceof VideoFrame ? { w: picture.displayWidth, h: picture.displayHeight } : { w: picture.width, h: picture.height });

/** Shows a view's picture in its video, turned by `turn` quarter turns; its canvas takes the touches. */
/** Calls `then` at each change of the display's density (its window moved to another display), till the stop it returns. */
export function onDensity(then: () => void): () => void {
  let query: MediaQueryList;
  const changed = () => (listen(), then());
  const listen = () => (query = matchMedia(`(resolution: ${devicePixelRatio}dppx)`)).addEventListener("change", changed, { once: true });
  listen();
  return () => query.removeEventListener("change", changed);
}

/** The display's density, heard again as it changes: Pixel accurate sizes by it. */
export function useDensity(): number {
  const [density, setDensity] = useState(devicePixelRatio);
  useEffect(() => onDensity(() => setDensity(devicePixelRatio)), []);
  return density;
}

export function usePainter(shown: RefObject<{ picture?: Picture; rot: number; turn: number }>) {
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const video = useRef<HTMLVideoElement | null>(null);
  const writer = useRef<WritableStreamDefaultWriter<VideoFrame> | undefined>(undefined);
  const paint = useCallback(() => {
    const [view, picture] = [canvas.current, shown.current.picture];
    if (!view || !picture) return;
    const { w: width, h: height } = sizeOf(picture);
    const turn = shown.current.turn;
    const [w, h] = turn % 2 ? [height, width] : [width, height];
    // Sized as the picture turned, so `placed` maps touches; with no context it holds no pixels.
    if (view.width !== w || view.height !== h) [view.width, view.height] = [w, h];
    // A quarter turn left for each of `turn` (theme.css device-video).
    if (video.current) video.current.dataset.turn = String(turn % 4);
  }, []);
  // The longest side it shows, in device pixels, which the stream is sent at (D127): rounded up and settled, so a
  // drag doesn't resize the stream at every step. The first is at once, so a view starting asks its size.
  const [side, setSide] = useState<number>();
  const settle = useRef(0);
  const measure = useCallback((view: HTMLCanvasElement) => {
    const next = Math.ceil((Math.max(view.clientWidth, view.clientHeight) * devicePixelRatio) / 160) * 160;
    if (!next) return;
    setSide((was) => was ?? next);
    clearTimeout(settle.current);
    settle.current = window.setTimeout(() => setSide(next), 300);
  }, []);
  const canvasRef = useCallback(
    (view: HTMLCanvasElement | null) => {
      canvas.current = view;
      if (!view) return;
      paint();
      const heard = new ResizeObserver(() => (paint(), measure(view)));
      heard.observe(view);
      // Another display's density asks another size at the same CSS size.
      const unheard = onDensity(() => measure(view));
      return () => {
        // Removing a focused canvas fires no blur, so its hold on the app menu's keys (live.tsx onFocus) ends here.
        if (document.activeElement === view) window.brigadier?.ignoreMenuKeys(false);
        canvas.current = null;
        heard.disconnect();
        unheard();
        clearTimeout(settle.current);
      };
    },
    [paint, measure],
  );
  // Its sink attaches a moment after a track starts: the last frame again till it has one, as a still screen sends none.
  const replay = useCallback((n = 0) => {
    const [view, out, last] = [video.current, writer.current, shown.current.picture];
    if (!view || !out || view.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA || !(last instanceof VideoFrame) || n > 20) return;
    void out.write(last.clone()).catch(() => {});
    setTimeout(() => replay(n + 1), 100);
  }, []);
  // The video's frames come from a track it plays; it starts on the last frame, so a moved view shows it at once.
  const videoRef = useCallback((view: HTMLVideoElement | null) => {
    video.current = view;
    if (!view) return;
    const track = new MediaStreamTrackGenerator({ kind: "video" });
    const out = (writer.current = track.writable.getWriter());
    view.srcObject = new MediaStream([track]);
    void view.play().catch(() => {});
    replay();
    paint();
    return () => {
      if (writer.current === out) writer.current = undefined;
      void out.close().catch(() => {});
      track.stop();
      view.srcObject = null;
    };
  }, [paint, replay]);
  /** Shows a decoded picture, which this now owns. */
  const put = useCallback(
    (picture: Picture) => {
      shown.current.picture?.close();
      const frame = picture instanceof VideoFrame ? picture : new VideoFrame(picture, { timestamp: Math.round(performance.now() * 1000) });
      if (frame !== picture) picture.close();
      // A copy stays for a resize, a turn and the next view; the track takes the frame and closes it.
      shown.current.picture = frame.clone();
      if (writer.current) void writer.current.write(frame).catch(() => {});
      else frame.close();
      paint();
    },
    [paint],
  );
  return { canvas, canvasRef, side, videoRef, put, replay };
}

/**
 * A device window's quarter turn: the window takes the turned shape first (device-windows.ts), then `then` turns the
 * body and screen as it lands, so the three change in one paint rather than the screen first; main turns the native
 * screen to `turn` with the window (screens.ts).
 */
export function turnWindow(turn: number, then: () => void) {
  const landed = () => (removeEventListener("resize", landed), clearTimeout(late), then());
  const late = window.setTimeout(landed, 250);
  addEventListener("resize", landed);
  window.brigadier?.deviceWindowSet?.({ turned: turn });
}
