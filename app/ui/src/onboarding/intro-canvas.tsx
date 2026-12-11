import { useEffect, useRef } from "react";

import { PROJECT_SPECTRUM } from "../../../shared/projects";

/**
 * The onboarding's shared WebGL2 background: the graphite orb, burst into the window, and slowly
 * drifting project-colour wash (no video or image files). Driven from the music's audio clock so
 * the orb swells and bursts into the window right on the beat drop at 4.80 s, its haze clears over
 * 0.8 s, and once the headline arrives, a soft glow cycles through the ten project colours every
 * two beats (89 BPM).
 *
 * After Continue, the same canvas stays mounted behind every onboarding step without restarting,
 * easing smoothly into a calmer form: tint 0.14 instead of 0.30, drift at half speed, and a new
 * project colour every 8 s. Because the orb and pools are wholly soft, it renders at 1/3 CSS size
 * (1× DPR) and lets the GPU compositor scale it smoothly up to Retina size; once settled or calm it
 * ticks at 30 fps, and stops completely when hidden or under reduced motion.
 */

/** Beat drop in the welcome music, in seconds from its start, and the track's beat length (89 BPM). */
export const INTRO_DROP = 4.8;
export const INTRO_BEAT = 60 / 89;

/** Shared timeline (seconds from the music's start) for the canvas, mark, headline, and window staging. */
export const INTRO_T = {
  dimIn: [0.4, 1.5],
  orbIn: [0.5, 1.5],
  pop: INTRO_DROP - 0.18,
  popEnd: INTRO_DROP,
  haze: [INTRO_DROP, INTRO_DROP + 0.8],
  dimOut: [INTRO_DROP + 0.2, INTRO_DROP + 1.6],
  lights: INTRO_DROP + 0.5,
  markIn: [INTRO_DROP, INTRO_DROP + 0.22],
  markUp: [6.6, 7.5],
  words: 7.6,
  wordGap: 0.26,
  wordDur: 0.75,
  go: [9.2, 10.0],
  washFade: 2.5,
} as const;

export const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
export const seg = (t: number, [a, b]: readonly [number, number]) => clamp01((t - a) / (b - a));
export const easeOut = (x: number) => 1 - (1 - x) ** 3;
export const easeInOut = (x: number) => (x < 0.5 ? 4 * x * x * x : 1 - (-2 * x + 2) ** 3 / 2);

/** Resting timestamp used for settled and reduced-motion views. */
const SETTLED_T = 12;
/** Window-to-display height ratio used to keep the orb at the approved proportion inside the window. */
const WINDOW_HEIGHT_RATIO = 0.815;
/** Soft blobs/glows render at 1/3 CSS size (DPR 1) and scale smoothly on the GPU compositor. */
const CANVAS_SCALE = 1 / 3;
/** Low-rate cadence (ms) for the settled / calmer onboarding glow (30 fps). */
const CALM_STEP_MS = 1000 / 30;
/** Time (s) after which the intro is at rest and only the background glow moves. */
const IDLE_AFTER_S = INTRO_T.words + INTRO_T.washFade;
/** Welcome glow vs calmer onboarding-step glow parameters (calmer.html). */
const LIVELY_TINT = 0.3;
const CALM_TINT = 0.14;
const LIVELY_DRIFT = 1;
const CALM_DRIFT = 0.5;
const LIVELY_COLOUR_S = 2 * INTRO_BEAT;
const CALM_COLOUR_S = 8;
/** How long (s) the glow eases from the welcome screen's livelier pace to the calmer onboarding one. */
const CALM_EASE_S = 1.2;

type Vec3 = [number, number, number];

const BG_TOKENS = ["--color-intro-bg-0", "--color-intro-bg-1", "--color-intro-bg-2", "--color-intro-bg-3"] as const;
const ORB_TOKENS = ["--color-intro-orb-0", "--color-intro-orb-1", "--color-intro-orb-2"] as const;
const HAZE_TOKEN = "--color-intro-haze";

const VERTEX = `#version 300 es
in vec2 p;
void main() { gl_Position = vec4(p, 0.0, 1.0); }
`;

