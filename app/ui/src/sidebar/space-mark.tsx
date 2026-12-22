import { type ComponentType, useState } from "react";

import { cx } from "../components/cx";
import { BarChart, Bell, Bolt, Bug, Chat, Code, Cursor, Desktop, Document, Folder, Globe, House, type IconProps, Key, Lightbulb, Moon, Nodes, Phone, Pin, Plug, Sparkle, Stack, Star, Storage, Sun, Tag, Terminal, Tools } from "../icons";
import { Camera, Images, Lock, MapPin, Mic } from "../icons/browser";
import { SpacesIcon } from "../icons/sidebar";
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
/** Those with All spaces' own, which no other space picks. */
export const WORN: typeof GLYPHS = { ...GLYPHS, Spaces: SpacesIcon };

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
  const Glyph = kind === "glyph" && value ? WORN[value] : undefined;
  if (Glyph)
    return (
      <span aria-hidden className={cx(BADGE, size, "flex items-center justify-center text-tile-ink", tint)}>
        <Glyph className={glyph} />
      </span>
    );
  if (!icon && !space.name.trim()) return <span aria-hidden className={cx(BADGE, size, tint)} />;
  return <ProjectBadge name={space.name} icon={kind === "emoji" ? icon : null} colour={space.colour} size={size} />;
}
