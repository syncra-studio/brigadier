import { type ComponentType, useState } from "react";

import { cx } from "../components/cx";
import { BarChart, Bell, Bolt, Bug, Chat, Code, Cursor, Desktop, Document, Folder, Globe, House, type IconProps, Key, Lightbulb, Moon, Nodes, Phone, Pin, Plug, Sparkle, Stack, Star, Storage, Sun, Tag, Terminal, Tools } from "../icons";
import { Camera, Images, Lock, MapPin, Mic } from "../icons/browser";
import { Tray, TrayFilled } from "../icons/sidebar";
import { ALL } from "./here";
import { ProjectBadge, TAGS, tintOf } from "./row";
import type { Space } from "../../../shared/spaces";

/** Our own icons a space can wear (`glyph:<name>`), eight to a row. */
export const GLYPHS: Record<string, ComponentType<IconProps>> = {
  House, Star, Bolt, Lightbulb, Sparkle, Globe, MapPin, Pin,
  Code, Terminal, Tools, Bug, Nodes, Plug, Storage, Desktop,
  Chat, Bell, Document, Folder, Tag, BarChart, Images, Camera,
  Mic, Phone, Key, Lock, Cursor, Sun, Moon, Stack,
};

/** An image picked but not yet copied in by Rust (`image:<its full path>`), shown from the file itself till then. */
export const picked = new Map<string, string>();

/** A space's colour (`tintOf`); the Inbox has none till one is picked. */
export const spaceTint = (space: Pick<Space, "id" | "name" | "colour">) => (space.id === ALL && space.colour == null ? undefined : tintOf(space));

const BADGE = "shrink-0 overflow-hidden rounded-badge";

/**
 * A space's badge at `size`: its image, one of our icons on its tint, its emoji or initials (as a project's); not named
 * yet, its tint alone. `glyph`: our icon's size inside it. The Inbox's own icon is the tray (`filled` where it's the
 * one showing), and with no colour its icon stands bare.
 */
export function SpaceMark({ space, size = "size-4 text-badge", glyph = "size-3/4", filled }: { space: Pick<Space, "id" | "name" | "icon" | "colour">; size?: string; glyph?: string; filled?: boolean }) {
  const [broken, setBroken] = useState<string>();
  const icon = space.icon === broken ? null : space.icon;
  const at = icon?.indexOf(":") ?? -1;
  const [kind, value] = icon && at > 0 ? [icon.slice(0, at), icon.slice(at + 1)] : [];
  const hue = spaceTint(space);
  const tint = hue === undefined ? undefined : TAGS[hue];
  if (kind === "image" && value) {
    const src = value.includes("/") || value.includes("\\") ? picked.get(value) : `/space-icon/${encodeURIComponent(space.id)}/${encodeURIComponent(value)}`;
    if (src) return <img aria-hidden alt="" src={src} onError={() => setBroken(icon!)} className={cx(BADGE, size, "object-cover")} />;
  }
  const Glyph = (kind === "glyph" && value ? GLYPHS[value] : undefined) ?? (space.id === ALL && kind !== "emoji" ? (filled ? TrayFilled : Tray) : undefined);
  if (Glyph && !tint) return <Glyph className={cx("shrink-0", size)} />;
  if (Glyph)
    return (
      <span aria-hidden className={cx(BADGE, size, "flex items-center justify-center text-tile-ink", tint)}>
        <Glyph className={glyph} />
      </span>
    );
  if (!icon && !space.name.trim()) return <span aria-hidden className={cx(BADGE, size, tint)} />;
  return <ProjectBadge name={space.name} icon={kind === "emoji" ? icon : null} colour={space.colour} size={size} />;
}
