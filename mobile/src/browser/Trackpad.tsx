// The live tab's gesture surface: UI-thread 120 fps pinch/pan/cursor transforms with coalesced remote RPCs.
import { type ReactNode, type Ref, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, { FadeOut, runOnJS, useAnimatedStyle, useSharedValue, withTiming, ZoomIn } from "react-native-reanimated";
import { color } from "../theme";

export type Mode = "cursor" | "touch";
export type PadHandle = { rightClick(): void; fit(): void };
type Send = (kind: string, ...values: string[]) => Promise<void>;

const MAX_ZOOM = 5;
const EDGE = 48;
const RING = 36;
const DOT = 14;
const clamp = (n: number, low: number, high: number) => {
  "worklet";
  return Math.max(low, Math.min(high, n));
};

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
  // UI-thread shared state for 120 fps pinch, zoom, pan, and virtual pointer tracking.
  const z = useSharedValue(1);
  const tx = useSharedValue(0);
  const ty = useSharedValue(0);
  const cx = useSharedValue(-1);
  const cy = useSharedValue(-1);
  const px = useSharedValue(-DOT);
  const py = useSharedValue(-DOT);
  const z0 = useSharedValue(1);
  const tx0 = useSharedValue(0);
  const ty0 = useSharedValue(0);
  const fx = useSharedValue(0);
  const fy = useSharedValue(0);
  const zooming = useSharedValue(false);
  const lx = useSharedValue(0);
  const ly = useSharedValue(0);
  const sw = useSharedValue(size?.w ?? 0);
  const sh = useSharedValue(size?.h ?? 0);
  const vw = useSharedValue(width);
  const vh = useSharedValue(height);
  const isCursor = useSharedValue(mode === "cursor");
  const isHeld = useSharedValue(held);

  const [ring, setRing] = useState<{ x: number; y: number; n: number } | null>(null);
  const ringTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const now = useRef({ held, send, onBlocked });
  now.current = { held, send, onBlocked };
  const net = useRef({ cx: -1, cy: -1, sx: -1, sy: -1, sdx: 0, sdy: 0, moveDirty: false, moveBusy: false, scrollBusy: false }).current;

  useEffect(() => () => clearTimeout(ringTimer.current), []);

  const flash = useCallback((x: number, y: number) => {
    setRing((was) => ({ x, y, n: (was?.n ?? 0) + 1 }));
    clearTimeout(ringTimer.current);
    ringTimer.current = setTimeout(() => setRing((was) => (was && was.x === x && was.y === y ? null : was)), 320);
  }, []);

  const flushMove = useCallback(() => {
    if (net.moveBusy || !net.moveDirty || !now.current.held || net.cx < 0) return;
    net.moveBusy = true;
    net.moveDirty = false;
    void now.current.send("move", String(net.cx), String(net.cy)).finally(() => { net.moveBusy = false; flushMove(); });
  }, [net]);

  const flushScroll = useCallback(() => {
    if (net.scrollBusy || (!net.sdx && !net.sdy) || !now.current.held) return;
    const dx = net.sdx, dy = net.sdy;
    net.sdx = net.sdy = 0;
    net.scrollBusy = true;
    const atX = net.sx >= 0 ? net.sx : net.cx;
    const atY = net.sy >= 0 ? net.sy : net.cy;
    const args = atX >= 0 && atY >= 0 ? [String(dx), String(dy), String(atX), String(atY)] : [String(dx), String(dy)];
    void now.current.send("scroll", ...args).finally(() => { net.scrollBusy = false; flushScroll(); });
  }, [net]);

  const queueMove = useCallback((x: number, y: number) => {
    net.cx = x;
    net.cy = y;
    net.moveDirty = true;
    flushMove();
  }, [net, flushMove]);

  const queueScroll = useCallback((dx: number, dy: number, sx = -1, sy = -1) => {
    net.sdx += dx;
    net.sdy += dy;
    net.sx = sx;
    net.sy = sy;
    flushScroll();
  }, [net, flushScroll]);

  const doClick = useCallback((kind: "click" | "rightclick", pageX: number, pageY: number, screenX: number, screenY: number) => {
    net.cx = pageX;
    net.cy = pageY;
    if (screenX >= 0 && screenY >= 0) flash(screenX, screenY);
    void now.current.send(kind, String(pageX), String(pageY));
  }, [net, flash]);

  const notifyBlocked = useCallback(() => now.current.onBlocked(), []);

  useEffect(() => {
    sw.value = size?.w ?? 0;
    sh.value = size?.h ?? 0;
    vw.value = width;
    vh.value = height;
    isCursor.value = mode === "cursor";
    isHeld.value = held;
    if (size && size.w > 0 && size.h > 0) {
      if (cx.value < 0) {
        cx.value = size.w / 2;
        cy.value = size.h / 2;
        net.cx = size.w / 2;
        net.cy = size.h / 2;
      } else {
        cx.value = Math.max(0, Math.min(size.w - 1, cx.value));
        cy.value = Math.max(0, Math.min(size.h - 1, cy.value));
      }
      const maxX = ((z.value - 1) * width) / 2;
      const maxY = ((z.value - 1) * height) / 2;
      tx.value = Math.max(-maxX, Math.min(maxX, tx.value));
      ty.value = Math.max(-maxY, Math.min(maxY, ty.value));
      if (mode === "cursor" && width > 0 && height > 0) {
        const k = Math.min(width / size.w, height / size.h);
        const ox = (width - size.w * k) / 2;
        const oy = (height - size.h * k) / 2;
        px.value = width / 2 + tx.value + (ox + cx.value * k - width / 2) * z.value;
        py.value = height / 2 + ty.value + (oy + cy.value * k - height / 2) * z.value;
      } else {
        px.value = -DOT;
        py.value = -DOT;
      }
    }
  }, [size?.w, size?.h, width, height, mode, held]);

  useImperativeHandle(ref, () => ({
    rightClick: () => {
      if (!now.current.held) return now.current.onBlocked();
      const x = cx.value, y = cy.value;
      if (x >= 0 && y >= 0) doClick("rightclick", x, y, px.value, py.value);
    },
    fit: () => {
      z.value = withTiming(1, { duration: 180 });
      tx.value = withTiming(0, { duration: 180 });
      ty.value = withTiming(0, { duration: 180 });
      if (isCursor.value && sw.value > 0 && sh.value > 0 && vw.value > 0 && vh.value > 0 && cx.value >= 0) {
        const k = Math.min(vw.value / sw.value, vh.value / sh.value);
        const ox = (vw.value - sw.value * k) / 2;
        const oy = (vh.value - sh.value * k) / 2;
        px.value = withTiming(ox + cx.value * k, { duration: 180 });
        py.value = withTiming(oy + cy.value * k, { duration: 180 });
      }
    },
  }));

  const gesture = useMemo(() => {
    const syncPointer = () => {
      "worklet";
      if (!isCursor.value || cx.value < 0 || sw.value <= 0 || sh.value <= 0 || vw.value <= 0 || vh.value <= 0) {
        px.value = -DOT;
        py.value = -DOT;
        return;
      }
      const k = Math.min(vw.value / sw.value, vh.value / sh.value);
      const ox = (vw.value - sw.value * k) / 2;
      const oy = (vh.value - sh.value * k) / 2;
      px.value = vw.value / 2 + tx.value + (ox + cx.value * k - vw.value / 2) * z.value;
      py.value = vh.value / 2 + ty.value + (oy + cy.value * k - vh.value / 2) * z.value;
    };

    const pinch = Gesture.Pinch()
      .onStart((e) => {
        z0.value = z.value;
        tx0.value = tx.value;
        ty0.value = ty.value;
        fx.value = e.focalX;
        fy.value = e.focalY;
        zooming.value = false;
      })
      .onUpdate((e) => {
        if (Math.abs(e.scale - 1) > 0.08) zooming.value = true;
        if (!zooming.value) return;
        const w = vw.value, h = vh.value;
        const next = clamp(z0.value * e.scale, 1, MAX_ZOOM);
        const ntx = fx.value - w / 2 - ((fx.value - w / 2 - tx0.value) * next) / z0.value + (e.focalX - fx.value);
        const nty = fy.value - h / 2 - ((fy.value - h / 2 - ty0.value) * next) / z0.value + (e.focalY - fy.value);
        z.value = next;
        tx.value = clamp(ntx, -((next - 1) * w) / 2, ((next - 1) * w) / 2);
        ty.value = clamp(nty, -((next - 1) * h) / 2, ((next - 1) * h) / 2);
        syncPointer();
      })
      .onEnd(() => {
        if (z.value >= 1.05) return;
        z.value = withTiming(1, { duration: 180 });
        tx.value = withTiming(0, { duration: 180 });
        ty.value = withTiming(0, { duration: 180 });
        if (isCursor.value && cx.value >= 0 && sw.value > 0 && sh.value > 0 && vw.value > 0 && vh.value > 0) {
          const k = Math.min(vw.value / sw.value, vh.value / sh.value);
          const ox = (vw.value - sw.value * k) / 2;
          const oy = (vh.value - sh.value * k) / 2;
          px.value = withTiming(ox + cx.value * k, { duration: 180 });
          py.value = withTiming(oy + cy.value * k, { duration: 180 });
        }
      })
      .onFinalize(() => { zooming.value = false; });

    const scroll = Gesture.Pan().minPointers(2).maxPointers(2)
      .onStart((e) => { lx.value = e.translationX; ly.value = e.translationY; })
      .onUpdate((e) => {
        const dx = e.translationX - lx.value;
        const dy = e.translationY - ly.value;
        lx.value = e.translationX;
        ly.value = e.translationY;
        if (zooming.value || sw.value <= 0 || sh.value <= 0 || vw.value <= 0 || vh.value <= 0) return;
        const k = Math.min(vw.value / sw.value, vh.value / sh.value);
        const ox = (vw.value - sw.value * k) / 2;
        const oy = (vh.value - sh.value * k) / 2;
        const pageX = clamp((vw.value / 2 + (e.x - vw.value / 2 - tx.value) / z.value - ox) / k, 0, sw.value - 1);
        const pageY = clamp((vh.value / 2 + (e.y - vh.value / 2 - ty.value) / z.value - oy) / k, 0, sh.value - 1);
        runOnJS(queueScroll)(-dx / (k * z.value), -dy / (k * z.value), pageX, pageY);
      });

    const drag = Gesture.Pan().maxPointers(1).minDistance(2)
      .onStart((e) => { lx.value = e.translationX; ly.value = e.translationY; })
      .onUpdate((e) => {
        const dx = e.translationX - lx.value;
        const dy = e.translationY - ly.value;
        lx.value = e.translationX;
        ly.value = e.translationY;
        if (sw.value <= 0 || sh.value <= 0 || vw.value <= 0 || vh.value <= 0) return;
        const k = Math.min(vw.value / sw.value, vh.value / sh.value);
        const w = vw.value, h = vh.value;
        if (!isCursor.value) {
          if (z.value > 1.05) {
            tx.value = clamp(tx.value + dx, -((z.value - 1) * w) / 2, ((z.value - 1) * w) / 2);
            ty.value = clamp(ty.value + dy, -((z.value - 1) * h) / 2, ((z.value - 1) * h) / 2);
          } else {
            runOnJS(queueScroll)(-dx / k, -dy / k);
          }
          return;
        }
        const gain = 1.1 + Math.min(Math.hypot(dx, dy) / 7, 2.4);
        cx.value = clamp(cx.value + (dx * gain) / (k * z.value), 0, sw.value - 1);
        cy.value = clamp(cy.value + (dy * gain) / (k * z.value), 0, sh.value - 1);
        const ox = (w - sw.value * k) / 2;
        const oy = (h - sh.value * k) / 2;
        const sx = w / 2 + tx.value + (ox + cx.value * k - w / 2) * z.value;
        const sy = h / 2 + ty.value + (oy + cy.value * k - h / 2) * z.value;
        if (z.value > 1.05) {
          let ntx = tx.value, nty = ty.value;
          if (sx < EDGE) ntx += EDGE - sx;
          if (sx > w - EDGE) ntx -= sx - (w - EDGE);
          if (sy < EDGE) nty += EDGE - sy;
          if (sy > h - EDGE) nty -= sy - (h - EDGE);
          tx.value = clamp(ntx, -((z.value - 1) * w) / 2, ((z.value - 1) * w) / 2);
          ty.value = clamp(nty, -((z.value - 1) * h) / 2, ((z.value - 1) * h) / 2);
        }
        syncPointer();
        runOnJS(queueMove)(cx.value, cy.value);
      });

    const tap = Gesture.Tap().maxDistance(10)
      .onEnd((e, success) => {
        if (!success) return;
        if (!isHeld.value) return void runOnJS(notifyBlocked)();
        if (isCursor.value) {
          if (cx.value >= 0) runOnJS(doClick)("click", cx.value, cy.value, px.value, py.value);
          return;
        }
        if (sw.value <= 0 || sh.value <= 0 || vw.value <= 0 || vh.value <= 0) return;
        const k = Math.min(vw.value / sw.value, vh.value / sh.value);
        const ox = (vw.value - sw.value * k) / 2;
        const oy = (vh.value - sh.value * k) / 2;
        const pageX = (vw.value / 2 + (e.x - vw.value / 2 - tx.value) / z.value - ox) / k;
        const pageY = (vh.value / 2 + (e.y - vh.value / 2 - ty.value) / z.value - oy) / k;
        if (pageX >= 0 && pageY >= 0 && pageX < sw.value && pageY < sh.value) {
          cx.value = pageX;
          cy.value = pageY;
          runOnJS(doClick)("click", pageX, pageY, e.x, e.y);
        }
      });

    return Gesture.Simultaneous(pinch, scroll, Gesture.Race(drag, tap));
  }, [queueMove, queueScroll, doClick, notifyBlocked]);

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
