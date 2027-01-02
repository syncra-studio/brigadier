import { useLayoutEffect, useSyncExternalStore } from "react";

import { tintOf } from "../../../shared/sidebar";
import type { Look, Shade, Side, Space } from "../../../shared/spaces";
import { store } from "../../../shared/store";

/*
 * The colours a space wears, worked out in oklch from what Rust keeps (shared/spaces.ts's Look): the ready ones, the
 * field own ones are picked on, and what the window takes from a look (theme.css's [data-look]).
 */

const clamp = (low: number, value: number, high: number) => Math.min(high, Math.max(low, value));

const labOf = ({ l, c, h }: Shade) => [l, c * Math.cos((h * Math.PI) / 180), c * Math.sin((h * Math.PI) / 180)] as const;
const shadeOf = (l: number, a: number, b: number): Shade => ({ l, c: Math.hypot(a, b), h: ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360 });

/** As sRGB, 0 to 255 each, clipped. */
export function rgbOf(colour: Shade): [number, number, number] {
  const [l, a, b] = labOf(colour);
  const L = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const M = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const S = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const out = [4.0767416621 * L - 3.3077115913 * M + 0.2309699292 * S, -1.2684380046 * L + 2.6097574011 * M - 0.3413193965 * S, -0.0041960863 * L - 0.7034186147 * M + 1.707614701 * S];
  return out.map((v) => Math.round(255 * clamp(0, v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055, 1))) as [number, number, number];
}
export const hex = (colour: Shade) => `#${rgbOf(colour).map((v) => v.toString(16).padStart(2, "0")).join("").toUpperCase()}`;

const linear = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
/** A typed colour code, or null when it isn't one. */
export function parse(text: string): Shade | null {
  const found = /^#?([0-9a-f]{6})$/i.exec(text.trim())?.[1];
  if (!found) return null;
  const [r, g, b] = [0, 2, 4].map((i) => linear(parseInt(found.slice(i, i + 2), 16) / 255)) as [number, number, number];
  const L = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const M = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const S = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return shadeOf(0.2104542553 * L + 0.793617785 * M - 0.0040720468 * S, 1.9779984951 * L - 2.428592205 * M + 0.4505937099 * S, 0.0259040371 * L + 0.7827717662 * M - 0.808675766 * S);
}

/** The ready colours: twelve pairs, a light and a dark one in the same place on both sides, warm before cold. Rust checks
 *  their count (check.rs's READY). */
const of = (name: string, l: number, c: number, h: number) => ({ name, at: { l, c, h } });
export const NAMED: Record<Side, { name: string; at: Shade }[]> = {
  light: [
    of("Linen", 0.957, 0.012, 84), of("Oat", 0.932, 0.026, 80), of("Apricot", 0.937, 0.035, 63), of("Shell", 0.929, 0.028, 36),
    of("Petal", 0.924, 0.026, 4), of("Heather", 0.915, 0.025, 326), of("Wisteria", 0.915, 0.029, 295), of("Haze", 0.925, 0.023, 266),
    of("Morning", 0.934, 0.024, 234), of("Sea glass", 0.93, 0.024, 186), of("Sage", 0.921, 0.028, 142), of("Willow", 0.94, 0.036, 110),
  ],
  dark: [
    of("Charcoal", 0.25, 0.004, 20), of("Walnut", 0.318, 0.023, 56), of("Chestnut", 0.33, 0.038, 40), of("Russet", 0.318, 0.042, 18),
    of("Mulberry", 0.305, 0.041, 350), of("Fig", 0.292, 0.036, 320), of("Dusk", 0.3, 0.042, 294), of("Midnight", 0.262, 0.035, 270),
    of("Harbour", 0.322, 0.037, 243), of("Lagoon", 0.318, 0.033, 203), of("Pine", 0.302, 0.033, 160), of("Loden", 0.318, 0.027, 122),
  ],
};
/** How a ready colour is worn until its sliders are moved. */
const PLAIN = { grain: 0, page: 50, shell: 50 };
/** A ready colour as it comes. */
export const fresh = (side: Side, i: number): Look => ({ side, colours: [NAMED[side][i]!.at], named: i, from: i, ...PLAIN });
/** Whether anything was changed since. */
export const touched = ({ named, grain, page, shell }: Look) => named === null || grain !== PLAIN.grain || page !== PLAIN.page || shell !== PLAIN.shell;

