// Mockup only: a space's look, proposed: its theme (light or dark, its tint, how strong) beside the sidebar, its icon
// (an emoji, one of our icons, or an image of your own), and both on one surface. Drawn with the kit's popover glass,
// segmented control, slider and badges; nothing is wired. Not the app.
import "../../src/note/page.css";

import type { ReactNode } from "react";

import { Button } from "../../src/components/button";
import { cx } from "../../src/components/cx";
import { Segmented } from "../../src/components/segmented";
import { Slider } from "../../src/components/slider";
import { Moon, Sparkle, Sun } from "../../src/icons";
import { ImageSquare } from "../../src/icons/tab";
import { Undo } from "../../src/icons/thread";
import { TAGS } from "../../src/sidebar/row";
import { PROJECT_ICONS } from "../../../shared/projects";
import type { Appearance, Look } from "./data";
import { GLYPHS, Mark, noop } from "./parts";

export type IconTab = "emoji" | "icons" | "image";

const Heading = ({ children }: { children: string }) => <p className="px-1 pb-1.5 text-xs font-medium text-muted-foreground">{children}</p>;

const MODES = [
  { value: "auto", label: <Labelled icon={<Sparkle />} word="Auto" />, tip: "Follow the Mac" },
  { value: "light", label: <Labelled icon={<Sun />} word="Light" /> },
  { value: "dark", label: <Labelled icon={<Moon />} word="Dark" /> },
] as const;

function Labelled({ icon, word }: { icon: ReactNode; word: string }) {
  return (
    <span className="flex items-center justify-center gap-1 svg:size-icon-xs">
      {icon}
      {word}
    </span>
  );
}

/** Light, dark, or the Mac's: the space's own, whatever the app's is. */
export function Modes({ mode }: { mode: Appearance }) {
  return <Segmented label="Appearance" value={mode} options={MODES} onChange={noop} fill />;
}

/** The ten tints, the space's ringed. `big`: the theme picker's, two rows of larger dots. */
export function Dots({ colour, big = false }: { colour: number; big?: boolean }) {
  return (
    <div role="listbox" aria-label="Colours" className={cx("grid", big ? "grid-cols-5 justify-items-center gap-y-2" : "grid-cols-10 gap-0.5")}>
      {TAGS.map((tag, index) => (
        <button
          key={tag}
          type="button"
          role="option"
          aria-label={PROJECT_ICONS.colours[index]}
          aria-selected={index === colour}
          className={cx("flex items-center justify-center rounded-capsule hover:bg-fill focus-visible:focus-ring aria-selected:bg-fill-hover", big ? "size-9" : "size-6.5")}
        >
          <span aria-hidden className={cx("rounded-capsule", tag, big ? "size-6" : "size-4.5", index === colour && "outline-2 outline-offset-2 outline-foreground")} />
        </button>
      ))}
    </div>
  );
}

/** How strong the tint washes the window; full is today's. */
export function Intensity({ value = 100 }: { value?: number }) {
  return <Slider label="Intensity" unit="%" range={{ min: 0, max: 100, step: 5, value }} onChange={noop} />;
}

/** 2a: the theme beside the sidebar, the window recolouring as you pick. */
export function ThemeBody({ look, mode, intensity }: { look: Look; mode: Appearance; intensity?: number }) {
  return (
    <div className="flex w-64 flex-col gap-3 p-3">
      <Modes mode={mode} />
      <Dots colour={look.colour} big />
      <span aria-hidden className="h-px bg-divider" />
      <Intensity value={intensity} />
    </div>
  );
}

const TABS = [
  { value: "emoji", label: "Emoji" },
  { value: "icons", label: "Icons" },
  { value: "image", label: "Image" },
] as const;

/** The icon's three kinds, a tab each: an emoji, one of our icons on the space's tint, or an image of your own. */
function IconTabs({ look, tab }: { look: Look; tab: IconTab }) {
  return (
    <div className="flex flex-col gap-2">
      <Segmented label="Icon" value={tab} options={TABS} onChange={noop} fill />
      {tab === "emoji" && (
        <div role="listbox" aria-label="Emoji" className="note-emoji-grid">
          {PROJECT_ICONS.emoji.map((emoji) => (
            <button key={emoji} type="button" role="option" aria-label={emoji} aria-selected={look.icon === `emoji:${emoji}`} className="note-emoji-choice">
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
              aria-selected={look.icon === `glyph:${name}`}
              className="flex size-8 items-center justify-center rounded-control text-muted-foreground hover:bg-fill hover:text-foreground focus-visible:focus-ring aria-selected:bg-fill-hover aria-selected:text-foreground"
            >
              <Glyph className="size-icon-md" />
            </button>
          ))}
        </div>
      )}
      {tab === "image" && (
        <div className="flex flex-col gap-3 px-1 pt-1">
          <div className="flex items-center gap-4">
            <Mark look={look} size="size-16" />
            <div className="flex flex-col gap-2">
              <span className="flex items-center gap-2 text-2xs text-muted-foreground">
                <Mark look={look} size="size-4.25" />
                In the sidebar
              </span>
              <span className="flex items-center gap-2 text-2xs text-muted-foreground">
                <Mark look={look} size="size-5" />
                In the switcher
              </span>
            </div>
          </div>
          <p className="text-2xs text-faint-foreground">A square of it is kept, rounded to the badge. PNG, JPG or SVG.</p>
          <div className="flex items-center gap-1">
            <Button size="sm" variant="soft">
              <ImageSquare />
              Choose image…
            </Button>
            <Button size="sm" variant="ghost" className="ms-auto">
              <Undo />
              Remove
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

/** 2b: the icon and its colour on one popover. */
export function IconBody({ look, tab }: { look: Look; tab: IconTab }) {
  return (
    <div className="flex w-72 flex-col gap-2 p-2">
      <IconTabs look={look} tab={tab} />
      <span aria-hidden className="h-px bg-divider" />
      <Heading>Colour</Heading>
      <Dots colour={look.colour} />
    </div>
  );
}

/** 2c: one surface for the whole look: the badge as it'll show, its icon, then its theme. */
export function LookBody({ look, tab, mode }: { look: Look; tab: IconTab; mode: Appearance }) {
  return (
    <div className="flex w-72 flex-col gap-2.5 p-2">
      <div className="flex items-center gap-2.5 px-1 pt-1">
        <Mark look={look} size="size-8 text-xs" glyph="size-4.5" />
        <div className="flex min-w-0 flex-col">
          <span className="truncate text-sm font-semibold">{look.name}</span>
          <span className="text-2xs text-faint-foreground">Icon and theme</span>
        </div>
      </div>
      <IconTabs look={look} tab={tab} />
      <span aria-hidden className="h-px bg-divider" />
      <Heading>Theme</Heading>
      <div className="flex flex-col gap-2.5 px-1">
        <Modes mode={mode} />
        <Dots colour={look.colour} />
        <Intensity />
      </div>
    </div>
  );
}
