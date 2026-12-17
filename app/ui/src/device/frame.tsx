import { type ReactNode, useId, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { cx } from "../components/cx";

/** A button on a device's body, placed from the body's top left in the screen's units (shape.rs). */
export type BodyButton = { name: string; title?: string; x: number; y: number; w: number; h: number; image?: string; down?: string | null; onTop?: boolean; page?: number; usage?: number };
/**
 * The real model's body round its screen (shape.rs), in the screen's units: `insets` top, right, bottom, left. iOS:
 * Xcode's chrome as eight nine-slice pieces, clockwise from the top left, or `whole` where the model's composite is the
 * body's size. Android: the skin's back image at its place, and its mask over the display.
 */
export type Body = {
  insets: number[];
  radius?: number;
  nine?: { url: string; w: number; h: number }[];
  whole?: { url: string };
  back?: { url: string; x: number; y: number };
  mask?: string | null;
  buttons: BodyButton[];
};

/**
 * A device's screen as `sim_shape` reads it from data (D69, D70): w, h and radii (top left, top right, bottom
 * right, bottom left) in the screen's own units, `unit` of them to a point; `pixels` its native size and `scale` its
 * native pixels to a point (dp on Android). iOS: Xcode's device type, with its framebuffer mask, the exact outline
 * and any notch. Android: the running device's cut-out path, in its own path language (`@left`, `@dp`, `@bottom`).
 */
export type Shape = {
  kind: "phone" | "tablet";
  w: number;
  h: number;
  unit: number;
  radii: number[];
  home: boolean;
  island: boolean;
  /** iOS: the model has the Action button. */
  action?: boolean;
  mask?: string;
  cutout?: string;
  pixels?: { w: number; h: number };
  scale?: number;
  body?: Body;
};

/** Until a device's shape is read: a phone of today's proportions, with nothing cut out. */
export const PLAIN: Shape = { kind: "phone", w: 402, h: 874, unit: 1, radii: [55, 55, 55, 55], home: false, island: false };

// The drawn body, where no real one is found (no chrome, no skin, the art not fetched): a family table in points.
// Measured off the devices: an iPhone SE's chins and home button, an iPad's.
function bodyOf(shape: Shape) {
  const u = shape.unit;
  const real = shape.body;
  if (real) {
    const [top, right, bottom, left] = real.insets as [number, number, number, number];
    return { top, right, bottom, left, radii: shape.radii.map((r) => real.radius ?? r + Math.max(top, left)) };
  }
  if (shape.home) {
    const [side, chin, radius] = shape.kind === "tablet" ? [48, 112, 60] : [28, 110, 64];
    return { left: side * u, right: side * u, top: chin * u, bottom: chin * u, radii: [1, 2, 3, 4].map(() => radius * u) };
  }
  const bezel = (shape.kind === "tablet" ? 30 : 12) * u;
  return { left: bezel, right: bezel, top: bezel, bottom: bezel, radii: shape.radii.map((r) => r + bezel) };
}

/** The whole body's width and height, turned `turns` quarters, with its screen `screen` pixels wide as shown. */
export function bodyAt(shape: Shape, turns: number, screen: number) {
  const body = bodyOf(shape);
  const [bw, bh] = [shape.w + body.left + body.right, shape.h + body.top + body.bottom];
  const k = screen / (turns % 2 ? shape.h : shape.w);
  return turns % 2 ? { w: bh * k, h: bw * k } : { w: bw * k, h: bh * k };
}

/** The keyboard, as the one holding a body button pressed by Space or Return (DeviceFrame). */
const KEYS = -1;

/** A quarter turn left for each, as Tailwind's rotations. */
const TURNED = ["", "-rotate-90", "rotate-180", "rotate-90"];

/** The drawn body's side buttons, as shares of its height down its left or right edge: drawn, not pressable. */
function buttonsOf(shape: Shape, ios: boolean): { right: boolean; at: number; len: number }[] {
  if (shape.kind === "tablet") return [{ right: true, at: 0.1, len: 0.05 }, { right: true, at: 0.17, len: 0.05 }];
  if (!ios) return [{ right: true, at: 0.22, len: 0.07 }, { right: true, at: 0.33, len: 0.12 }];
  return [
    { right: false, at: 0.17, len: 0.035 },
    { right: false, at: 0.245, len: 0.065 },
    { right: false, at: 0.325, len: 0.065 },
    { right: true, at: 0.27, len: 0.1 },
  ];
}

/**
 * An Android skin's side buttons, found in its back image: what stands out past the body's right edge, each run of rows
 * a button. The edge is the one most rows end at, as a button may stand past the frame (Pixel 10) or inside it (Pixel 9).
 * shortcut: named as every Pixel's art has them, the power key above the volume rocker; read a skin's own button
 * data if a model ever differs.
 */
function sideButtons(image: HTMLImageElement, at: { x: number; y: number }): BodyButton[] {
  const [w, h] = [Math.min(64, image.naturalWidth), image.naturalHeight];
  const draw = w > 0 ? document.createElement("canvas").getContext("2d", { willReadFrequently: true }) : null;
  if (!draw) return [];
  [draw.canvas.width, draw.canvas.height] = [w, h];
  draw.drawImage(image, w - image.naturalWidth, 0);
  const alpha = draw.getImageData(0, 0, w, h).data;
  // Each row's last solid column in the strip, -1 for none.
  const ends = Array.from({ length: h }, (_, y) => {
    for (let x = w - 1; x >= 0; x--) if (alpha[(y * w + x) * 4 + 3]! > 128) return x + 1;
    return -1;
  });
  const solid = ends.filter((end) => end >= 0).sort((a, b) => a - b);
  const edge = solid[solid.length >> 1] ?? w;
  const runs: [number, number][] = [];
  for (let y = 0, start = -1; y <= h; y++) {
    const out = y < h && ends[y]! > edge + 2;
    if (out && start < 0) start = y;
    if (!out && start >= 0) (y - start > 20 && runs.push([start, y]), (start = -1));
  }
  // Pressed from a little inside the edge too, as only a sliver stands out.
  const [reach, from] = [24, image.naturalWidth - w + edge];
  const button = (name: string, [top, bottom]: [number, number]) => ({ name, x: at.x + from - reach, y: at.y + top, w: image.naturalWidth - from + reach, h: bottom - top });
  const [power, rocker] = runs;
  if (!power) return [];
  if (!rocker) return [button("power", power)];
  const middle = (rocker[0] + rocker[1]) / 2;
  return [button("power", power), button("volumeup", [rocker[0], middle]), button("volumedown", [middle, rocker[1]])];
}

/**
 * The device as hardware around its screen: the real model's body where its data is found (shape.rs), with its
 * buttons pressed through `onButton`, down at the press and up at the lift; else an even black bezel and rim (an SE's
 * or older iPad's chins and home button). The screen is clipped to its own outline, with the cut-out where the device
 * has one. The island shows only with no picture, as iOS draws it in its frames. `turns` turns the whole body that many
 * quarters left; `children` fill the screen the right way up. `width` is the screen's, at a zoom.
 */
export function DeviceFrame({
  shape,
  ios,
  turns = 0,
  live,
  width,
  className,
  onButton,
  children,
}: {
  shape: Shape;
  ios: boolean;
  turns?: number;
  live?: boolean;
  width?: number;
  className?: string;
  onButton?: (button: BodyButton, phase: "down" | "up") => void;
  children: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const node = box.current;
    if (!node) return;
    // Its size as laid out, fractions kept: a Pixel accurate body may be 643.5 pixels wide.
    const seen = new ResizeObserver(([each]) => {
      if (!each) return;
      const { width: w, height: h } = each.contentRect;
      // Drawn before the paint that resized it, so the body never trails its window's edge.
      flushSync(() => setRoom((was) => (was.w === w && was.h === h ? was : { w, h })));
    });
    seen.observe(node);
    return () => seen.disconnect();
  }, []);
  // An Android back image's own size and the buttons found in it, once it loads.
  const [back, setBack] = useState<{ url: string; w: number; h: number; buttons: BodyButton[] }>();
  // The buttons held down, by the pointer (or KEYS, the keyboard) holding each: every one let go at its own lift.
  const held = useRef(new Map<number, string>());
  const [pressed, setPressed] = useState<string[]>([]);
  const landscape = turns % 2 === 1;
  const body = bodyOf(shape);
  const real = shape.body;
  const [bw, bh] = [shape.w + body.left + body.right, shape.h + body.top + body.bottom];
  // Pixels to a screen unit: the whole body inside the box as laid out, whichever side holds it (Fit may cap either).
  const k = Math.min(room.w / (landscape ? bh : bw), room.h / (landscape ? bw : bh));
  const px = (n: number) => n * k;
  const thick = Math.max(2, px(4 * shape.unit));
  const screen = { left: px(body.left), top: px(body.top), width: px(shape.w), height: px(shape.h) };
  // Each part's place and size in pixels, as theme.css's device-at, device-size and device-corners read them.
  const at = (left: number, top: number, width: number, height: number) => ({ "data-left": left, "data-top": top, "data-width": width, "data-height": height });
  const corners = (radii: number[]) => ({ "data-tl": px(radii[0]!), "data-tr": px(radii[1]!), "data-br": px(radii[2]!), "data-bl": px(radii[3]!) });
  // Across the middle of a part `w` wide.
  const middle = (w: number) => (px(bw) - w) / 2;
  const [ear, earTop] = shape.kind === "tablet" ? [[px(10), px(10)], px(body.top / 2 - 5)] : [[px(60), px(6)], px(body.top / 2 - 3)];
  const home = px(60 * shape.unit);
  const backNow = real?.back && back?.url === real.back.url ? back : undefined;
  const buttons = real?.back ? (backNow?.buttons ?? []) : (real?.buttons ?? []);
  const press = (each: BodyButton, phase: "down" | "up", by: number) => {
    const holding = held.current.get(by);
    if (phase === "up" ? holding !== each.name : holding !== undefined || [...held.current.values()].includes(each.name)) return;
    if (phase === "down") held.current.set(by, each.name);
    else held.current.delete(by);
    setPressed([...held.current.values()]);
    onButton?.(each, phase);
  };
  const button = (each: BodyButton) => (
    <button
      key={each.name}
      type="button"
      tabIndex={onButton ? 0 : -1}
      aria-label={each.title ?? each.name}
      className={cx("device-at device-size app-no-drag absolute rounded-sm focus-visible:focus-ring", !onButton && "pointer-events-none", pressed.includes(each.name) && !each.image && "brightness-75")}
      {...at(px(each.x), px(each.y), px(each.w), px(each.h))}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        press(each, "down", event.pointerId);
      }}
      onPointerUp={(event) => press(each, "up", event.pointerId)}
      onPointerCancel={(event) => press(each, "up", event.pointerId)}
      onLostPointerCapture={(event) => press(each, "up", event.pointerId)}
      // Space or Return holds it as a press does, so an Action held a while is a hold here too; the device doesn't hear the key.
      onKeyDown={(event) => {
        if (event.key !== " " && event.key !== "Enter") return;
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) press(each, "down", KEYS);
      }}
      onKeyUp={(event) => {
        if (event.key !== " " && event.key !== "Enter") return;
        event.preventDefault();
        event.stopPropagation();
        press(each, "up", KEYS);
      }}
      onBlur={() => press(each, "up", KEYS)}
    >
      {each.image && <img alt="" draggable={false} src={(pressed.includes(each.name) && each.down) || each.image} className="pointer-events-none size-full" />}
    </button>
  );
  // The nine-slice pieces' places, clockwise from the top left: corners at their size, edges stretched between them.
  const nine = (pieces: { url: string; w: number; h: number }[]) => {
    const [tl, t, tr, r, br, b, bl, l] = pieces as [typeof pieces[0], typeof pieces[0], typeof pieces[0], typeof pieces[0], typeof pieces[0], typeof pieces[0], typeof pieces[0], typeof pieces[0]];
    const places: [typeof tl, number, number, number, number][] = [
      [tl, 0, 0, tl.w, tl.h],
      [t, tl.w, 0, bw - tl.w - tr.w, t.h],
      [tr, bw - tr.w, 0, tr.w, tr.h],
      [r, bw - r.w, tr.h, r.w, bh - tr.h - br.h],
      [br, bw - br.w, bh - br.h, br.w, br.h],
      [b, bl.w, bh - b.h, bw - bl.w - br.w, b.h],
      [bl, 0, bh - bl.h, bl.w, bl.h],
      [l, 0, tl.h, l.w, bh - tl.h - bl.h],
    ];
    // Each a hair wider and taller, so no seam shows between stretched pieces.
    return places.map(([piece, x, y, w, h], i) => <img key={i} alt="" draggable={false} src={piece.url} className="device-at device-size pointer-events-none absolute max-w-none" {...at(px(x), px(y), px(w) + 0.5, px(h) + 0.5)} />);
  };
  return (
    <div
      ref={box}
      className={cx("device-box relative shrink-0", Boolean(width) && "device-wide", className)}
      data-ratio={landscape ? bh / bw : bw / bh}
      data-width={width ? (width * (landscape ? bh : bw)) / (landscape ? shape.h : shape.w) : undefined}
    >
      {k > 0 && (
        <div className={cx("device-size absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2", TURNED[turns % 4])} data-width={px(bw)} data-height={px(bh)}>
          {real ? (
            <>
              {buttons.filter((each) => !each.onTop).map(button)}
              {real.nine && nine(real.nine)}
              {real.whole && <img alt="" draggable={false} src={real.whole.url} className="device-at device-size pointer-events-none absolute max-w-none" {...at(0, 0, px(bw), px(bh))} />}
              {real.back && (
                <img
                  alt=""
                  draggable={false}
                  src={real.back.url}
                  className={cx("device-at device-size pointer-events-none absolute max-w-none", !backNow && "invisible")}
                  {...at(px(real.back.x), px(real.back.y), px(backNow?.w ?? 0), px(backNow?.h ?? 0))}
                  onLoad={(event) => {
                    const image = event.currentTarget;
                    setBack({ url: image.src, w: image.naturalWidth, h: image.naturalHeight, buttons: sideButtons(image, real.back!) });
                  }}
                />
              )}
            </>
          ) : (
            buttonsOf(shape, ios).map((each, i) => (
              <span key={i} aria-hidden className="device-at device-size absolute rounded-full bg-device-button" {...at(each.right ? px(bw) - 0.5 : 0.5 - thick, each.at * px(bh), thick, each.len * px(bh))} />
            ))
          )}
          {/* Over a real body only its screen takes presses: a button tucked under the body's edge is pressed there too. */}
          <div className={cx("device-corners absolute inset-0", real ? "pointer-events-none" : "bg-device-bezel shadow-overlay ring-1 ring-device-rim")} {...corners(body.radii)}>
            {shape.home && !real && (
              <>
                {/* An iPhone's earpiece; an iPad's camera. */}
                <span aria-hidden className="device-at device-size absolute rounded-full bg-device-earpiece" {...at(middle(ear[0]!), earTop, ear[0]!, ear[1]!)} />
                <span
                  aria-hidden
                  className="device-at device-size device-home absolute rounded-full"
                  {...at(middle(home), px(body.top + shape.h + body.bottom / 2) - home / 2, home, home)}
                  data-ring={Math.max(1, px(3 * shape.unit))}
                />
              </>
            )}
            <div data-screen className="device-at device-size device-corners app-no-drag pointer-events-auto absolute overflow-hidden bg-surface-under" {...at(screen.left, screen.top, screen.width, screen.height)} {...corners(shape.radii)}>
              {turns % 4 ? (
                <div className={cx("device-size absolute top-1/2 left-1/2 flex -translate-x-1/2 -translate-y-1/2", TURNED[4 - (turns % 4)])} data-width={landscape ? screen.height : screen.width} data-height={landscape ? screen.width : screen.height}>
                  {children}
                </div>
              ) : (
                <div className="flex size-full">{children}</div>
              )}
              {shape.mask && <Mask url={shape.mask} shape={shape} />}
              {real?.mask && <img alt="" draggable={false} src={real.mask} className="pointer-events-none absolute inset-0 size-full max-w-none" />}
              {shape.island && !live && (
                <span aria-hidden className="device-at device-size absolute rounded-full bg-device-cutout" {...at((screen.width - px(126)) / 2, px(11), px(126), px(37))} />
              )}
              {shape.cutout && !real?.mask && <Cutout spec={shape.cutout} shape={shape} />}
            </div>
          </div>
          {real && buttons.filter((each) => each.onTop).map(button)}
        </div>
      )}
    </div>
  );
}

