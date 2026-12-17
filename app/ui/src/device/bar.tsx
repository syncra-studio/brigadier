import { useRef, useState, type ReactNode } from "react";

import { Button } from "../components/button";
import { cx } from "../components/cx";
import { TooltipIconButton } from "../components/icon-button";
import { Popover, PopoverContent, PopoverTrigger } from "../components/popover";
import { Segmented } from "../components/segmented";
import { Select } from "../components/select";
import { Slider } from "../components/slider";
import { Switch } from "../components/switch";
import { Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip";
import { ArrowLeft, ArrowUpRight, House, type IconProps } from "../icons";
import { MapPin } from "../icons/browser";
import { DragDots } from "../icons/note";
import { Moon, Sun } from "../icons/composer";
import { Cursor } from "../icons/settings";
import { Pin, SettingsSlider } from "../icons/sidebar";
import { Terminal } from "../icons/thread";
import { DEVICE_WORDS as W, type Device, type Toggles } from "../../../shared/device";
import { DEVICE_TOOL_WORDS as T } from "../../../shared/device-tools";
import { RecordButton, ScreenshotButton } from "./capture-buttons";
import { MoreMenu, OpenIn, Picker, SHOWN, SURFACE, type KeyName } from "./menus";
import type { DeviceActions, Flags, Place } from "./tab";

/** Rotate: a phone with a curved arrow over it ("Bare phone, v3"), never a bare circular arrow. */
export function RotateDevice(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden {...props}>
      <rect x="3" y="9" width="9.5" height="12.5" rx="2" />
      <path d="M7.5 5.2A9 9 0 0 1 19.5 13" />
      <path d="m17 10.6 2.5 2.5 2.5-2.5" />
    </svg>
  );
}

type Side = "top" | "bottom";
const Line = () => <span aria-hidden className="mx-0.5 h-4 w-px shrink-0 bg-border" />;
function Icon({ tip, keys, side, pressed, onClick, children }: { tip: string; keys?: string; side: Side; pressed?: boolean; onClick?: () => void; children: ReactNode }) {
  return (
    <TooltipIconButton tooltip={tip} shortcut={keys} side={side} size="icon-md" pressed={pressed} className={cx("rounded-capsule", pressed && "bg-fill text-link")} onClick={onClick}>
      {children}
    </TooltipIconButton>
  );
}

export type BarProps = {
  devices: (Device & { booted?: boolean })[];
  device: Device & { booted?: boolean };
  place: Place;
  live: boolean;
  flags: Flags;
  apps: { id: string; name: string }[];
  app?: string;
  action: boolean;
  point?: { available: boolean; pointing: boolean; toggle: () => void };
  logs: { shown: boolean; toggle: () => void };
  /** A window's Stay on top, as it is now. */
  onTop?: { on: boolean; set: (on: boolean) => void };
  /** A narrow window's bar folds (tab.tsx): 1 drops the device's name, 2 also moves Open in and Stay on top under More. */
  fold?: number;
  on: DeviceActions;
  run: (name: KeyName) => void;
  side?: Side;
};

/**
 * The one bar ("Bare phone, v3"), in every place: the picker (not in a PiP), the device's buttons, Pick element,
 * Controls, Open in, and in a window Stay on top. Its buttons grey while the device has no screen.
 */
