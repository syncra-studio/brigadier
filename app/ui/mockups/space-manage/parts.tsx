// Mockup only: the sidebar's column, a space's badge, its header and the foot (sidebar.tsx, space.tsx and bottom.tsx's
// markup, copied as ../spaces/parts.tsx does so their states can be held), drawn for a space's look as data.ts has it:
// today's emoji or initials, and the proposed icon of ours or image of your own. Not the app.
import type { ComponentType, ReactNode } from "react";

import LOGO from "../../../main/icons/icon.png";
import { cx } from "../../src/components/cx";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "../../src/components/menu";
import { NavRow } from "../../src/components/nav";
import { Popover, PopoverContent, PopoverTrigger } from "../../src/components/popover";
import { SidebarPanel } from "../../src/components/sidebar";
import { Tooltip, TooltipContent, TooltipTrigger } from "../../src/components/tooltip";
import { BarChart, Bell, Bolt, Bug, Chat, Check, ChevronUpDown, Code, Cursor, Desktop, Document, Folder, Globe, House, Key, Lightbulb, Moon, Nodes, Phone, Pin, Plug, Plus, SettingsSlider, Sparkle, Stack, Star, Storage, Sun, Tag, Terminal, Tools, Tray, TrayFilled } from "../../src/icons";
import { Camera, Images, Lock, MapPin, Mic } from "../../src/icons/browser";
import type { IconProps } from "../../src/icons";
import { keysOf } from "../../src/shortcuts";
import { FootButton } from "../../src/sidebar/library";
import { ProjectBadge, TAGS } from "../../src/sidebar/row";
import type { Look } from "./data";

export const noop = () => {};

/** Our own icons a space can wear (`glyph:<name>`), eight to a row. */
export const GLYPHS: Record<string, ComponentType<IconProps>> = {
  House, Star, Bolt, Lightbulb, Sparkle, Globe, MapPin, Pin,
  Code, Terminal, Tools, Bug, Nodes, Plug, Storage, Desktop,
  Chat, Bell, Document, Folder, Tag, BarChart, Images, Camera,
  Mic, Phone, Key, Lock, Cursor, Sun, Moon, Stack,
};

/** A space's badge at `size`: an image of its own, one of our icons on its tint, else today's (emoji, or initials). */
export function Mark({ look, size = "size-4 text-badge", glyph = "size-3/4" }: { look: Look; size?: string; glyph?: string }) {
  const [kind, value = ""] = look.icon ? [look.icon.slice(0, look.icon.indexOf(":")), look.icon.slice(look.icon.indexOf(":") + 1)] : [];
  const badge = cx("shrink-0 overflow-hidden rounded-badge", size);
  if (kind === "image") return <img aria-hidden alt="" src={LOGO} className={cx(badge, "object-cover")} />;
  const Glyph = kind === "glyph" ? GLYPHS[value] : undefined;
  // Not named yet: its tint alone, no initial.
  if (!look.icon && !look.name) return <span aria-hidden className={cx(badge, TAGS[look.colour])} />;
  if (Glyph)
    return (
      <span aria-hidden className={cx(badge, "flex items-center justify-center text-tile-ink", TAGS[look.colour])}>
        <Glyph className={glyph} />
      </span>
    );
  return <ProjectBadge name={look.name || "N"} icon={look.icon} colour={look.colour} size={size} />;
}

/** The sidebar's column (AppSidebar's): `top` and the pins, the space's header and list, the foot. `page`: the
 *  column above the foot turned into a page, as Create and a space's settings are. `pull`: mid-swipe past the last
 *  space, the list held back and the + ring armed (sidebar.tsx's edge and ring, where swipe.ts holds them). */