const FRAGMENT = `#version 300 es
precision mediump float;
out vec4 o;
uniform vec2 uRes;
uniform float uOrbR, uOrbOp, uWinOp, uHaze, uTintAmt;
uniform vec3 uTint;
uniform vec3 b0, b1, b2, b3, o0, o1, o2, hz;
uniform vec2 uP0, uP1, uP2, uP3, uP4, uG1, uG2, uL0, uL1, uL2;

// Big soft colour pools drifting slowly: centres precomputed once per frame on the CPU.
vec3 pools(vec2 q) {
  vec3 c = b0;
  vec2 d0 = q - uP0; c = mix(c, b1, 0.85 * exp(-dot(d0, d0) / 0.35));
  vec2 d1 = q - uP1; c = mix(c, b2, 0.70 * exp(-dot(d1, d1) / 0.45));
  vec2 d2 = q - uP2; c = mix(c, b3, 0.80 * exp(-dot(d2, d2) / 0.30));
  vec2 d3 = q - uP3; c = mix(c, b2, 0.60 * exp(-dot(d3, d3) / 0.25));
  vec2 d4 = q - uP4; c = mix(c, b1, 0.50 * exp(-dot(d4, d4) / 0.20));
  return c;
}

// The orb: three soft lobes turning around each other, heavily feathered.
vec4 orb(vec2 q) {
  vec2 d0 = q - uL0; float g0 = exp(-dot(d0, d0) / 0.32);
  vec2 d1 = q - uL1; float g1 = exp(-dot(d1, d1) / 0.32);
  vec2 d2 = q - uL2; float g2 = exp(-dot(d2, d2) / 0.32);
  float f = g0 + g1 + g2;
  vec3 c = (g0 * o2 + g1 * o1 + g2 * o0) / max(f, 1e-3);
  c = mix(c, o2, smoothstep(0.9, 1.6, f) * 0.5);
  float a = smoothstep(0.12, 0.95, f);
  return vec4(c * a, a);
}

void main() {
  vec2 px = gl_FragCoord.xy;
  px.y = uRes.y - px.y;
  vec2 d = px - uRes * 0.5;
  vec4 col = vec4(0.0);

  if (uWinOp > 0.0) {
    vec2 q = d / (uRes.y * 0.5);
    q.y = -q.y;
    // 200 deg graphite linear gradient as CSS lays it out.
    vec2 dir = vec2(-0.342, 0.940);
    float len = abs(uRes.x * dir.x) + abs(uRes.y * dir.y);
    float g = clamp(dot(d, dir) / len + 0.5, 0.0, 1.0);
    vec3 base = mix(mix(b0, b1, smoothstep(0.0, 0.35, g)), b2, smoothstep(0.35, 0.8, g));
    vec3 bg = base + (pools(q * (1.0 + uHaze * 0.6)) - b0) * 0.4;
    bg = mix(bg, hz, uHaze * 0.75);
    if (uTintAmt > 0.0) {
      vec2 t1 = q - uG1;
      vec2 t2 = q - uG2;
      bg += uTint * (exp(-dot(t1, t1) / 0.55) + 0.6 * exp(-dot(t2, t2) / 0.35)) * uTintAmt;
    }
    col = vec4(bg * uWinOp, uWinOp);
  }

  if (uOrbOp > 0.0) {
    vec4 ob = orb(d / uOrbR) * uOrbOp;
    col = ob + col * (1.0 - ob.a);
  }

  // Trig-free interleaved gradient noise so dark graphite gradients never band.
  float grain = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) - 0.5;
  col.rgb = clamp(col.rgb + (grain / 255.0) * 0.75 * col.a, 0.0, col.a);
  o = col;
}
`;

/** Resolves a theme.css colour token to 0–1 sRGB via a 1×1 2D canvas. */
function makeColourReader(): (token: string) => Vec3 {
  const styles = getComputedStyle(document.documentElement);
  const context = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  return (token: string): Vec3 => {
    const value = styles.getPropertyValue(token).trim();
    if (!value || !context) return [0, 0, 0];
    context.clearRect(0, 0, 1, 1);
    context.fillStyle = value;
    context.fillRect(0, 0, 1, 1);
    const [r = 0, g = 0, b = 0] = context.getImageData(0, 0, 1, 1).data;
    return [r / 255, g / 255, b / 255];
  };
}