export function DeviceBar({ devices, device, place, live, flags, apps, app, action, point, logs, onTop, fold = 0, on, run, side = "bottom" }: BarProps) {
  const ios = device.platform === "ios";
  const grey = !live && "pointer-events-none opacity-disabled";
  return (
    <div data-slot="device-bar" className={cx("glass flex h-control-md max-w-full shrink-0 items-center gap-0.5 rounded-capsule p-0.5", SURFACE)}>
      {place !== "pip" && (
        <>
          <Picker devices={devices} device={device} place={place} on={on} short={fold > 0} />
          <Line />
        </>
      )}
      <span className={cx("flex shrink-0 items-center gap-0.5", grey)}>
        {!ios && (
          <Icon side={side} tip={W.back} onClick={() => on.button?.("back")}>
            <ArrowLeft />
          </Icon>
        )}
        <Icon side={side} tip={W.home} keys={SHOWN.home} onClick={() => run("home")}>
          <House />
        </Icon>
        <Icon side={side} tip={W.rotate} keys={SHOWN.rotate} onClick={() => run("rotate")}>
          <RotateDevice />
        </Icon>
        <Line />
        <ScreenshotButton onClick={() => run("screenshot")} />
        <RecordButton recording={flags.recording} onClick={() => run("record")} />
        {point && (
          <span className={cx("flex shrink-0", !point.available && "pointer-events-none opacity-disabled")}>
            <Icon side={side} tip={point.pointing ? W.stopPicking : W.pick} keys={SHOWN.point} pressed={point.pointing} onClick={point.toggle}>
              <Cursor />
            </Icon>
          </span>
        )}
        <Line />
        {(live || fold < 2) && <Controls ios={ios} device={device.id} flags={flags} apps={apps} app={app} action={action} place={place} live={live} logs={logs} onTop={onTop} on={on} run={run} side={side} />}
      </span>
      {/* Folded and off its screen, Controls can't open, so More takes its place with what folded. */}
      {!live && fold > 1 && <MoreMenu live={false} ios={ios} action={action} flags={flags} apps={apps} app={app} place={place} onTop={onTop} on={on} run={run} className="rounded-capsule" />}
      <span data-fold className={cx("flex shrink-0 items-center gap-0.5", fold > 1 && "hidden")}>
        <Line />
        <OpenIn place={place} on={on} className="rounded-capsule" />
        {onTop && (
          <Icon side={side} tip={W.stayOnTop(onTop.on)} pressed={onTop.on} onClick={() => onTop.set(!onTop.on)}>
            <Pin />
          </Icon>
        )}
      </span>
      {/* A PiP's handle, as the old app's: what it's moved by is in sight; places.tsx moves the window. */}
      {place === "pip" && (
        <Tooltip>
          <TooltipTrigger delay={0} render={<span data-pip-drag aria-label={W.dragToMove} className="inline-flex size-control-sm shrink-0 cursor-grab touch-none items-center justify-center rounded-capsule text-muted-foreground hover:bg-fill hover:text-foreground active:cursor-grabbing"><DragDots className="h-3.5" /></span>} />
          <TooltipContent side={side}>{W.dragToMove}</TooltipContent>
        </Tooltip>
      )}
    </div>
  );
}

type ControlsProps = { ios: boolean; device: string; flags: Flags; apps: { id: string; name: string }[]; app?: string; action: boolean; place: Place; live: boolean; logs: BarProps["logs"]; onTop: BarProps["onTop"]; on: DeviceActions; run: (name: KeyName) => void; side: Side };

/**
 * Controls: one flat popover, every everyday control in sight, no submenus; the rest under More. Its rows are the
 * platform's from the start and wait greyed for the device's answer, so nothing moves as it comes. As macOS Control
 * Center, it stays open while the user sets things, each showing its new state; only what leaves it closes it: Device
 * Hub, the logs, and a pick under More.
 */