export function Column({ top, pins, header, foot, page, pull = false, children }: { top?: ReactNode; pins?: ReactNode; header?: ReactNode; foot: ReactNode; page?: ReactNode; pull?: boolean; children?: ReactNode }) {
  return (
    <SidebarPanel>
      <div className="grid min-h-0 flex-1 grid-rows-1">
        <div className="sidebar-column col-start-1 row-start-1 flex min-h-0 min-w-0 flex-col gap-2.5">
          {page ?? (
            <>
              {top}
              {pins}
              <div className="relative -mx-4 flex min-h-0 flex-1 overflow-x-clip">
                <div data-space-active className={cx("flex h-full w-full shrink-0 flex-col gap-1.5 px-4", pull && "pulled")}>
                  {header}
                  <div className="scroll-edge-fade hide-scrollbar relative flex min-h-0 flex-1 flex-col overflow-y-auto">{children}</div>
                </div>
                <div aria-hidden className={cx("sidebar-new-edge", pull && "pulled-edge")} />
                <div aria-hidden data-armed={pull || undefined} className={cx("sidebar-new-band", pull && "pulled-band")}>
                  <svg viewBox="0 0 28 28" fill="none" className="sidebar-new-svg">
                    <circle cx="14" cy="14" r="12.25" className={cx("sidebar-new-arc", pull && "pulled-arc")} />
                    <path d="M14 9.5v9M9.5 14h9" className="sidebar-new-cross" />
                  </svg>
                </div>
              </div>
            </>
          )}
          {foot}
        </div>
      </div>
    </SidebarPanel>
  );
}

export type HeaderState = "rest" | "hover" | "open";

/**
 * A space's header (SpaceHeader's markup): its badge and name opening the switcher, as today. `control`: what its end
 * holds: today's "…" (only on hover, as now), or the proposed settings slider, faint at rest and lit on hover so it's
 * found. `state` holds a look in place: pointed at, or its control's surface open (`surface`, a menu or a panel).
 * `switcher`: the switcher open, its rows given.
 */
export function Header({ look, control = "settings", state = "rest", surface, menu, switcher }: { look: Look; control?: "settings" | "dots"; state?: HeaderState; surface?: ReactNode; menu?: ReactNode; switcher?: ReactNode }) {
  const lit = state !== "rest";
  const button = (
    <button
      type="button"
      aria-label={control === "dots" ? `${look.name} actions` : `${look.name} settings`}
      className={cx(
        "absolute end-1 top-1/2 flex size-6 -translate-y-1/2 cursor-pointer items-center justify-center rounded-control svg:size-icon-sm hover:bg-fill-hover focus-visible:focus-ring aria-expanded:bg-fill-hover",
        lit ? "text-foreground" : "text-faint-foreground",
        control === "dots" && !lit && "opacity-0",
      )}
    />
  );
  return (
    <div data-space-header className="group/row relative shrink-0">
      <Popover open={switcher ? true : undefined}>
        <PopoverTrigger render={<NavRow className={cx("pe-8 aria-expanded:bg-fill", lit && "bg-fill")} />}>
          <Mark look={look} />
          <span className="min-w-0 truncate text-xs font-semibold">{look.name}</span>
          <ChevronUpDown className={cx("size-icon-xs! text-faint-foreground", !lit && !switcher && "opacity-0")} />
        </PopoverTrigger>
        {switcher && (
          <PopoverContent side="bottom" align="start" padded={false} className="flex w-67 flex-col p-1.5">
            {switcher}
          </PopoverContent>
        )}
      </Popover>
      {menu ? (
        <DropdownMenu modal={false} open={state === "open" || undefined}>
          <DropdownMenuTrigger render={button}>{control === "dots" ? <DotsGlyph /> : <SettingsSlider />}</DropdownMenuTrigger>
          <DropdownMenuContent align="end">{menu}</DropdownMenuContent>
        </DropdownMenu>
      ) : surface ? (
        <Popover open={state === "open" || undefined}>
          <PopoverTrigger render={button}>
            <SettingsSlider />
          </PopoverTrigger>
          <PopoverContent side="bottom" align="start" alignOffset={-200} padded={false} className="w-72">
            {surface}
          </PopoverContent>
        </Popover>
      ) : (
        <Tooltip open={state === "hover" || undefined}>
          <TooltipTrigger render={button}>
            <SettingsSlider />
          </TooltipTrigger>
          <TooltipContent side="bottom">Space settings</TooltipContent>
        </Tooltip>
      )}
    </div>
  );
}

const DotsGlyph = () => (
  <svg width="1em" height="1em" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
    <circle cx="5" cy="12" r="1.75" />
    <circle cx="12" cy="12" r="1.75" />
    <circle cx="19" cy="12" r="1.75" />
  </svg>
);

