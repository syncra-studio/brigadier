import "../note/page.css";

import { useRef, useState } from "react";

import { cx } from "../components/cx";
import { Button } from "../components/button";
import { TooltipIconButton } from "../components/icon-button";
import { Popover, PopoverContent, PopoverTrigger } from "../components/popover";
import { Pencil } from "../icons";
import { ImageSquare } from "../icons/tab";
import { Undo } from "../icons/thread";
import { ProjectBadge, TAGS } from "../sidebar/row";
import { hueOf } from "../sidebar/words";
import { PROJECT_ICONS } from "../../../shared/projects";

const { colours: NAMES, emoji: EMOJI } = PROJECT_ICONS;

const Heading = ({ children }: { children: string }) => <p className="px-1 pt-1 pb-1.5 text-xs font-medium text-muted-foreground">{children}</p>;

/**
 * The project's icon beside its Name, a button that opens its picker: initials on a colour, an emoji, or an image of
 * your own, and back to the folder's logo or initials at the foot. `onChange` gets Rust's icon: `tag:<n>` (the colour,
 * kept beside the icon), `emoji:<it>`, `image:<path>` (copied in by Rust), or "".
 */
export function IconPicker({
  id,
  name,
  icon,
  colour,
  hideColours = false,
  previewUrl,
  resetLabel = "Use folder's",
  disabled = false,
  triggerClassName,
  big = false,
  onChange,
  onPreviewUrl,
  onOpenChange,
  defaultOpen = false,
  images = true,
}: {
  id: string;
  name: string;
  icon?: string | null;
  /** Its colour (0–9) picked; none: its name's. */
  colour?: number | null;
  /** Hide the colour grid when colours sit outside the popover (New project page). */
  hideColours?: boolean;
  /** Local object URL for an image picked before the project exists in Rust. */
  previewUrl?: string | null;
  resetLabel?: string;
  disabled?: boolean;
  triggerClassName?: string;
  /** A tile at the head of its project's settings, not a row's small badge. */
  big?: boolean;
  onChange: (icon: string) => void;
  onPreviewUrl?: (url: string | null) => void;
  onOpenChange?: (open: boolean) => void;
  defaultOpen?: boolean;
  /** Offer an image of your own: a space has only colours and emoji. */
  images?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const file = useRef<HTMLInputElement>(null);
  const setPopover = (next: boolean) => {
    setOpen(next);
    onOpenChange?.(next);
  };
  const pick = (next: string, url: string | null = null) => {
    onPreviewUrl?.(url);
    onChange(next);
    setPopover(false);
  };
  const tint = colour ?? hueOf(name, TAGS.length);
  return (
    <Popover open={open} onOpenChange={(next) => !disabled && setPopover(next)}>
      <PopoverTrigger render={<TooltipIconButton tooltip="Change icon" size={big ? "icon-code" : "icon-md"} disabled={disabled} className={cx("aria-expanded:bg-fill", big && "relative", triggerClassName)} />}>
        {previewUrl && icon?.startsWith("image:") ? (
          <img aria-hidden alt="" src={previewUrl} className="size-5 shrink-0 rounded-badge object-cover" />
        ) : (
          <ProjectBadge id={id || undefined} name={name || "N"} icon={icon} colour={colour} size={big ? "size-8 text-xs" : "size-5 text-badge"} />
        )}
        {/* At rest, so the tile reads as something you can change. */}
        {big && (
          <span aria-hidden className="absolute -end-1.5 -bottom-1.5 flex size-5 items-center justify-center rounded-capsule border border-border bg-menu text-muted-foreground shadow-overlay">
            <Pencil className="size-icon-xs" />
          </span>
        )}
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 p-2">
        {!hideColours && (
          <>
            <Heading>Colour</Heading>
            <div role="listbox" aria-label="Colours" className="mb-2 grid grid-cols-10 gap-0.5">
              {TAGS.map((tag, index) => (
                <button
                  key={tag}
                  type="button"
                  role="option"
                  aria-label={NAMES[index]}
                  aria-selected={tint === index}
                  className="flex size-6.5 items-center justify-center rounded-control hover:bg-fill focus-visible:focus-ring aria-selected:bg-fill"
                  onClick={() => pick(`tag:${index}`)}
                >
                  <ProjectBadge name={name || "N"} colour={index} size="size-4.5 text-badge" />
                </button>
              ))}
            </div>
          </>
        )}
        <Heading>Emoji</Heading>
        <div role="listbox" aria-label="Emoji" className="note-emoji-grid">
          {EMOJI.map((emoji) => (
            <button key={emoji} type="button" role="option" aria-label={emoji} aria-selected={icon === `emoji:${emoji}`} className="note-emoji-choice" onClick={() => pick(`emoji:${emoji}`)}>
              {emoji}
            </button>
          ))}
        </div>
        <div className="mt-1 flex items-center gap-1 border-t border-divider pt-2">
          {images && (
            <Button size="sm" variant="ghost" onClick={() => file.current?.click()}>
              <ImageSquare />
              Choose image…
            </Button>
          )}
          {icon && (
            <Button size="sm" variant="ghost" className="ms-auto" onClick={() => pick("")}>
              <Undo />
              {resetLabel}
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
            // Rust copies it in from where it is on this Mac.
            const path = chosen && window.brigadier?.pathForFile(chosen);
            if (path) pick(`image:${path}`, chosen ? URL.createObjectURL(chosen) : null);
          }}
        />
      </PopoverContent>
    </Popover>
  );
}
