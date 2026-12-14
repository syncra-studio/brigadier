// The live tab's gesture surface. Trackpad mode: one finger glides a virtual pointer (with acceleration, the view
// following it while zoomed), a tap clicks at it. Touch mode: a tap clicks where it lands, one finger pans a zoomed
// view. Both: pinch zooms to 5x about the fingers, two fingers scroll the page, zoomed or not.
import { type ReactNode, type Ref, useEffect, useImperativeHandle, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, { FadeOut, useAnimatedStyle, useSharedValue, withTiming, ZoomIn } from "react-native-reanimated";
import { color } from "../theme";

export type Mode = "cursor" | "touch";
export type PadHandle = { rightClick(): void; fit(): void };
type Send = (kind: string, ...values: string[]) => Promise<void>;

const MAX_ZOOM = 5;
const EDGE = 48;
const RING = 36;
const DOT = 14;
const clamp = (n: number, low: number, high: number) => Math.max(low, Math.min(high, n));

export function Pad({ size, width, height, mode, held, send, onBlocked, ref, children }: {
  size: { w: number; h: number } | null;
  width: number;
  height: number;
  mode: Mode;
  held: boolean;
  send: Send;
  onBlocked: () => void;
  ref?: Ref<PadHandle>;
  children: ReactNode;
}) {
  const z = useSharedValue(1);
  const tx = useSharedValue(0);
  const ty = useSharedValue(0);
  const px = useSharedValue(-DOT);
  const py = useSharedValue(-DOT);
  const [ring, setRing] = useState<{ x: number; y: number; n: number } | null>(null);
  const now = useRef({ size, width, height, mode, held, send, onBlocked });
  now.current = { size, width, height, mode, held, send, onBlocked };
  // The view's zoom and offset, the pointer in page pixels, and each gesture's start and last point.
  const v = useRef({ z: 1, tx: 0, ty: 0, cx: -1, cy: -1, sx: -1, sy: -1, z0: 1, tx0: 0, ty0: 0, fx: 0, fy: 0, zooming: false, lx: 0, ly: 0, sdx: 0, sdy: 0, moveDirty: false, moveBusy: false, scrollBusy: false }).current;

  const fitted = () => {
    const { size: s, width: w, height: h } = now.current;
    if (!s || !s.w || !s.h || !w || !h) return null;
    const k = Math.min(w / s.w, h / s.h);
    return { k, ox: (w - s.w * k) / 2, oy: (h - s.h * k) / 2, w, h, s };
  };
  const toScreen = (x: number, y: number) => {
    const f = fitted();
    if (!f) return null;
    return { x: f.w / 2 + v.tx + (f.ox + x * f.k - f.w / 2) * v.z, y: f.h / 2 + v.ty + (f.oy + y * f.k - f.h / 2) * v.z };
  };
  const toPage = (sx: number, sy: number) => {
    const f = fitted();
    if (!f) return null;
    const x = (f.w / 2 + (sx - f.w / 2 - v.tx) / v.z - f.ox) / f.k;
    const y = (f.h / 2 + (sy - f.h / 2 - v.ty) / v.z - f.oy) / f.k;
    return x >= 0 && y >= 0 && x < f.s.w && y < f.s.h ? { x, y } : null;
  };
  const bound = () => {
    const { width: w, height: h } = now.current;
    v.tx = clamp(v.tx, -((v.z - 1) * w) / 2, ((v.z - 1) * w) / 2);
    v.ty = clamp(v.ty, -((v.z - 1) * h) / 2, ((v.z - 1) * h) / 2);
  };
  const paint = (animated = false) => {
    const to = (n: number) => (animated ? withTiming(n, { duration: 180 }) : n);
    z.value = to(v.z);
    tx.value = to(v.tx);
    ty.value = to(v.ty);
    const at = now.current.mode === "cursor" && v.cx >= 0 ? toScreen(v.cx, v.cy) : null;
    px.value = to(at ? at.x : -DOT);
    py.value = to(at ? at.y : -DOT);
  };
  const flash = (x: number, y: number) => {
    setRing((was) => ({ x, y, n: (was?.n ?? 0) + 1 }));
    setTimeout(() => setRing((was) => (was && was.x === x && was.y === y ? null : was)), 320);
  };

  // One move and one scroll on the way at a time; what comes meanwhile joins the next.
  const flushMove = () => {
    if (v.moveBusy || !v.moveDirty || !now.current.held || v.cx < 0) return;
    v.moveBusy = true;
    v.moveDirty = false;
    void now.current.send("move", String(v.cx), String(v.cy)).finally(() => { v.moveBusy = false; flushMove(); });
  };
  const flushScroll = () => {
    if (v.scrollBusy || (!v.sdx && !v.sdy) || !now.current.held) return;
    const dx = v.sdx, dy = v.sdy;
    v.sdx = v.sdy = 0;
    v.scrollBusy = true;
    const atX = v.sx >= 0 ? v.sx : v.cx;
    const atY = v.sy >= 0 ? v.sy : v.cy;
    const args = atX >= 0 && atY >= 0 ? [String(dx), String(dy), String(atX), String(atY)] : [String(dx), String(dy)];
    void now.current.send("scroll", ...args).finally(() => { v.scrollBusy = false; flushScroll(); });
  };
  const click = (kind: "click" | "rightclick", x: number, y: number) => {
    const at = toScreen(x, y);
    if (at) flash(at.x, at.y);
    void now.current.send(kind, String(x), String(y));
  };

  useEffect(() => {
    if (size && v.cx < 0) (v.cx = size.w / 2, v.cy = size.h / 2);
    if (size) (v.cx = clamp(v.cx, 0, size.w - 1), v.cy = clamp(v.cy, 0, size.h - 1));
    bound();
    paint();
  }, [size?.w, size?.h, width, height, mode]);

  useImperativeHandle(ref, () => ({
    rightClick: () => {
      if (!now.current.held) return now.current.onBlocked();
      if (v.cx >= 0) click("rightclick", v.cx, v.cy);
    },
    fit: () => { v.z = 1; v.tx = v.ty = 0; paint(true); },
  }));

  const pinch = Gesture.Pinch().runOnJS(true)
    .onStart((e) => { Object.assign(v, { z0: v.z, tx0: v.tx, ty0: v.ty, fx: e.focalX, fy: e.focalY, zooming: false }); })
    .onUpdate((e) => {
      if (Math.abs(e.scale - 1) > 0.08) v.zooming = true;
      if (!v.zooming) return;
      const { width: w, height: h } = now.current;
      const next = clamp(v.z0 * e.scale, 1, MAX_ZOOM);
      // The point under the fingers stays under them as they spread and move.
      v.tx = v.fx - w / 2 - ((v.fx - w / 2 - v.tx0) * next) / v.z0 + (e.focalX - v.fx);
      v.ty = v.fy - h / 2 - ((v.fy - h / 2 - v.ty0) * next) / v.z0 + (e.focalY - v.fy);
      v.z = next;
      bound();
      paint();
    })
    .onEnd(() => {
      if (v.z >= 1.05) return;
      v.z = 1;
      v.tx = v.ty = 0;
      paint(true);
    })
    .onFinalize(() => { v.zooming = false; });

  const scroll = Gesture.Pan().runOnJS(true).minPointers(2).maxPointers(2)
    .onStart((e) => {
      v.lx = e.translationX;
      v.ly = e.translationY;
      const at = toPage(e.x, e.y);
      v.sx = at ? at.x : -1;
      v.sy = at ? at.y : -1;
    })
    .onUpdate((e) => {
      const f = fitted();
      const dx = e.translationX - v.lx, dy = e.translationY - v.ly;
      v.lx = e.translationX;
      v.ly = e.translationY;
      if (v.zooming || !f) return;
      // Natural scrolling: the page follows the fingers, at the size it's shown.
      v.sdx -= dx / (f.k * v.z);
      v.sdy -= dy / (f.k * v.z);
      flushScroll();
    })
    .onFinalize(() => { v.sx = v.sy = -1; });

  const drag = Gesture.Pan().runOnJS(true).maxPointers(1).minDistance(2)
    .onStart((e) => { v.lx = e.translationX; v.ly = e.translationY; })
    .onUpdate((e) => {
      const f = fitted();
      const dx = e.translationX - v.lx, dy = e.translationY - v.ly;
      v.lx = e.translationX;
      v.ly = e.translationY;
      if (!f) return;
      if (now.current.mode === "touch") {
        if (v.z > 1.05) (v.tx += dx, v.ty += dy, bound());
        else (v.sdx -= dx / f.k, v.sdy -= dy / f.k, flushScroll());
        return paint();
      }
      // Faster strokes go further, as a trackpad's do; slow ones stay precise.
      const gain = 1.1 + Math.min(Math.hypot(dx, dy) / 7, 2.4);
      v.cx = clamp(v.cx + (dx * gain) / (f.k * v.z), 0, f.s.w - 1);
      v.cy = clamp(v.cy + (dy * gain) / (f.k * v.z), 0, f.s.h - 1);
      // Zoomed in, the view follows the pointer near its edges.
      const at = toScreen(v.cx, v.cy);
      if (at && v.z > 1.05) {
        if (at.x < EDGE) v.tx += EDGE - at.x;
        if (at.x > f.w - EDGE) v.tx -= at.x - (f.w - EDGE);
        if (at.y < EDGE) v.ty += EDGE - at.y;
        if (at.y > f.h - EDGE) v.ty -= at.y - (f.h - EDGE);
        bound();
      }
      paint();
      v.moveDirty = true;
      flushMove();
    });

  const tap = Gesture.Tap().runOnJS(true).maxDistance(10)
    .onEnd((e, success) => {
      if (!success) return;
      if (!now.current.held) return now.current.onBlocked();
      if (now.current.mode === "cursor") return void (v.cx >= 0 && click("click", v.cx, v.cy));
      const at = toPage(e.x, e.y);
      if (!at) return;
      v.cx = at.x;
      v.cy = at.y;
      click("click", at.x, at.y);
    });

  const gesture = Gesture.Simultaneous(pinch, scroll, Gesture.Race(drag, tap));
  const layer = useAnimatedStyle(() => ({ transform: [{ translateX: tx.value }, { translateY: ty.value }, { scale: z.value }] }));
  const dot = useAnimatedStyle(() => ({ transform: [{ translateX: px.value - DOT / 2 }, { translateY: py.value - DOT / 2 }] }));

  return (
    <GestureDetector gesture={gesture}>
      <View style={st.fill} collapsable={false}>
        <Animated.View style={[st.fill, layer]}>{children}</Animated.View>
        {mode === "cursor" ? <Animated.View pointerEvents="none" style={[st.dot, dot]} /> : null}
        {ring ? <Animated.View key={ring.n} pointerEvents="none" entering={ZoomIn.duration(140)} exiting={FadeOut.duration(220)} style={[st.ring, { left: ring.x - RING / 2, top: ring.y - RING / 2 }]} /> : null}
      </View>
    </GestureDetector>
  );
}

const st = StyleSheet.create({
  fill: { flex: 1, overflow: "hidden" },
  dot: { position: "absolute", left: 0, top: 0, width: DOT, height: DOT, borderRadius: DOT / 2, backgroundColor: color.link, borderWidth: 2, borderColor: color.foreground },
  ring: { position: "absolute", width: RING, height: RING, borderRadius: RING / 2, borderWidth: 2, borderColor: color.link, backgroundColor: color.fill },
});