/** Whether a screen shows it as asked. */
const shows = (colour: Shade) => {
  const seen = parse(hex(colour))!;
  return Math.abs(seen.l - colour.l) < 0.006 && Math.abs(seen.c - colour.c) < 0.006;
};
/** A colour as it's drawn: past what a screen has, it pales and keeps its hue. */
export const drawnAs = (colour: Shade): Shade => {
  let { c } = colour;
  while (c > 0.002 && !shows({ ...colour, c })) c -= 0.002;
  return { ...colour, c };
};
/* The fullest each hue goes on a side, eased into its neighbours so none stands out of the field. */
const fullest = (l: number, cap: number) => {
  const each = Array.from({ length: 360 }, (_, h) => {
    let c = cap;
    while (c > 0.02 && !shows({ l, c, h })) c -= 0.002;
    return c;
  });
  return each.map((_, h) => Array.from({ length: 41 }, (_, i) => each[(h + i + 340) % 360]!).reduce((sum, c) => sum + c, 0) / 41);
};
// Worked out as the field is first shown.
const FULL: Partial<Record<Side, number[]>> = {};
const fullAt = (side: Side, h: number) => (FULL[side] ??= side === "light" ? fullest(0.89, 0.088) : fullest(0.34, 0.15))[Math.round(h) % 360]!;
/** The lightness a colour has before its Brightness is moved, and how far that goes: light stays light, dark stays dark. */
const middle = (side: Side, v: number) => (side === "light" ? 0.972 - 0.07 * v : 0.25 + 0.085 * v);
const ENDS = { light: [0.8, 0.99], dark: [0.15, 0.4] } as const;

/** The hue at the field's start. */
const FROM = 345;
/** The field: every hue across, from a breath of it at the top to its fullest at the foot. */
export const spot = (side: Side, x: number, v: number, bright = 50): Shade => {
  const h = (FROM + x * 360) % 360;
  const [low, high] = ENDS[side];
  const l = middle(side, v);
  return { l: bright < 50 ? low + ((l - low) * bright) / 50 : l + ((high - l) * (bright - 50)) / 50, c: v * fullAt(side, h), h };
};
/** Where on the field a colour stands, and its Brightness. */
export function placeOf(side: Side, { l, c, h }: Shade) {
  const v = clamp(0, c / fullAt(side, h), 1);
  const [low, high] = ENDS[side];
  const at = middle(side, v);
  return { x: ((h - FROM + 360) % 360) / 360, v, bright: clamp(0, l < at ? ((l - low) / (at - low)) * 50 : 50 + ((l - at) / (high - at)) * 50, 100) };
}
export const sideOf = ({ l }: Shade): Side => (l > 0.58 ? "light" : "dark");
/** A typed colour, brought to where words read on it. */
export const settle = (own: Shade): Shade => ({ ...own, l: clamp(ENDS[sideOf(own)][0], own.l, ENDS[sideOf(own)][1]) });
/** The same look on the other side: a ready colour's own partner, any other in its place there. */
export function turn(look: Look, side: Side): Look {
  if (side === look.side) return look;
  if (look.named !== null) return { ...look, side, colours: [NAMED[side][look.named]!.at] };
  return { ...look, side, colours: look.colours.map((each) => (({ x, v, bright }) => spot(side, x, v, bright))(placeOf(look.side, each))) };
}

/** The window's ground in a colour: as picked at 50, down to none of it at 0, up to its richest at 100, less so on dark, where strong colour glares; words always read on it. */
export function shellAt(side: Side, { l, c, h }: Shade, shell: number): Shade {
  const light = side === "light";
  const more = (shell - 50) / 50;
  if (more > 0) return drawnAs({ l: light ? Math.max(Math.min(l, 0.84), l - 0.045 * more) : l + 0.02 * more, c: c * (1 + (light ? 1.1 : 0.6) * more), h });
  const bare = light ? Math.max(l, 0.965) : Math.min(l, 0.25);
  return drawnAs({ l: l + (bare - l) * -more, c: c * (1 + more), h });
}

