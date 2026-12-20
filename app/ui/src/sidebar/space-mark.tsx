import { type ComponentType, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";

import { cx } from "../components/cx";
import { BarChart, Bell, Bolt, Bug, Chat, Code, Cursor, Desktop, Document, Folder, Globe, House, type IconProps, Key, Lightbulb, Moon, Nodes, Phone, Pin, Plug, Sparkle, Stack, Star, Storage, Sun, Tag, Terminal, Tools } from "../icons";
import { Camera, Images, Lock, MapPin, Mic } from "../icons/browser";
import { ProjectBadge, TAGS } from "./row";
import { GLYPHS as GLYPH_NAMES, iconOf, tintOf } from "../../../shared/sidebar";
import type { Space } from "../../../shared/spaces";

const ICONS: Record<(typeof GLYPH_NAMES)[number], ComponentType<IconProps>> = {
  House, Star, Bolt, Lightbulb, Sparkle, Globe, MapPin, Pin,
  Code, Terminal, Tools, Bug, Nodes, Plug, Storage, Desktop,
  Chat, Bell, Document, Folder, Tag, BarChart, Images, Camera,
  Mic, Phone, Key, Lock, Cursor, Sun, Moon, Stack,
};
/** Our own icons a space can wear (`glyph:<name>`), eight to a row, in shared/sidebar.ts's order. */
export const GLYPHS: Record<string, ComponentType<IconProps>> = Object.fromEntries(GLYPH_NAMES.map((name) => [name, ICONS[name]]));

/** An image picked but not yet copied in by Rust (`image:<its full path>`), shown from the file itself till then. */
export const picked = new Map<string, string>();

/** A space's colour. */
export const spaceTint = (space: Pick<Space, "name" | "colour">) => tintOf(space);

/** What an element wearing a space's look takes (theme.css's [data-tint]): its colour or own hue, intensity and depth. */
export const spaceGround = (space: Pick<Space, "name" | "colour" | "hue" | "intensity" | "depth">) => ({
  "data-tint": space.hue == null ? String(spaceTint(space)) : "own",
  "data-own": space.hue ?? undefined,
  "data-intensity": space.intensity ?? undefined,
  "data-depth": space.depth || undefined,
});

/** Whether the system is light now. */
const systemLight = () => matchMedia("(prefers-color-scheme: light)").matches;
const onScheme = (listener: () => void) => {
  const query = matchMedia("(prefers-color-scheme: light)");
  query.addEventListener("change", listener);
  return () => query.removeEventListener("change", listener);
};
/** The system going light or dark, for a space whose mode is auto. */
export const useSystemLight = () => useSyncExternalStore(onScheme, systemLight);

/** A space's window, light or dark (theme.css's [data-scheme]): its mode, auto as the system is (`light`). */
export const spaceScheme = (space: Pick<Space, "mode">, light = systemLight()) => ({
  "data-scheme": space.mode === "light" || (space.mode === "auto" && light) ? "light" : "dark",
});

/**
 * The scheme the window wears: a space going light or dark cross-fades the whole window (theme.css's data-scheme-fade),
 * not a flash. After a swipe, once its strip has settled (swipe.ts's data-swiping): the fade's snapshot would freeze it mid-slide.
 */
export function useFadedScheme(scheme: string | undefined) {
  const [shown, setShown] = useState(scheme);
  const wanted = useRef(scheme);
  wanted.current = scheme;
  useLayoutEffect(() => {
    if (scheme === shown) return;
    if (!shown || !scheme || typeof document.startViewTransition !== "function" || matchMedia("(prefers-reduced-motion: reduce)").matches) return setShown(scheme);
    let live = true;
    const fade = () => {
      if (!live) return;
      if (document.querySelector(".frame-ground[data-swiping]")) return void requestAnimationFrame(fade);
      const root = document.documentElement;
      root.dataset.schemeFade = "";
      const run = document.startViewTransition(() => flushSync(() => setShown(wanted.current)));
      latestFade = run;
      // A later fade may still be running: only the last one takes the mark off.
      void run.finished.finally(() => {
        if (latestFade === run) delete root.dataset.schemeFade;
      });
    };
    fade();
    return () => void (live = false);
  }, [scheme, shown]);
  return shown;
}
let latestFade: ViewTransition | null = null;

const BADGE = "shrink-0 overflow-hidden rounded-badge";

/**
 * A space's badge at `size`: its image, one of our icons on its tint, its emoji or initials (as a project's); not named
 * yet, its tint alone. `glyph`: our icon's size inside it.
 */
export function SpaceMark({ space, size = "size-4 text-badge", glyph = "size-3/4" }: { space: Pick<Space, "id" | "name" | "icon" | "colour">; size?: string; glyph?: string }) {
  const [broken, setBroken] = useState<string>();
  const icon = space.icon === broken ? null : space.icon;
  const { kind, value } = iconOf(icon);
  const tint = TAGS[spaceTint(space)];
  if (kind === "image" && value) {
    const src = value.includes("/") || value.includes("\\") ? picked.get(value) : `/space-icon/${encodeURIComponent(space.id)}/${encodeURIComponent(value)}`;
    if (src) return <img aria-hidden alt="" src={src} onError={() => setBroken(icon!)} className={cx(BADGE, size, "object-cover")} />;
  }
  const Glyph = kind === "glyph" && value ? GLYPHS[value] : undefined;
  if (Glyph)
    return (
      <span aria-hidden className={cx(BADGE, size, "flex items-center justify-center text-tile-ink", tint)}>
        <Glyph className={glyph} />
      </span>
    );
  if (!icon && !space.name.trim()) return <span aria-hidden className={cx(BADGE, size, tint)} />;
  return <ProjectBadge name={space.name} icon={kind === "emoji" ? icon : null} colour={space.colour} size={size} />;
}