/** Xcode's framebuffer mask, its outside drawn as bezel over the screen: what hides there, as a notch's. */
function Mask({ url, shape }: { url: string; shape: Shape }) {
  const id = `mask${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  return (
    <svg aria-hidden className="pointer-events-none absolute inset-0 size-full" viewBox={`0 0 ${shape.w} ${shape.h}`} preserveAspectRatio="none">
      {/* White where the mask is clear, clear where it shows the screen: the mask turned inside out. */}
      <filter id={`${id}out`}>
        <feColorMatrix type="matrix" values="0 0 0 0 1 0 0 0 0 1 0 0 0 0 1 0 0 0 -1 1" />
      </filter>
      <mask id={id}>
        <image href={url} width={shape.w} height={shape.h} preserveAspectRatio="none" filter={`url(#${id}out)`} />
      </mask>
      <rect width={shape.w} height={shape.h} mask={`url(#${id})`} className="fill-device-bezel" />
    </svg>
  );
}

/**
 * Android's cut-out path (DisplayCutout's spec): SVG path data in pixels, x from the screen's middle unless `@left`
 * or `@right`, in dp after `@dp`; what follows `@bottom` sits on the bottom edge.
 */
function Cutout({ spec, shape }: { spec: string; shape: Shape }) {
  const [top, bottom] = spec.split("@bottom");
  const piece = (text: string | undefined, onBottom: boolean) => {
    const path = text?.replace(/@\w+/g, "").trim();
    if (!path) return null;
    const scale = /@dp/.test(spec) ? shape.unit : 1;
    const x = /@left/.test(text ?? "") ? 0 : /@right/.test(text ?? "") ? shape.w : shape.w / 2;
    return <path d={path} transform={`translate(${x} ${onBottom ? shape.h : 0}) scale(${scale})`} />;
  };
  return (
    <svg aria-hidden className="pointer-events-none absolute inset-0 size-full fill-device-cutout" viewBox={`0 0 ${shape.w} ${shape.h}`} preserveAspectRatio="none">
      {piece(top, false)}
      {piece(bottom, true)}
    </svg>
  );
}
