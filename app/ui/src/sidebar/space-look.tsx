import "../note/page.css";

import { type ReactElement, type ReactNode, useRef, useState } from "react";

import { Button } from "../components/button";
import { cx } from "../components/cx";
import { TooltipIconButton } from "../components/icon-button";
import { Popover, PopoverContent, PopoverTrigger } from "../components/popover";
import { Segmented } from "../components/segmented";
import { Slider } from "../components/slider";
import { ChevronLeft, ChevronRight, Pencil } from "../icons";
import { ImageSquare } from "../icons/tab";
import { Undo } from "../icons/thread";
import { TAGS } from "./row";
import { GLYPHS, picked, SpaceMark, spaceGround, spaceTint, WORN } from "./space-mark";
import { PROJECT_ICONS } from "../../../shared/projects";
import { ALL_SPACES, type Space } from "../../../shared/spaces";

/*
 * A space's look, on two popovers beside the sidebar. Its icon: an emoji, one of our icons, or an image of your own.
 * Its theme, Arc's way: a pad to pick any colour (every hue across, deeper downwards), the presets a page at a time
 * (the tiles, then each mixed into black), and how strongly it tints the window. Every pick keeps text clear and calm
 * (theme.css's [data-tint]), and the window wears it as it's picked.
 */

type Look = Pick<Space, "name" | "colour" | "hue" | "intensity" | "depth">;
type Tab = "emoji" | "icons" | "image";

const TABS = [
  { value: "emoji", label: "Emoji" },
  { value: "icons", label: "Icons" },
  { value: "image", label: "Image" },
] as const;

/** A deep preset's depth: its tile at half black. */
const DEEP = 100;

/** What the Theme row says of it. */
export function lookName(look: Look) {
  if (look.hue != null) return "Your own";
  const name = PROJECT_ICONS.colours[spaceTint(look)]!;
  return look.depth ? `Deep ${name.toLowerCase()}` : name;
}

/** A dot in a look's colour. */
export const LookDot = ({ look, className }: { look: Look; className?: string }) => <span aria-hidden {...spaceGround(look)} className={cx("tint-dot shrink-0 rounded-capsule", className)} />;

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
              {Object.entries(space.id === ALL_SPACES ? WORN : GLYPHS).map(([name, Glyph]) => (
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

/** The space's icon, large, opening its picker. */
export function IconField({ space, onChange, children }: { space: Space; onChange: (part: Partial<Space>) => void; children: ReactNode }) {
  return (
    <IconPopover
      space={space}
      onIcon={(icon) => onChange({ icon })}
      trigger={
        <button type="button" aria-label="Choose icon" className="relative flex size-16 shrink-0 cursor-pointer items-center justify-center rounded-surface bg-fill-subtle hover:bg-fill focus-visible:focus-ring aria-expanded:bg-fill">
          {children}
          <span aria-hidden className="absolute -end-1 -bottom-1 flex size-5 items-center justify-center rounded-capsule border border-border bg-menu text-muted-foreground shadow-overlay">
            <Pencil className="size-icon-xs" />
          </span>
        </button>
      }
    />
  );
}

/** The pad: any hue across, deeper downwards; dragged, arrow keys too. Its ring shows a colour of your own. */
function Pad({ look, onLook }: { look: Look; onLook: (part: Partial<Look>) => void }) {
  const pick = (event: React.PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const at = (value: number, size: number) => Math.min(1, Math.max(0, value / size));
    const depth = Math.round(at(event.clientY - box.top, box.height) * 20) * 5;
    onLook({ hue: Math.round(at(event.clientX - box.left, box.width) * 359), depth: depth || null });
  };
  const own = look.hue != null;
  const step = (hue: number, depth: number) => onLook({ hue: (hue + 360) % 360, depth: Math.min(100, Math.max(0, depth)) || null });
  return (
    <div
      role="group"
      tabIndex={0}
      aria-label="Any colour: hue across, deeper downwards"
      className="theme-pad relative h-48 cursor-crosshair touch-none overflow-hidden rounded-surface focus-visible:focus-ring"
      onPointerDown={(event) => (event.currentTarget.setPointerCapture(event.pointerId), pick(event))}
      onPointerMove={(event) => event.buttons === 1 && pick(event)}
      onKeyDown={(event) => {
        const [x, y] = { ArrowLeft: [-10, 0], ArrowRight: [10, 0], ArrowUp: [0, -10], ArrowDown: [0, 10] }[event.key] ?? [];
        if (x === undefined || y === undefined) return;
        event.preventDefault();
        step((look.hue ?? 0) + x, (look.depth ?? 0) + y);
      }}
    >
      {own ? (
        <span
          aria-hidden
          data-own={look.hue!}
          data-depth={look.depth ?? 0}
          className="theme-pad-ring pointer-events-none absolute flex size-7 -translate-1/2 items-center justify-center rounded-capsule border-2 border-foreground shadow-overlay"
        >
          <LookDot look={look} className="size-4.5" />
        </span>
      ) : (
        <p className="pointer-events-none absolute inset-x-0 top-1/2 -translate-y-1/2 text-center text-xs font-medium text-tile-ink">Tap to pick any colour</p>
      )}
    </div>
  );
}

/** The theme: the pad, the presets a page at a time, and intensity; each pick to `onLook`. */
export function ThemePanel({ look, onLook }: { look: Look; onLook: (part: Partial<Look>) => void }) {
  const [page, setPage] = useState(look.depth && look.hue == null ? 1 : 0);
  const preset = look.hue == null ? spaceTint(look) : null;
  return (
    <div className="flex w-80 flex-col gap-3 p-3">
      <Pad look={look} onLook={onLook} />
      <div className="flex items-center gap-0.5">
        <TooltipIconButton tooltip="Bright colours" size="icon-xs" disabled={page === 0} onClick={() => setPage(0)}>
          <ChevronLeft />
        </TooltipIconButton>
        <div role="radiogroup" aria-label={page ? "Deep colours" : "Bright colours"} className="grid flex-1 grid-cols-10 justify-items-center">
          {TAGS.map((_, index) => {
            const dot = { name: "", colour: index, depth: page ? DEEP : null };
            const chosen = preset === index && Boolean(look.depth) === Boolean(page);
            return (
              <button
                key={index}
                type="button"
                role="radio"
                aria-label={lookName(dot)}
                aria-checked={chosen}
                className="flex size-6 cursor-pointer items-center justify-center rounded-capsule hover:bg-fill focus-visible:focus-ring"
                onClick={() => onLook({ colour: index, hue: null, depth: dot.depth })}
              >
                <LookDot look={dot} className={cx("size-4.5", chosen && "outline-2 outline-offset-2 outline-foreground")} />
              </button>
            );
          })}
        </div>
        <TooltipIconButton tooltip="Deep colours" size="icon-xs" disabled={page === 1} onClick={() => setPage(1)}>
          <ChevronRight />
        </TooltipIconButton>
      </div>
      <div aria-hidden className="-mt-1.5 flex justify-center gap-1">
        {[0, 1].map((each) => (
          <span key={each} className={cx("size-1 rounded-capsule", each === page ? "bg-foreground" : "bg-fill-hover")} />
        ))}
      </div>
      <Slider
        wave
        label="Intensity"
        unit="%"
        range={{ min: 0, max: 100, step: 5, value: look.intensity ?? 100 }}
        onChange={(value) => onLook({ intensity: value === 100 ? null : value })}
      />
    </div>
  );
}