function lerp3(a: Vec3, b: Vec3, k: number): Vec3 {
  return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
}

export function IntroCanvas({
  clock,
  clipped,
  settled,
  calm,
  still,
  onUnavailable,
  className,
}: {
  clock: (() => number) | null;
  clipped: boolean;
  settled: boolean;
  /** True on every onboarding step after Welcome: eases into 0.14 tint, half drift, 8 s per colour. */
  calm: boolean;
  still: boolean;
  /** WebGL can't draw here: the intro shows its end instead. */
  onUnavailable: () => void;
  className?: string;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const props = useRef({ clock, settled, calm, still, onUnavailable });
  const wakeRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    props.current = { clock, settled, calm, still, onUnavailable };
    wakeRef.current?.();
  }, [clock, settled, calm, still, onUnavailable]);

  useEffect(() => {
    const element = canvas.current;
    const gl = element?.getContext("webgl2", {
      antialias: false,
      depth: false,
      stencil: false,
      premultipliedAlpha: true,
      alpha: true,
      powerPreference: "low-power",
    });
    const program = gl && link(gl);
    if (!element || !gl || !program) {
      console.error("the intro can't draw with WebGL; it shows its end");
      // Chromium paints a canvas without its context white with a sad face, over the shell's dark.
      if (element) element.dataset.unavailable = "";
      props.current.onUnavailable();
      return;
    }
    const lost = () => {
      console.error("the intro lost its WebGL context; it shows its end");
      stopLoop();
      element.dataset.unavailable = "";
      props.current.onUnavailable();
    };
    element.addEventListener("webglcontextlost", lost);
    // Called through the prototype: a bare `gl.useProgram` reads as a React hook to the linter.
    WebGL2RenderingContext.prototype.useProgram.call(gl, program);
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const position = gl.getAttribLocation(program, "p");
    gl.enableVertexAttribArray(position);
    gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);

    const uniform = (name: string) => gl.getUniformLocation(program, name);
    const readColour = makeColourReader();
    BG_TOKENS.forEach((token, i) => gl.uniform3fv(uniform(`b${i}`), readColour(token)));
    ORB_TOKENS.forEach((token, i) => gl.uniform3fv(uniform(`o${i}`), readColour(token)));
    gl.uniform3fv(uniform("hz"), readColour(HAZE_TOKEN));
    const spectrum = PROJECT_SPECTRUM.map((name) => readColour(`--color-tile-${name.toLowerCase()}`));

    const u = {
      res: uniform("uRes"),
      orbR: uniform("uOrbR"),
      orbOp: uniform("uOrbOp"),
      winOp: uniform("uWinOp"),
      haze: uniform("uHaze"),
      tint: uniform("uTint"),
      tintAmt: uniform("uTintAmt"),
      p0: uniform("uP0"),
      p1: uniform("uP1"),
      p2: uniform("uP2"),
      p3: uniform("uP3"),
      p4: uniform("uP4"),
      g1: uniform("uG1"),
      g2: uniform("uG2"),
      l0: uniform("uL0"),
      l1: uniform("uL1"),
      l2: uniform("uL2"),
    };

    // Continuous phases so easing between the welcome glow and the calmer onboarding glow never jumps or restarts.
    const startedCalm = props.current.calm;
    let calmProgress = startedCalm ? 1 : 0;
    let driftPhase = SETTLED_T;
    let washPhase = Math.max(0, (SETTLED_T - INTRO_T.words) / LIVELY_COLOUR_S);
    let lastNow = performance.now();
    let raf = 0;
    let idleTimer: ReturnType<typeof setTimeout> | undefined;

    const stopLoop = () => {
      if (raf) {
        cancelAnimationFrame(raf);
        raf = 0;
      }
      if (idleTimer !== undefined) {
        clearTimeout(idleTimer);
        idleTimer = undefined;
      }
    };

    const renderFrame = (now: number) => {
      raf = 0;
      if (document.hidden) return;
      const dt = Math.min(Math.max((now - lastNow) / 1000, 0), 0.1);
      lastNow = now;

      const width = element.clientWidth;
      const height = element.clientHeight;
      const pixelsWide = Math.max(1, Math.ceil(width * CANVAS_SCALE));
      const pixelsHigh = Math.max(1, Math.ceil(height * CANVAS_SCALE));
      if (element.width !== pixelsWide || element.height !== pixelsHigh) {
        element.width = pixelsWide;
        element.height = pixelsHigh;
      }
      gl.viewport(0, 0, pixelsWide, pixelsHigh);

      const { clock: readClock, settled: done, calm: isCalm, still: frozen } = props.current;
      if (!done && !isCalm && !readClock) {
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
        return;
      }

      const targetCalm = isCalm ? 1 : 0;
      if (frozen) calmProgress = targetCalm;
      else if (calmProgress !== targetCalm) {
        const step = dt / CALM_EASE_S;
        calmProgress = targetCalm > calmProgress ? Math.min(1, calmProgress + step) : Math.max(0, calmProgress - step);
      }
      const ck = easeInOut(calmProgress);

      const introTime = readClock ? readClock() : SETTLED_T;
      const activeIntro = !done && !isCalm && introTime < IDLE_AFTER_S;

      let poolT: number;
      let orbOp = 0;
      let orbR = 1;
      let winOp = 1;
      let haze = 0;
      let tintAmt: number;

      if (activeIntro) {
        // Exact beat-synced intro timeline from the audio clock.
        poolT = introTime;
        driftPhase = introTime;
        washPhase = Math.max(0, (introTime - INTRO_T.words) / LIVELY_COLOUR_S);
        const pop = seg(introTime, [INTRO_T.pop, INTRO_T.popEnd]);
        const scaleRef = Math.min(width, height) / WINDOW_HEIGHT_RATIO;
        orbR =
          scaleRef *
          (0.06 + 0.05 * easeOut(seg(introTime, INTRO_T.orbIn))) *
          (1 + 0.04 * Math.sin(introTime * 2.1)) *
          (1 + pop * pop * 4.5);
        orbOp =
          easeOut(seg(introTime, INTRO_T.orbIn)) *
          (1 - seg(introTime, [INTRO_T.popEnd - 0.06, INTRO_T.popEnd + 0.04]));
        winOp = seg(introTime, [INTRO_T.pop + 0.02, INTRO_T.popEnd]);
        haze = 1 - easeInOut(seg(introTime, INTRO_T.haze));
        tintAmt = LIVELY_TINT * easeInOut(seg(introTime, [INTRO_T.words, INTRO_T.words + INTRO_T.washFade]));
      } else {
        if (!frozen) {
          const driftRate = LIVELY_DRIFT + (CALM_DRIFT - LIVELY_DRIFT) * ck;
          const washRate = 1 / LIVELY_COLOUR_S + (1 / CALM_COLOUR_S - 1 / LIVELY_COLOUR_S) * ck;
          driftPhase += dt * driftRate;
          washPhase += dt * washRate;
        }
        poolT = driftPhase;
        tintAmt = LIVELY_TINT + (CALM_TINT - LIVELY_TINT) * ck;
      }

      const wi = Math.max(0, Math.floor(washPhase));
      const tint = lerp3(
        spectrum[wi % spectrum.length]!,
        spectrum[(wi + 1) % spectrum.length]!,
        easeInOut(Math.max(0, washPhase) % 1),
      );

      gl.uniform2f(u.res, pixelsWide, pixelsHigh);
      gl.uniform1f(u.orbR, orbR * (pixelsHigh / Math.max(height, 1)));
      gl.uniform1f(u.orbOp, orbOp);
      gl.uniform1f(u.winOp, winOp);
      gl.uniform1f(u.haze, haze);
      gl.uniform3fv(u.tint, tint);
      gl.uniform1f(u.tintAmt, tintAmt);

      if (winOp > 0) {
        gl.uniform2f(u.p0, 0.15 + 0.15 * Math.sin(poolT * 0.21), 0.6 + 0.1 * Math.cos(poolT * 0.17));
        gl.uniform2f(u.p1, 0.6 + 0.2 * Math.cos(poolT * 0.19), 0.35 + 0.15 * Math.sin(poolT * 0.23));
        gl.uniform2f(u.p2, -0.75 + 0.25 * Math.sin(poolT * 0.13), -0.6 + 0.12 * Math.cos(poolT * 0.2));
        gl.uniform2f(u.p3, 0.1 + 0.4 * Math.sin(poolT * 0.11 + 1.0), -0.75 + 0.1 * Math.sin(poolT * 0.3));
        gl.uniform2f(u.p4, 0.85, -0.2 + 0.3 * Math.sin(poolT * 0.15));
        if (tintAmt > 0) {
          gl.uniform2f(u.g1, -0.75 + 0.2 * Math.sin(poolT * 0.2), -0.55 + 0.1 * Math.cos(poolT * 0.17));
          gl.uniform2f(u.g2, 0.8 + 0.1 * Math.cos(poolT * 0.23), 0.5 + 0.15 * Math.sin(poolT * 0.19));
        }
      }
      if (orbOp > 0) {
        const a0 = poolT * 0.9;
        const a1 = poolT * 1.15 + 2.1;
        const a2 = poolT * 1.4 + 4.2;
        gl.uniform2f(u.l0, 0.4 * Math.cos(a0), 0.4 * Math.sin(a0 * 1.3));
        gl.uniform2f(u.l1, 0.4 * Math.cos(a1), 0.4 * Math.sin(a1 * 1.3));
        gl.uniform2f(u.l2, 0.4 * Math.cos(a2), 0.4 * Math.sin(a2 * 1.3));
      }

      gl.drawArrays(gl.TRIANGLES, 0, 3);

      // Reduced motion draws a single resting frame; no rAF loop runs while nothing moves.
      if (frozen) return;
      // Once settled into the welcome or calmer onboarding glow, tick at 30 fps.
      if (!activeIntro) {
        const delay = Math.max(0, CALM_STEP_MS - (performance.now() - now));
        idleTimer = setTimeout(() => {
          idleTimer = undefined;
          if (!document.hidden) raf = requestAnimationFrame(renderFrame);
        }, delay);
      } else {
        raf = requestAnimationFrame(renderFrame);
      }
    };

    const wake = () => {
      if (document.hidden) return;
      lastNow = performance.now();
      stopLoop();
      raf = requestAnimationFrame(renderFrame);
    };
    wakeRef.current = wake;

    const onVis = () => (document.hidden ? stopLoop() : wake());
    document.addEventListener("visibilitychange", onVis);
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => props.current.still && wake()) : null;
    ro?.observe(element);
    wake();

    return () => {
      wakeRef.current = null;
      document.removeEventListener("visibilitychange", onVis);
      ro?.disconnect();
      element.removeEventListener("webglcontextlost", lost);
      delete element.dataset.unavailable;
      stopLoop();
      gl.deleteBuffer(buffer);
      gl.deleteProgram(program);
      // Its buffers go now, not whenever the canvas is collected.
      element.width = 1;
      element.height = 1;
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    };
  }, []);

  return <canvas ref={canvas} aria-hidden data-clipped={clipped || undefined} className={className} />;
}

function link(gl: WebGL2RenderingContext): WebGLProgram | null {
  const shader = (type: number, source: string) => {
    const made = gl.createShader(type);
    if (!made) return null;
    gl.shaderSource(made, source);
    gl.compileShader(made);
    if (!gl.getShaderParameter(made, gl.COMPILE_STATUS)) {
      console.error("an intro shader didn't compile", gl.getShaderInfoLog(made));
      return null;
    }
    return made;
  };
  const vertex = shader(gl.VERTEX_SHADER, VERTEX);
  const fragment = shader(gl.FRAGMENT_SHADER, FRAGMENT);
  const program = gl.createProgram();
  if (!vertex || !fragment || !program) return null;
  gl.attachShader(program, vertex);
  gl.attachShader(program, fragment);
  gl.linkProgram(program);
  gl.deleteShader(vertex);
  gl.deleteShader(fragment);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    console.error("the intro's shaders didn't link", gl.getProgramInfoLog(program));
    return null;
  }
  return program;
}
