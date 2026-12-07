// The fake devices, cards, menus and windows S.6's gallery (c.tsx) draws its looks with.
import { type ReactNode, useEffect, useState } from "react";

import { Button } from "../../src/components/button";
import { cx } from "../../src/components/cx";
import { DeviceFrame, type Shape } from "../../src/device/frame";
import { EmptyState } from "../../src/components/empty-state";
import { TooltipIconButton } from "../../src/components/icon-button";
import { itemClasses, menuSurface, MenuRow, DropdownMenuLabel } from "../../src/components/menu";
import {
  ArrowLeft,
  ArrowRotateCw,
  Check,
  ChevronDown,
  ChevronRight,
  DotsHorizontal,
  ExternalLink,
  House,
  Minus,
  Phone,
  Plus,
  X,
} from "../../src/icons";
import { Camera } from "../../src/icons/browser";
import { MinimizeRight } from "../../src/icons/note";

type Platform = "ios" | "android";
type Fake = { name: string; os: string; platform: Platform; holder?: string };
export const IPHONE: Fake = { name: "iPhone 17 Pro", os: "iOS 27.2", platform: "ios", holder: "Claude · Checkout flow" };
export const SE: Fake = { name: "iPhone SE (3rd generation)", os: "iOS 27.2", platform: "ios" };
export const PIXEL: Fake = { name: "Medium Phone", os: "Android 16", platform: "android", holder: "Codex · Login bug" };

