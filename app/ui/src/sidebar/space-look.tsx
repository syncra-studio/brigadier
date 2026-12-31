import "../note/page.css";

import { type ReactElement, useRef, useState } from "react";

import { Button } from "../components/button";
import { cx } from "../components/cx";
import { Popover, PopoverContent, PopoverTrigger } from "../components/popover";
import { Segmented } from "../components/segmented";
import { Pencil } from "../icons";
import { SimpleSmile } from "../icons/note";
import { ImageSquare } from "../icons/tab";
import { Undo } from "../icons/thread";
import { drawnAs, hex, lookOf } from "./look";
import { GLYPHS, picked, SpaceMark } from "./space-mark";
import { PROJECT_ICONS } from "../../../shared/projects";
import type { Space } from "../../../shared/spaces";

/* A space's icon, picked on a popover: an emoji, one of our icons, or an image of your own. */

type Tab = "emoji" | "icons" | "image";

const TABS = [
  { value: "emoji", label: "Emoji" },
  { value: "icons", label: "Icons" },
  { value: "image", label: "Image" },
] as const;

/** The icon popover on `trigger`: `onIcon`, a pick to keep. */
export function IconPopover({ trigger, space, onIcon }: { trigger: ReactElement; space: Space; onIcon: (icon: string | null) => void }) {
  const kind = space.icon?.slice(0, space.icon.indexOf(":"));
  const [tab, setTab] = useState<Tab>(kind === "image" ? "image" : kind === "glyph" ? "icons" : "emoji");
  const file = useRef<HTMLInputElement>(null);
  const choice = "flex items-center justify-center rounded-control hover:bg-fill focus-visible:focus-ring aria-selected:bg-fill-hover";
  return (
    <Popover>
      <PopoverTrigger render={trigger} />
      <PopoverContent side="right" align="start" padded={false}>
        <div className="flex w-72 flex-col gap-2 p-2">
          <Segmented label="Icon" value={tab} options={TABS} onChange={setTab} fill />
          {tab === "emoji" && (
            <div role="listbox" aria-label="Emoji" className="note-emoji-grid">
              {PROJECT_ICONS.emoji.map((emoji) => (
                <button key={emoji} type="button" role="option" aria-label={emoji} aria-selected={space.icon === `emoji:${emoji}`} className="note-emoji-choice" onClick={() => onIcon(`emoji:${emoji}`)}>
                  {emoji}
                </button>
              ))}
            </div>
          )}
          {tab === "icons" && (
            <div role="listbox" aria-label="Icons" className="grid grid-cols-8 gap-0.5">
              {Object.entries(GLYPHS).map(([name, Glyph]) => (
                <button
                  key={name}
                  type="button"
                  role="option"
                  aria-label={name}
                  aria-selected={space.icon === `glyph:${name}`}
                  className={cx(choice, "size-8 text-muted-foreground hover:text-foreground aria-selected:text-foreground")}
                  onClick={() => onIcon(`glyph:${name}`)}
                >
                  <Glyph className="size-icon-md" />
                </button>
              ))}
            </div>
          )}
          {tab === "image" && (
            <div className="flex flex-col gap-3 px-1 pt-1">
              {kind === "image" && (
                <div className="flex items-center gap-4">
                  <SpaceMark space={space} size="size-16" />
                  <div className="flex flex-col gap-2">
                    <span className="flex items-center gap-2 text-2xs text-muted-foreground">
                      <SpaceMark space={space} size="size-4.25" />
                      In the sidebar
                    </span>
                    <span className="flex items-center gap-2 text-2xs text-muted-foreground">
                      <SpaceMark space={space} size="size-5" />
                      In the switcher
                    </span>
                  </div>
                </div>
              )}
              <p className="text-2xs text-faint-foreground">Shown square, rounded to the badge. PNG, JPG, GIF, WebP or SVG, up to 5 MB.</p>
              <div className="flex items-center gap-1">
                <Button size="sm" variant="soft" onClick={() => file.current?.click()}>
                  <ImageSquare />
                  Choose image…
                </Button>
                {kind === "image" && (
                  <Button size="sm" variant="ghost" className="ms-auto" onClick={() => onIcon(null)}>
                    <Undo />
                    Remove
                  </Button>
                )}
              </div>
              <input
                ref={file}
                hidden
                type="file"
                accept="image/png,image/jpeg,image/svg+xml,image/webp,image/gif"
                onChange={(event) => {
                  const chosen = event.target.files?.[0];
                  event.target.value = "";
                  // Rust copies it in from where it is on this Mac; till then it shows from the file.
                  const path = chosen && window.brigadier?.pathForFile(chosen);
                  if (!chosen || !path) return;
                  picked.set(path, URL.createObjectURL(chosen));
                  onIcon(`image:${path}`);
                }}
              />
            </div>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}

/** The space's icon, large on its colour, opening its picker. */
export function IconField({ space, onChange }: { space: Space; onChange: (part: Partial<Space>) => void }) {
  const own = space.icon?.startsWith("emoji:") ? space.icon.slice("emoji:".length) : null;
  return (
    <IconPopover
      space={space}
      onIcon={(icon) => onChange({ icon })}
      trigger={
        <button type="button" aria-label="Choose icon" data-field="icon" data-own={hex(drawnAs(lookOf(space).colours[0]!))} className="icon-tile app-no-drag relative flex size-14 shrink-0 cursor-pointer items-center justify-center focus-visible:focus-ring">
          {own ?? (space.icon || space.name ? <SpaceMark space={space} size="size-8 text-sm" /> : <SimpleSmile className="size-7 text-faint-foreground" />)}
          <span aria-hidden className="icon-edit absolute -end-1.5 -bottom-1.5 flex size-5.5 items-center justify-center rounded-full">
            <Pencil className="size-3" />
          </span>
        </button>
      }
    />
  );
}
