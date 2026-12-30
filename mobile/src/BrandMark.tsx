// Brigadier's mark on the phone, as the desktop's onboarding/mark.tsx draws it, from the same geometry (app/shared/brand-mark.ts):
// the striped disc in one colour, or with `spectrum` the project colours sliding through it; with `spinning` its columns
// turn as the agent works, then coast to rest [D187].
import { useEffect, useReducer, useRef } from "react";
import Svg, { Circle, Defs, LinearGradient, Rect, Stop } from "react-native-svg";
import { barBox, columnsAt, CORE_RADIUS, REST, type Spin, SPECTRUM_STOPS, spectrumShift, spinStep } from "../../app/shared/brand-mark";
import { color, colorOf } from "./theme";

export function BrigadierMark({ width, height, size = width ?? 24, color: ink = color.foreground, spinning = false, spectrum = false }: { width?: number; height?: number; size?: number; color?: string; spinning?: boolean; spectrum?: boolean }) {
  const spin = useRef<Spin>({ ...REST });
  const turning = useRef(spinning);
  turning.current = spinning;
  const frame = useRef<number | null>(null);
  const [, draw] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (!spinning || frame.current !== null) return;
    let last = performance.now();
    const step = (now: number) => {
      const dt = Math.min(now - last, 50) / 1000;
      last = now;
      const on = spinStep(spin.current, dt, turning.current);
      frame.current = on ? requestAnimationFrame(step) : null;
      draw();
    };
    frame.current = requestAnimationFrame(step);
  }, [spinning]);
  useEffect(() => () => void (frame.current !== null && cancelAnimationFrame(frame.current)), []);
  const s = frame.current === null ? REST : spin.current;
  const fill = spectrum ? "url(#mark)" : ink;
  const columns = columnsAt(s, spectrum);
  return (
    <Svg width={width ?? size} height={height ?? size} viewBox="0 0 256 256">
      {spectrum && (
        <Defs>
          <LinearGradient id="mark" gradientUnits="userSpaceOnUse" x1={0} y1={0} x2={512} y2={0} gradientTransform={spectrumShift(s)}>
            {SPECTRUM_STOPS.map((name, index) => <Stop key={index} offset={index / (SPECTRUM_STOPS.length - 1)} stopColor={colorOf(`tile-${name.toLowerCase()}`)} />)}
          </LinearGradient>
        </Defs>
      )}
      {columns.map(({ column, x, stripe }) => <Rect key={`s${column}`} fill={fill} {...barBox(x, 4.4, stripe)} />)}
      <Circle cx={128} cy={128} r={CORE_RADIUS} fill={fill} />
      {columns.map(({ column, x, core }) => <Rect key={`c${column}`} fill={fill} {...barBox(x, 9.6, core)} />)}
    </Svg>
  );
}