/** A drawn app screen where the live canvas goes, in the theme's tokens. */
function Screen({ platform, title = platform === "ios" ? "Settings" : "Inbox" }: { platform: Platform; title?: string }) {
  const rows = platform === "ios" ? ["Wi-Fi", "Bluetooth", "Cellular", "Notifications", "Sounds", "Focus", "Screen Time", "General", "Display"] : ["Ada Lovelace", "Grace Hopper", "Alan Turing", "Katherine Johnson", "Linus T.", "Margaret H.", "Tim B-L"];
  return (
    <div className="flex size-full flex-col bg-background text-2xs">
      <div className="flex justify-between px-4 pt-2 font-semibold">
        <span>9:41</span>
        <span>100%</span>
      </div>
      <p className={cx("px-3 pt-3 pb-2 font-semibold", platform === "ios" ? "text-base" : "text-sm")}>{title}</p>
      <ul className="flex flex-col">
        {rows.map((row) => (
          <li key={row} className="flex items-center gap-2 border-b border-divider px-3 py-2">
            {platform === "android" && <span className="size-4 shrink-0 rounded-full bg-muted" />}
            {row}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The phone's frame, as S.3's tab draws it; a state with no screen shows inside it (D5). */
function Frame({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cx("relative flex aspect-9/19 shrink-0 overflow-hidden rounded-alert border-4 border-muted bg-surface-under", className)}>{children}</div>;
}

/** Under the phone: Home, Rotate, Screenshot, Record; Back first on Android. */
function Pill({ platform, attached }: { platform: Platform; attached?: boolean }) {
  return (
    <div className={cx("flex items-center gap-0.5 p-0.5", attached ? "w-full justify-center border-t border-divider pt-1" : "rounded-capsule border border-border bg-menu shadow-overlay")}>
      {platform === "android" && (
        <TooltipIconButton tooltip="Back" size="icon-md" className="rounded-capsule">
          <ArrowLeft />
        </TooltipIconButton>
      )}
      <TooltipIconButton tooltip="Home" shortcut="⇧⌘H" size="icon-md" className="rounded-capsule">
        <House />
      </TooltipIconButton>
      <TooltipIconButton tooltip="Rotate right" shortcut="⌘→" size="icon-md" className="rounded-capsule">
        <ArrowRotateCw />
      </TooltipIconButton>
      <TooltipIconButton tooltip="Save screenshot" shortcut="⌘S" size="icon-md" className="rounded-capsule">
        <Camera />
      </TooltipIconButton>
      <TooltipIconButton tooltip="Record video" shortcut="⌘R" size="icon-md" className="rounded-capsule">
        <svg viewBox="0 0 16 16" aria-hidden><circle cx="8" cy="8" r="5" className="fill-destructive" /></svg>
      </TooltipIconButton>
    </div>
  );
}

export const icon = (tooltip: string, glyph: ReactNode, shortcut?: string) => (
  <TooltipIconButton tooltip={tooltip} shortcut={shortcut} size="icon-md">
    {glyph}
  </TooltipIconButton>
);
const HOLDER_DOT = <span className="size-1.5 shrink-0 rounded-full bg-success" />;

/** The device picker's trigger: its name and OS with a chevron. */
function PickerTrigger({ d, open }: { d: Fake; open?: boolean }) {
  return (
    <button type="button" className={cx("flex min-w-0 items-center gap-1 rounded-control px-1.5 py-1 text-label hover:bg-fill", open && "bg-fill")}>
      <span className="truncate font-medium">{d.name}</span>
      <span className="shrink-0 text-muted-foreground">{d.os}</span>
      <ChevronDown className="size-icon-sm shrink-0 text-muted-foreground" />
    </button>
  );
}

const MENUS = ["Edit", "Device", "View"];
/** A menu row like Claude's: Edit, Device, View, then the zoom buttons. */
function MenuBar({ open }: { open?: string }) {
  return (
    <div className="flex h-8 shrink-0 items-center gap-0.5 px-1.5 text-label">
      {MENUS.map((m) => (
        <button key={m} type="button" className={cx("rounded-control px-2 py-1 hover:bg-fill", open === m && "bg-fill")}>
          {m}
        </button>
      ))}
      <div className="flex-1" />
      {icon("Zoom out", <Minus />, "⌘−")}
      <button type="button" className="rounded-control bg-fill px-1.5 py-1 text-xs">Fit</button>
      <button type="button" className="rounded-control px-1.5 py-1 text-xs text-muted-foreground">1×</button>
      {icon("Zoom in", <Plus />, "⌘+")}
    </div>
  );
}

/** One device card. "a": Claude's two rows (picker and icons; menus and zoom) with a floating pill. "b": one line
 * with the holder and a "…" menu, the pill on the card's foot. */
export function Card({ d, look = "a", screen, menu, picker, className, phone = "w-51", off }: { d: Fake; look?: "a" | "b"; screen?: ReactNode; menu?: string; picker?: boolean; className?: string; phone?: string; off?: boolean }) {
  const grey = off ? "opacity-disabled pointer-events-none" : undefined;
  return (
    <div className={cx("flex min-w-0 flex-col rounded-card border border-border bg-background", className)}>
      {look === "a" ? (
        <>
          <div className="flex h-9 shrink-0 items-center gap-1 border-b border-divider px-1.5">
            <span className="cursor-grab px-0.5 text-muted-foreground">⠿</span>
            <PickerTrigger d={d} open={picker} />
            <div className="flex-1" />
            {icon("Picture in picture", <MinimizeRight />, "⌥⌘P")}
            {icon("Close", <X />)}
          </div>
          {d.holder && (
            <div className="flex items-center gap-1.5 px-3 pt-1.5 text-xs text-muted-foreground">
              {HOLDER_DOT}
              <span className="truncate">{d.holder}</span>
            </div>
          )}
          <div className={grey}>
            <MenuBar open={menu} />
          </div>
        </>
      ) : (
        <div className="flex h-9 shrink-0 items-center gap-1 border-b border-divider px-1.5">
          <span className="cursor-grab px-0.5 text-muted-foreground">⠿</span>
          <PickerTrigger d={d} open={picker} />
          {d.holder && (
            <span className="flex min-w-0 items-center gap-1 rounded-capsule bg-fill px-2 py-0.5 text-xs text-muted-foreground">
              {HOLDER_DOT}
              <span className="truncate">{d.holder.split(" · ")[0]}</span>
            </span>
          )}
          <div className="flex-1" />
          <TooltipIconButton tooltip="More" size="icon-md" className={cx(menu && "bg-fill")}>
            <DotsHorizontal />
          </TooltipIconButton>
          {icon("Close", <X />)}
        </div>
      )}
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-4">
        <Frame className={phone}>{screen ?? <Screen platform={d.platform} />}</Frame>
        {look === "a" && (
          <div className={grey}>
            <Pill platform={d.platform} />
          </div>
        )}
      </div>
      {look === "b" && <Pill platform={d.platform} attached />}
    </div>
  );
}

/** A menu drawn open, with the house menu's surface and rows. */
type Row = { title: string; hint?: string; sub?: boolean; check?: boolean; dot?: boolean; icon?: ReactNode; red?: boolean } | "-" | { label: string };
export function StaticMenu({ rows, className, hot }: { rows: Row[]; className?: string; hot?: number }) {
  return (
    <div className={cx(menuSurface, "w-64", className)}>
      {rows.map((row, at) =>
        row === "-" ? (
          <div key={at} className="mx-1 my-1 h-px bg-border" />
        ) : "label" in row ? (
          <DropdownMenuLabel key={at}>{row.label}</DropdownMenuLabel>
        ) : (
          <div key={at} className={cx(itemClasses, at === hot && "bg-fill", row.red && "text-destructive")}>
            <MenuRow
              icon={row.icon ?? (row.check ? <Check /> : row.dot ? <span className="size-1.5 rounded-full bg-success" /> : null)}
              title={row.title}
              hint={row.sub ? <ChevronRight className="size-icon-sm" /> : row.hint}
            />
          </div>
        ),
      )}
    </div>
  );
}

/** Brigadier's window around a look: the title bar and tab strip, the sidebar, the chat, and what goes right of it. */
export function Window({ children, right, size = "w-270 h-175", chat = true, className }: { children?: ReactNode; right?: ReactNode; size?: string; chat?: boolean; className?: string }) {
  return (
    <div className={cx("relative flex shrink-0 flex-col overflow-hidden rounded-alert border border-border bg-background shadow-overlay", size, className)}>
      <div className="flex h-10 shrink-0 items-center gap-2 border-b border-divider bg-chrome px-3">
        <Lights />
        <span className="ms-24 rounded-control bg-fill px-3 py-1 text-xs">Checkout flow</span>
        <span className="px-3 py-1 text-xs text-muted-foreground">Login bug</span>
        <div className="flex-1" />
        <span className="flex size-7 items-center justify-center rounded-full bg-fill">
          <Phone className="size-icon-md" />
        </span>
      </div>
      <div className="flex min-h-0 flex-1">
        <div className="w-44 shrink-0 border-e border-divider bg-sidebar p-3 text-xs text-muted-foreground">
          {["Checkout flow", "Login bug", "Onboarding sound", "Release notes"].map((s, at) => (
            <p key={s} className={cx("rounded-control px-2 py-1.5", at === 0 && "bg-fill text-foreground")}>
              {s}
            </p>
          ))}
        </div>
        {chat && <Chat />}
        {right}
      </div>
      {children}
    </div>
  );
}
const Lights = () => (
  <span className="flex gap-2">
    {["bg-group-red", "bg-group-yellow", "bg-group-green"].map((c) => (
      <span key={c} className={cx("size-3 rounded-full", c)} />
    ))}
  </span>
);
function Chat() {
  return (
    <div className="flex min-w-60 flex-1 flex-col gap-3 p-5 text-sm">
      <p className="self-end rounded-card bg-bubble px-3 py-2">Fix the checkout total on both phones</p>
      <p className="text-chat-foreground">Booting iPhone 17 Pro and Medium Phone, then I'll tap through the cart and compare the totals.</p>
      <p className="text-muted-foreground">✳ sim tap e12 · sim snapshot</p>
      <div className="flex-1" />
      <div className="h-20 rounded-card border border-border bg-composer" />
    </div>
  );
}

/** A look's option, labelled, with a line on what it is. */
export function Option({ letter, title, line, pick, children }: { letter: string; title: string; line: string; pick?: boolean; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3">
      <header>
        <h2 className="text-base font-semibold">
          {letter} · {title}
          {pick && <span className="ms-2 rounded-capsule bg-fill px-2 py-0.5 text-xs font-medium">Recommended</span>}
        </h2>
        <p className="text-sm text-muted-foreground">{line}</p>
      </header>
      {children}
    </section>
  );
}
export const Side = ({ children }: { children: ReactNode }) => <div className="flex items-start gap-10 bg-mockup-stage p-8">{children}</div>;

export const PANEL = "flex min-h-0 shrink-0 flex-col border-s border-divider bg-background";
export function PanelHead({ children }: { children?: ReactNode }) {
  return (
    <div className="flex h-10 shrink-0 items-center gap-1 border-b border-divider px-2">
      <span className="px-1 text-label font-medium">Devices</span>
      {children}
      <div className="flex-1" />
      {icon("Expand", <ExternalLink className="rotate-0" />)}
    </div>
  );
}

/** Look 8's devices, each with the shape `sim_shape` read for it (D70); shapes.json is made by a script, not kept. */
export function Frames() {
  const [shapes, setShapes] = useState<Record<string, Shape>>();
  useEffect(() => void fetch("./shapes.json").then((r) => r.json()).then(setShapes), []);
  if (!shapes) return <p className="p-8 text-sm text-muted-foreground">No shapes.json beside the page.</p>;
  const each = (name: string, width: number, extra?: { landscape?: boolean; dark?: boolean; off?: boolean }) => {
    const shape = shapes[name];
    const ios = !name.startsWith("Medium");
    return (
      <figure className="flex flex-col items-center gap-3">
        <DeviceFrame shape={shape} ios={ios} turns={extra?.landscape ? 1 : 0} width={width}>
          {extra?.off ? (
            <InFrame title="Shut down" detail={`${name} isn't running.`} action="Boot" />
          ) : (
            <div className={cx("size-full", !extra?.dark && "theme-light")}>
              <Screen platform={ios ? "ios" : "android"} />
            </div>
          )}
        </DeviceFrame>
        <figcaption className="text-center text-xs text-muted-foreground">
          {name}
          <br />
          {shape.island ? "Dynamic Island" : shape.mask && !shape.home && shape.kind === "phone" && ios ? "notch, from its mask" : shape.home ? "home button" : shape.cutout ? "cut-out as the device reports it" : "no cut-out"}
        </figcaption>
      </figure>
    );
  };
  return (
    <div className="flex flex-col gap-10">
      <div className="flex items-end gap-10">
        {each("iPhone 17", 200)}
        {each("iPhone 17e", 194)}
        {each("iPhone SE (3rd generation)", 187)}
        {each("Medium Phone", 190)}
        {each("Medium Phone, punch-hole", 190)}
        {each("iPad Pro 11-inch (M5)", 330)}
        {each("iPad (9th generation)", 320)}
      </div>
      <div className="flex items-end gap-10">
        {each("iPhone 17e", 380, { landscape: true, dark: true })}
        {each("iPhone 17", 200, { off: true })}
        {each("Medium Phone, punch-hole", 380, { landscape: true, dark: true })}
      </div>
    </div>
  );
}

export function InFrame({ title, detail, action, glyph = Phone }: { title: string; detail: string; action: string; glyph?: typeof Phone }) {
  return (
    <div className="m-auto flex w-full flex-col items-center px-5">
      <EmptyState variant="centered" icon={glyph} title={title} detail={detail} />
      <Button size="sm">{action}</Button>
    </div>
  );
}

export function Pip({ hover }: { hover?: boolean }) {
  return (
    <div className={cx("group absolute end-4 top-14 flex flex-col overflow-hidden rounded-card bg-background shadow-overlay", hover ? "w-55 border-t-2 border-t-primary" : "w-40")}>
      {hover && (
        <div className="flex h-8 cursor-grab items-center gap-0.5 border-b border-divider bg-menu px-1.5">
          <span className="min-w-0 flex-1 truncate text-xs font-medium">iPhone 17 Pro</span>
          {icon("Back to the panel", <MinimizeRight className="-scale-x-100" />, "⌥⌘P")}
          {icon("Open in new window", <ExternalLink />, "⌥⌘N")}
          {icon("Close", <X />)}
        </div>
      )}
      <Frame className="w-full border-0">
        <Screen platform="ios" />
      </Frame>
      {hover && <span className="absolute top-0 left-1/2 -translate-x-1/2 rounded-b-control bg-primary px-1.5 text-2xs text-primary-fg">↕</span>}
    </div>
  );
}

export function Detached({ own }: { own?: boolean }) {
  return (
    <div className="relative flex w-95 flex-col overflow-hidden rounded-alert border border-border bg-background shadow-overlay">
      {own ? (
        <div className="flex h-10 shrink-0 items-center gap-1 border-b border-divider bg-chrome px-3">
          <Lights />
          <span className="ms-2 min-w-0 flex-1 truncate text-label font-medium">iPhone 17 Pro</span>
          <span className="text-xs text-muted-foreground">iOS 27.2</span>
          {icon("Back to Brigadier", <MinimizeRight className="-scale-x-100" />, "⌥⌘B")}
        </div>
      ) : (
        <div className="flex h-7 shrink-0 items-center border-b border-divider bg-chrome px-2.5">
          <Lights />
          <span className="flex-1 text-center text-xs font-semibold text-muted-foreground">iPhone 17 Pro — iOS 27.2</span>
        </div>
      )}
      {!own && (
        <div className="flex h-9 items-center gap-1 border-b border-divider px-1.5">
          <PickerTrigger d={IPHONE} />
          <div className="flex-1" />
          {icon("Back to Brigadier", <MinimizeRight className="-scale-x-100" />, "⌥⌘B")}
        </div>
      )}
      <div className="flex items-center gap-1.5 px-3 pt-1.5 text-xs text-muted-foreground">
        {HOLDER_DOT}
        {IPHONE.holder}
      </div>
      <MenuBar />
      <div className="flex flex-col items-center gap-3 p-4">
        <Frame className="w-64">
          <Screen platform="ios" />
        </Frame>
        <Pill platform="ios" />
      </div>
    </div>
  );
}