/** What an element wearing a look takes (theme.css's [data-look]): its own colour, the ground's three across, the page's and its grain. */
export type Worn = Record<"data-look" | "data-own" | "data-g1" | "data-g2" | "data-g3" | "data-page" | "data-grain", string>;
export function wear({ side, colours, grain, page, shell: much }: Look): Worn {
  const own = drawnAs(colours[0]!);
  const { l, c, h } = own;
  // A blend keeps one lightness, so only its hue moves.
  const shell = colours.map((each) => shellAt(side, drawnAs({ ...each, l }), much));
  const [first, last] = [shell[0]!, shell.at(-1)!];
  const [a, b] = [labOf(first), labOf(last)];
  const k = page / 200;
  return {
    "data-look": side,
    "data-own": hex(own),
    "data-g1": hex(first),
    "data-g2": hex(shell.length === 3 ? shell[1]! : shadeOf((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2)),
    "data-g3": hex(last),
    "data-page": hex(side === "light" ? { l: 1 - (1 - l) * k, c: c * k * 1.1, h } : { l: l * 0.7, c: c * k * 1.5, h }),
    "data-grain": String(grain / 100),
  };
}

const sideNow = store<Side>("dark");
/** Whether the window wears a light or a dark colour, for colours no token can carry (code, a terminal). */
export const useSide = (): Side => useSyncExternalStore(sideNow.subscribe, sideNow.get);

/** The window's root wears the open space's look too, for what's drawn over the app: menus, dialogs, sheets. */
export function useWorn(worn: Partial<Worn>): void {
  const key = JSON.stringify(worn);
  useLayoutEffect(() => {
    const root = document.documentElement;
    const names = Object.keys(worn);
    for (const name of names) root.setAttribute(name, worn[name as keyof Worn]!);
    sideNow.set((worn["data-look"] as Side | undefined) ?? "dark");
    return () => (names.forEach((name) => root.removeAttribute(name)), sideNow.set("dark"));
  }, [key]);
  useLayoutEffect(() => window.brigadier?.windowButtons(getComputedStyle(document.documentElement).getPropertyValue("--color-foreground").trim()), [worn["data-look"]]);
}

type Worded = Pick<Space, "name" | "colour" | "hue" | "intensity" | "depth" | "look">;
/** The project colours (theme.css's tile-*), by place. */
const TILES: Shade[] = [
  { l: 0.732, c: 0.165, h: 28 }, { l: 0.793, c: 0.147, h: 168 }, { l: 0.883, c: 0.165, h: 92 }, { l: 0.74, c: 0.144, h: 294 }, { l: 0.718, c: 0.142, h: 246 },
  { l: 0.785, c: 0.154, h: 61 }, { l: 0.847, c: 0.188, h: 128 }, { l: 0.792, c: 0.159, h: 342 }, { l: 0.747, c: 0.13, h: 272 }, { l: 0.75, c: 0.147, h: 359 },
];
const apart = (a: number, b: number) => Math.min(Math.abs(a - b), 360 - Math.abs(a - b));
const nearest = (list: readonly Shade[], h: number) => list.reduce((best, each, i) => (apart(each.h, h) < apart(list[best]!.h, h) ? i : best), 0);

const derived = new WeakMap<object, Look>();
/** A space's look; one with none wears the colour it had before: its tile's or own hue, mixed into the ground as its intensity and depth say, as the window's top showed it. */
export function lookOf(space: Worded): Look {
  if (space.look) return space.look;
  const had = derived.get(space);
  if (had) return had;
  const full = space.hue == null ? TILES[tintOf(space)]! : { l: 0.8, c: 0.13, h: space.hue };
  const lit = 1 - (space.depth ?? 0) / 200;
  const share = ((space.intensity ?? 100) / 100) * 0.45;
  const [r, g, b] = rgbOf({ l: full.l * lit, c: full.c * lit, h: full.h }).map((v) => Math.round((v * share + 19 * (1 - share)) * 0.54)) as [number, number, number];
  const seen = parse([r, g, b].map((v) => v.toString(16).padStart(2, "0")).join(""))!;
  const look: Look = { side: "dark", colours: [settle(seen)], named: null, from: nearest(NAMED.dark.map((each) => each.at), full.h), ...PLAIN };
  derived.set(space, look);
  return look;
}

/** What saving `look` sends: itself, and the nearest the phone has to it. */
export function kept(look: Look): Partial<Space> {
  const { c, h } = look.colours[0]!;
  return { look, colour: nearest(TILES, h), hue: Math.round(h) % 360, intensity: Math.min(100, Math.round(((c / 0.04) * 100 * look.shell) / 50)), depth: null };
}

/** A new space's: the first dark ready colour no other space wears. */
export function nextLook(list: readonly Worded[]): Look {
  const worn = new Set(list.map((each) => lookOf(each).from));
  const free = NAMED.dark.findIndex((_, i) => i > 0 && !worn.has(i));
  return fresh("dark", free < 0 ? 0 : free);
}
