import "../note/page.css";

import { type ReactElement, useRef, useState } from "react";

import { Button } from "../components/button";
import { cx } from "../components/cx";
import { Popover, PopoverContent, PopoverTrigger } from "../components/popover";
import { Segmented } from "../components/segmented";
import { Slider } from "../components/slider";
import { ImageSquare } from "../icons/tab";
import { Undo } from "../icons/thread";
import { TAGS, tintOf } from "./row";
import { GLYPHS, picked, SpaceMark } from "./space-mark";
import { PROJECT_ICONS } from "../../../shared/projects";
import type { Space } from "../../../shared/spaces";

/*
 * A space's look on one glass popover: its badge as it'll show, its icon (an emoji, one of our icons, or an image of your
 * own), its colour and how strongly it tints the window. Every colour at every intensity keeps text clear (theme.css's
 * [data-tint]), so there is no light or dark to pick.
 */

export type LookChange = Partial<Pick<Space, "icon" | "colour" | "intensity">>;
type Tab = "emoji" | "icons" | "image";

const TABS = [
  { value: "emoji", label: "Emoji" },
  { value: "icons", label: "Icons" },
  { value: "image", label: "Image" },
] as const;

const Heading = ({ children }: { children: string }) => <p className="px-1 pb-1.5 text-xs font-medium text-muted-foreground">{children}</p>;

/** `onLook`: a pick, to keep. `onHold`: the intensity while its slider is held, shown before it's kept. */
export function LookBody({ space, onLook, onHold }: { space: Space; onLook: (part: LookChange) => void; onHold: (intensity: number) => void }) {
  const kind = space.icon?.slice(0, space.icon.indexOf(":"));
  const [tab, setTab] = useState<Tab>(kind === "image" ? "image" : kind === "glyph" ? "icons" : "emoji");
  const [held, setHeld] = useState<number | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const colour = tintOf(space);
  const choice = "flex items-center justify-center rounded-control hover:bg-fill focus-visible:focus-ring aria-selected:bg-fill-hover";
  return (
    <div className="flex w-72 flex-col gap-2.5 p-2">
      <div className="flex items-center gap-2.5 px-1 pt-1">
        <SpaceMark space={space} size="size-8 text-xs" glyph="size-4.5" />
        <div className="flex min-w-0 flex-col">
          <span className="truncate text-sm font-semibold">{space.name.trim() || "New space"}</span>
          <span className="text-2xs text-faint-foreground">Icon and colour</span>
        </div>
      </div>
      <div className="flex flex-col gap-2">
        <Segmented label="Icon" value={tab} options={TABS} onChange={setTab} fill />
        {tab === "emoji" && (
          <div role="listbox" aria-label="Emoji" className="note-emoji-grid">
            {PROJECT_ICONS.emoji.map((emoji) => (
              <button key={emoji} type="button" role="option" aria-label={emoji} aria-selected={space.icon === `emoji:${emoji}`} className="note-emoji-choice" onClick={() => onLook({ icon: `emoji:${emoji}` })}>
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
                onClick={() => onLook({ icon: `glyph:${name}` })}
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
                <Button size="sm" variant="ghost" className="ms-auto" onClick={() => onLook({ icon: null })}>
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
                onLook({ icon: `image:${path}` });
              }}
            />
          </div>
        )}
      </div>
      <span aria-hidden className="h-px bg-divider" />
      <Heading>Colour</Heading>
      <div className="flex flex-col gap-2.5 px-1">
        <div role="listbox" aria-label="Colours" className="grid grid-cols-10 gap-0.5">
          {TAGS.map((tag, index) => (
            <button
              key={tag}
              type="button"
              role="option"
              aria-label={PROJECT_ICONS.colours[index]}
              aria-selected={index === colour}
              className={cx(choice, "size-6.5 rounded-capsule")}
              onClick={() => onLook({ colour: index })}
            >
              <span aria-hidden className={cx("size-4.5 rounded-capsule", tag, index === colour && "outline-2 outline-offset-2 outline-foreground")} />
            </button>
          ))}
        </div>
        <Slider
          label="Intensity"
          unit="%"
          range={{ min: 0, max: 100, step: 5, value: held ?? space.intensity ?? 100 }}
          onChange={(value) => {
            setHeld(value);
            onHold(value);
          }}
          onCommit={(value) => {
            setHeld(null);
            onLook({ intensity: value === 100 ? null : value });
          }}
        />
      </div>
    </div>
  );
}

/** The look popover on `trigger`, beside the sidebar. */
export function LookPopover({ trigger, space, onLook, onHold, open, onOpenChange, side = "right" }: {
  trigger: ReactElement;
  space: Space;
  onLook: (part: LookChange) => void;
  onHold: (intensity: number) => void;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  side?: "right" | "bottom";
}) {
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger render={trigger} />
      <PopoverContent side={side} align="start" padded={false}>
        <LookBody space={space} onLook={onLook} onHold={onHold} />
      </PopoverContent>
    </Popover>
  );
}