/** The switcher's rows (SpaceHeader's popover): the Inbox, each space, New space. */
export function Switcher({ spaces, here, holds }: { spaces: Look[]; here: string; holds: (look: Look) => string }) {
  const ctrl = keysOf("show-space")[0]!;
  const row = "flex h-7.5 cursor-pointer items-center gap-2.25 rounded-menu-item px-2 text-xs hover:bg-fill focus-visible:focus-ring";
  return (
    <>
      <input placeholder="Jump to a space" aria-label="Jump to a space" className="h-7.5 rounded-control bg-transparent px-2 text-xs outline-none placeholder:text-faint-foreground" />
      <span aria-hidden className="my-1 h-px bg-border" />
      <button type="button" className={row}>
        <Tray className="size-4 shrink-0" />
        <span className="min-w-0 flex-1 truncate text-start">Inbox</span>
        <span className="shrink-0 text-2xs text-quiet-foreground">{ctrl.replace("1–9", "1")}</span>
      </button>
      {spaces.map((each, at) => (
        <button key={each.id} type="button" className={cx(row, each.id === here && "bg-fill-hover font-semibold")}>
          <Mark look={each} />
          <span className="min-w-0 truncate">{each.name}</span>
          <span className="shrink-0 text-2xs font-normal text-faint-foreground">{holds(each)}</span>
          <span className="flex-1" />
          {each.id === here && <Check className="size-icon-xs shrink-0" />}
          <span className="shrink-0 text-2xs font-normal text-quiet-foreground">{ctrl.replace("1–9", String(at + 2))}</span>
        </button>
      ))}
      <span aria-hidden className="my-1 h-px bg-border" />
      <button type="button" className={cx(row, "text-muted-foreground hover:text-foreground")}>
        <Plus className="size-icon-sm" />
        New space
      </button>
    </>
  );
}

/** A foot icon: a space (the Inbox has no look), lit when showing; a dot or the Inbox's count where something waits. */
export type FootIcon = { look?: Look; pressed?: boolean; dot?: boolean; count?: number };

/**
 * The foot (SidebarBottom's markup): the Library, the Inbox and the spaces' icons, then +. `fresh`: a space being made,
 * its icon lit at the end and the + gone, as today. `plus`: the + opening this menu, open, instead of making a space.
 */
export function Foot({ icons, fresh, plus }: { icons: FootIcon[]; fresh?: Look; plus?: ReactNode }) {
  const plusButton = <button type="button" aria-label="New" data-hidden={fresh ? true : undefined} className="sidebar-foot-button sidebar-plus-btn aria-expanded:bg-fill-hover aria-expanded:text-foreground" />;
  return (
    <div className="-mx-2 flex h-7.5 shrink-0 items-center">
      <FootButton tip="Library" shortcut={keysOf("library")[0]}>
        <Stack />
      </FootButton>
      <span className="min-w-2.5 flex-1" />
      <div className="hide-scrollbar scroll-edge-fade-x flex h-7.5 min-w-0 items-center gap-0.75 overflow-x-auto">
        {icons.map((each, at) => (
          <button key={each.look?.id ?? "inbox"} type="button" aria-label={each.look?.name ?? "Inbox"} aria-pressed={Boolean(each.pressed) && !fresh} className="sidebar-space-icon">
            {each.look ? <Mark look={each.look} size="size-4.25 text-badge" /> : each.pressed ? <TrayFilled className="size-4.25" /> : <Tray className="size-4.25" />}
            {each.dot && <span aria-hidden className="sidebar-space-dot" />}
            {at === 0 && each.count ? <span className="sidebar-space-count">{each.count}</span> : null}
          </button>
        ))}
        {fresh && (
          <button type="button" aria-label={fresh.name || "New space"} aria-pressed className="sidebar-space-icon">
            <Mark look={fresh} size="size-4.25 text-badge" />
          </button>
        )}
      </div>
      <span className="min-w-2.5 flex-1" />
      {plus ? (
        <DropdownMenu modal={false} open>
          <DropdownMenuTrigger render={plusButton}>
            <Plus />
          </DropdownMenuTrigger>
          <DropdownMenuContent side="top" align="end" alignOffset={-6} className="w-56">
            {plus}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : (
        <Tooltip>
          <TooltipTrigger render={plusButton}>
            <Plus />
          </TooltipTrigger>
          <TooltipContent side="top">New space</TooltipContent>
        </Tooltip>
      )}
    </div>
  );
}

/** What the drawing shows, at the window's foot. */
export function Caption({ children }: { children: string }) {
  return <p className="pointer-events-none fixed inset-x-0 bottom-1 z-popup text-center text-2xs text-quiet-foreground">{children}</p>;
}