function Controls({ ios, device, flags, apps, app, action, place, live, logs, onTop, on, run: press, side }: ControlsProps) {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<Toggles | null>(null);
  const [names, setNames] = useState<string[] | null>(null);
  const [size, setSize] = useState(100);
  const [where, setWhere] = useState("");
  const asked = useRef(0);
  const read = () => {
    const n = ++asked.current;
    void on.toggles?.().then((next) => n === asked.current && setState(next));
  };
  const opened = (next: boolean) => {
    setOpen(next);
    if (!next) return;
    setState(null);
    setNames(null);
    read();
    const n = asked.current;
    void on.conditions?.().then((next) => n === asked.current && setNames(next));
  };
  const close = () => setOpen(false);
  // More's picks close it as they're taken; its reads don't.
  const more: DeviceActions = Object.fromEntries(
    Object.entries(on).map(([name, act]) => [name, typeof act === "function" && !["conditions", "toggles", "fits"].includes(name) ? (...args: unknown[]) => (close(), (act as (...args: unknown[]) => unknown)(...args)) : act]),
  );
  const run = (name: KeyName) => (close(), press(name));
  const has = (name: string) => names?.includes(name) ?? false;
  const set = (what: string, ...value: string[]) => on.control?.({ control: "set", what, value }, read);
  const tick = (title: string, what: string, words = (on: boolean) => [on ? "on" : "off"]) => (
    <div className={ROW}>
      <span>{title}</span>
      <Switch checked={state?.[what] === true} disabled={state?.[what] === undefined} onCheckedChange={(next) => (setState({ ...state, [what]: next }), set(what, ...words(next)))} />
    </div>
  );
  const flag = (title: string, value: boolean, change: (next: boolean) => void) => (
    <div className={ROW}>
      <span>{title}</span>
      <Switch checked={value} onCheckedChange={change} />
    </div>
  );
  const look = state?.appearance;
  return (
    <Popover open={open} onOpenChange={opened}>
      <PopoverTrigger render={<TooltipIconButton tooltip={W.controls} side={side} size="icon-md" pressed={open} className={cx("rounded-capsule", open && "bg-fill")} />}>
        <SettingsSlider />
      </PopoverTrigger>
      <PopoverContent side={side} align="end" padded={false} className={cx("max-h-available w-76 overflow-y-auto rounded-menu!", SURFACE)}>
        <div className="flex flex-col divide-y divide-divider">
          <section className="flex flex-col gap-1.5 p-3">
            <div className={ROW}>
              <span>{W.appearance}</span>
              <Segmented
                label={W.appearance}
                value={look ?? ("" as "light")}
                disabled={!state}
                onChange={(value: "light" | "dark") => (setState({ ...state, appearance: value }), on.control?.({ control: "appearance", value }, read))}
                fill
                className="w-auto"
                options={[
                  { value: "light", label: <Sun className="size-icon-sm" />, tip: W.light },
                  { value: "dark", label: <Moon className="size-icon-sm" />, tip: W.dark },
                ]}
              />
            </div>
            <Slider
              label={W.textSize}
              unit="%"
              disabled={!has("text-size")}
              range={{ min: SIZES[0], max: SIZES.at(-1)!, step: 5, value: size }}
              onChange={(n) => setSize(nearest(n))}
              onCommit={(n) => on.control?.({ control: "set", what: "text-size", value: [String(nearest(n) / 100)] })}
            />
            <div className={ROW}>
              <span className="flex items-center gap-1.5">
                <MapPin className="size-icon-sm text-muted-foreground" />
                {W.location}
              </span>
              <Select
                label={W.location}
                value={where}
                placeholder={W.noLocation}
                disabled={!has("location")}
                onChange={(next) => (setWhere(next), set("location", next === "none" ? "clear" : next))}
                options={[...(ios ? [{ value: "none", label: W.noLocation }] : []), ...W.places.map((each) => ({ value: each.at, label: each.name }))]}
              />
            </div>
          </section>
          <section className="flex flex-col gap-1.5 p-3">
            {ios && tick(W.faceId, "biometric", (on) => ["enrolled", on ? "on" : "off"])}
            <div className="flex flex-wrap gap-1.5">
              <Button size="sm" variant="soft" className="flex-1" disabled={!has("biometric")} onClick={() => set("biometric", "match")}>
                {ios ? W.matchFace : W.matchFinger}
              </Button>
              <Button size="sm" variant="soft-destructive" className="flex-1" disabled={!has("biometric")} onClick={() => set("biometric", "nomatch")}>
                {W.fail}
              </Button>
            </div>
            <div className="flex flex-wrap gap-1.5">
              <Button size="sm" variant="soft" className="flex-1" onClick={() => on.button?.("lock")}>
                {W.lock}
              </Button>
              {(["volume-down", "volume-up"] as const).map((name) => (
                <Button key={name} size="sm" variant="soft" className="flex-1" onClick={() => (ios ? on.button?.(name) : on.control?.({ control: "button", name }))}>
                  {name === "volume-up" ? W.volumeUp : W.volumeDown}
                </Button>
              ))}
            </div>
          </section>
          <section className="flex flex-col gap-1 p-3">
            {flag(W.clipboardSync, flags.macClipboard, (macClipboard) => on.flags?.({ macClipboard }))}
            {ios
              ? flag(W.macKeyboard, flags.hardwareKeyboard, (value) => (on.flags?.({ hardwareKeyboard: value }), on.control?.({ control: "hardwareKeyboard", value })))
              : flag(W.showKeyboard, flags.showKeyboard, (value) => (on.flags?.({ showKeyboard: value }), on.control?.({ control: "showKeyboard", value })))}
            {ios ? tick(W.reduceMotion, "reduce-motion") : tick(W.wifi, "wifi")}
            {ios ? tick(W.contrast, "contrast") : tick(W.airplane, "airplane")}
            {!ios && tick(W.sound, "sound")}
          </section>
          <section className="flex items-center gap-1 p-2">
            {ios && (
              <Button size="sm" variant="ghost" className="min-w-0 shrink!" onClick={() => (close(), window.brigadier?.openDeviceHub?.(device))}>
                <span className="truncate">{W.deviceHub}</span>
                <ArrowUpRight />
              </Button>
            )}
            <span className="flex-1" />
            <TooltipIconButton tooltip={logs.shown ? T.hideLogs : T.showLogs} size="icon-md" pressed={logs.shown} className={cx("rounded-capsule", logs.shown && "bg-fill")} onClick={() => (close(), logs.toggle())}>
              <Terminal />
            </TooltipIconButton>
            <MoreMenu live={live} ios={ios} action={action} flags={flags} apps={apps} app={app} place={place} onTop={onTop} on={more} run={run} className="rounded-capsule" />
          </section>
        </div>
      </PopoverContent>
    </Popover>
  );
}

// Text size's stops, in percent: the slider snaps to the nearest the device has.
const SIZES = W.textSizes.map((each) => Math.round(each * 100));
const nearest = (n: number) => SIZES.reduce((best, each) => (Math.abs(each - n) < Math.abs(best - n) ? each : best));
const ROW = "flex min-h-control-sm items-center justify-between gap-3 text-label";
