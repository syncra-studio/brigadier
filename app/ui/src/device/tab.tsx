import { useContext, useState, type KeyboardEvent, type ReactNode } from "react";

import { Button } from "../components/button";
import { cx } from "../components/cx";
import { EmptyState } from "../components/empty-state";
import { ErrorLine } from "../components/error-line";
import { TooltipIconButton } from "../components/icon-button";
import { ProgressLine } from "../components/progress-line";
import { Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip";
import { ArrowLeft, ArrowRotateCw, ArrowUpRight, Download, ExternalLink, House, Phone, Spinner, X } from "../icons";
import { Camera } from "../icons/browser";
import { DragDots, MinimizeRight } from "../icons/note";
import { Cursor } from "../icons/settings";
import { RecordCircle, Stop, Terminal, Undo } from "../icons/thread";
import { AgentCursor } from "../browser/tab-icon";
import { Captures, Elapsed } from "./capture";
import { DriverTag, type Driving } from "./driver";
import { PipWidth } from "./zoom";
import { useDeviceDrop } from "./drop";
import { DeviceLogs } from "./logs";
import { MenuDevice } from "./permissions";
import { type BodyButton, DeviceFrame, PLAIN, type Shape } from "./frame";
import { KEYS, type KeyName, MAC, MoreMenu, OpenIn, Picker, SHOWN } from "./menus";
import { useDensity } from "./picture";
import type { Where } from "./views";
import { pressOf, strokeOf } from "../shortcuts";
import { DEVICE_WORDS as W, type Control, type Device, type DeviceButton, type DeviceState, type LogLine, type Platform, type Toggles, percent } from "../../../shared/device";
import { DEVICE_TOOL_WORDS as T } from "../../../shared/device-tools";

/** Where a device view sits: the Devices panel, a picture in picture, or a detached window. */
export type Place = "panel" | "pip" | "window";
/** "fit" fills the card; "pixel" shows one device pixel per screen pixel; a number is the size against Point accurate (1: one CSS pixel per device point). */
export type Zoom = "fit" | "pixel" | number;
export type Mod = "shift" | "ctrl" | "alt" | "meta";
/** The menus' toggles as this view last set them. */
export type Flags = { hardwareKeyboard: boolean; showKeyboard: boolean; slow: boolean; statusBar: "live" | "941" | "full"; macClipboard: boolean; /** When the recording under way started, in ms since 1970. */ recording: number | null };
export const FLAGS: Flags = { hardwareKeyboard: true, showKeyboard: false, slow: false, statusBar: "live", macClipboard: true, recording: null };

/** What the card's controls do; the gallery passes none. `action` is the one button a state without a screen shows. */
export type DeviceActions = {
  device?: (id: string) => void;
  add?: (platform: Platform) => void;
  shutDown?: () => void;
  app?: (id: string) => void;
  button?: (name: DeviceButton) => void;
  /** A button on the device's body, down at the press and up at the lift. */
  bodyButton?: (button: BodyButton, phase: "down" | "up") => void;
  /** An Edit chord, as the device's own keyboard would send it. */
  chord?: (key: string, mods: Mod[]) => void;
  paste?: () => void;
  control?: (control: Control, then?: () => void) => void;
  /** The `sim set` names this device has, for the Device menu's Conditions. */
  conditions?: () => Promise<string[]>;
  /** Its Conditions toggles as it has them now. */
  toggles?: () => Promise<Toggles>;
  flags?: (next: Partial<Flags>) => void;
  addMedia?: () => void;
  getClipboard?: () => void;
  sendClipboard?: () => void;
  zoom?: (to: Zoom | "in" | "out") => void;
  /** In a PiP, whether Point or Pixel accurate's size fits the chat's area. */
  fits?: (to: 1 | "pixel") => boolean;
  /** Panel ↔ PiP ↔ window ↔ back; from a main-area tab, into the panel. */
  move?: (to: Where) => void;
  expand?: () => void;
  close?: () => void;
  continue?: () => void;
  /** The driver's tag's Take over: the owner has the device, as at a first touch. */
  takeOver?: () => void;
  stop?: () => void;
  useHere?: () => void;
  action?: () => void;
};

const keyOf = (event: globalThis.KeyboardEvent): KeyName | undefined => {
  const press = strokeOf(event);
  return (Object.keys(KEYS) as KeyName[]).find((each) => SHOWN[each] === press || (each === "zoomIn" && press === pressOf("CmdOrCtrl+Shift+=")));
};
/** Whether a press is the card's, so the screen doesn't type it too. */
export const cardKey = (event: globalThis.KeyboardEvent) => keyOf(event) !== undefined;

/** A card's main-area chord as the device takes it: ⌘ on iOS, Ctrl on Android. */
const EDIT: Record<"undo" | "redo" | "cut" | "copy" | "selectAll", [string, Mod[]]> = { undo: ["z", []], redo: ["z", ["shift"]], cut: ["x", []], copy: ["c", []], selectAll: ["a", []] };

/**
 * A device card: one iOS Simulator or Android emulator, its screen in a device frame (simulator.md "The tab", D65).
 * A pill floats over the phone (brigadier.pen bkCTf): the picker, Back (Android), Home, Rotate, logs, point, and More
 * with Screenshot, Record and the Edit, Device and View menus; who holds it under the phone. A PiP shows the phone with
 * a bar above it on hover; a window has its own header with the picker (D67). live.tsx puts the helper's frames on a canvas where `screen` is.
 */
export function DeviceTab({
  devices,
  device,
  place = "panel",
  driving,
  driven,
  apps,
  app,
  state,
  screen,
  shape = PLAIN,
  turns = 0,
  logs,
  zoom = "fit",
  physical,
  scale,
  flags = FLAGS,
  point,
  on = {},
}: {
  devices: (Device & { booted?: boolean })[];
  device: Device & { booted?: boolean };
  place?: Place;
  /** The chat holding it: its tag under the phone, its cursor on the screen (driver.tsx). */
  driving?: Driving;
  /** An agent holds or drives it: its orange cursor on the header (D75). */
  driven?: boolean;
  apps: { id: string; name: string }[];
  app?: string;
  state: DeviceState;
  /** What the device shows while it runs. */
  screen?: ReactNode;
  /** The device's screen as read from its data, which its frame is drawn around (D70). */
  shape?: Shape;
  /** Quarter turns left the device is turned. */
  turns?: number;
  logs: LogLine[];
  zoom?: Zoom;
  /** The screen's width at Point accurate, in CSS pixels: its width in device points. */
  physical?: number;
  /** The screen's native pixels to a device point, for Pixel accurate. */
  scale?: number;
  flags?: Flags;
  point?: { available: boolean; pointing: boolean; count: number; toggle: () => void; stop: () => void };
  on?: DeviceActions;
}) {
  const live = state.kind === "live" || state.kind === "paused";
  // A PiP's place over the chat: which side its buttons go (places.tsx).
  const floating = useContext(PipWidth);
  // Reconnecting keeps its last frame on the screen (live.tsx).
  const notice = live || state.kind === "reconnecting" ? null : <Notice state={state} action={on.action} useHere={on.useHere} />;
  const ios = device.platform === "ios";
  // Pixel accurate: a device pixel to each of the display's, whichever display it's on now.
  const density = useDensity();
  const width = zoom !== "fit" && physical ? physical * (zoom === "pixel" ? (scale ?? 1) / density : zoom) : undefined;
  const onButton = live ? on.bodyButton : undefined;
  const [showLogs, setShowLogs] = useState(false);
  const logsButton = (
    <Icon round tip={showLogs ? T.hideLogs : T.showLogs} pressed={showLogs} onClick={() => setShowLogs(!showLogs)}>
      <Terminal />
    </Icon>
  );
  // A file from Finder dropped anywhere on the view installs or adds it (drop.tsx); the gallery's views have no device.
  const drop = useDeviceDrop(device, live && Boolean(on.control));

  // The card's keys while it has focus; the rest go on to the app, or to the device from its screen.
  function keys(event: KeyboardEvent<HTMLDivElement>) {
    const name = keyOf(event.nativeEvent);
    if (!name) return;
    const screenKey = ["undo", "redo", "cut", "copy", "paste", "selectAll"].includes(name);
    // Edit chords are the device's only from its screen; elsewhere in the card they're the app's.
    if (screenKey && !(event.target instanceof HTMLCanvasElement)) return;
    const done = run(name);
    if (done === false) return;
    event.preventDefault();
    event.stopPropagation();
  }
  function run(name: KeyName): false | void {
    const can = live || ["pip", "window", "back"].includes(name);
    if (!can) return false;
    if (name === "home") return on.button?.("home");
    if (name === "rotate") return on.button?.("rotate");
    if (name === "rotateLeft") return on.button?.("rotate-left");
    if (name === "lock" || name === "switcher" || name === "shake") return on.button?.(name);
    if (name === "volumeUp") return on.button?.("volume-up");
    if (name === "volumeDown") return on.button?.("volume-down");
    if (name === "screenshot") return on.control?.({ control: "screenshot" });
    if (name === "record") return on.control?.({ control: "record", value: !flags.recording });
    if (name === "point") return point ? point.toggle() : false;
    if (name === "zoomIn") return on.zoom?.("in");
    if (name === "zoomOut") return on.zoom?.("out");
    if (name === "fit") return on.zoom?.("fit");
    if (name === "physical") return on.zoom?.(1);
    if (name === "pixel") return on.zoom?.("pixel");
    if (name === "softwareKeyboard") return ios ? on.control?.({ control: "softwareKeyboard" }) : false;
    if (name === "pip") return place === "pip" ? on.move?.("panel") : place === "panel" ? on.move?.("pip") : false;
    if (name === "window") return place === "window" ? false : on.move?.("window");
    if (name === "back") return place === "window" ? on.move?.("panel") : false;
    if (name === "paste") return on.paste?.();
    const [key, mods] = EDIT[name];
    on.chord?.(key, [...mods, ios ? "meta" : "ctrl"]);
  }

  if (place === "pip") {
    return (
      <MenuDevice value={device.id}>
      <div data-pane="device" data-place="pip" tabIndex={-1} onKeyDown={keys} {...drop.handlers} className="group/pip relative flex min-h-0 flex-1 flex-col items-center gap-2 outline-none">
        {/* Its buttons beside the phone, never over it, brighter while the pointer is near; its drag handle moves it (places.tsx). */}
        <div className={cx("absolute top-6 z-10 flex flex-col gap-0.5 rounded-capsule border border-border bg-menu p-0.5 opacity-40 shadow-overlay transition-opacity group-hover/pip:opacity-100 group-focus-within/pip:opacity-100", { before: "-start-10", after: "-end-10", inside: "end-1" }[floating?.bar ?? "after"])}>
          <Icon tip={showLogs ? T.hideLogs : T.showLogs} round pressed={showLogs} onClick={() => setShowLogs(!showLogs)}>
            <Terminal />
          </Icon>
          <OpenIn place={place} on={on} className="rounded-capsule" />
          <Icon tip={W.backToPanel} keys={SHOWN.pip} round onClick={() => on.move?.("panel")}>
            <MinimizeRight className="-scale-x-100" />
          </Icon>
          <Tooltip>
            <TooltipTrigger
              delay={0}
              render={
                <span
                  data-pip-drag
                  aria-label="Drag to move"
                  className="inline-flex size-control-sm shrink-0 cursor-grab touch-none items-center justify-center rounded-capsule hover:bg-fill hover:text-foreground active:cursor-grabbing"
                >
                  <DragDots className="h-3.5" />
                </span>
              }
            />
            <TooltipContent side="bottom">Drag to move</TooltipContent>
          </Tooltip>
        </div>
        <DeviceFrame shape={shape} ios={ios} turns={turns} live={live} width={width} onButton={onButton} className={width ? undefined : "w-full"}>
          {notice ? <div className="m-auto w-full px-3">{notice}</div> : screen}
        </DeviceFrame>
        {flags.recording && (
          <span data-slot="device-recording" className="flex max-w-full shrink-0 items-center gap-1.5 rounded-capsule border border-border bg-menu py-0.5 ps-2.5 pe-0.5 text-xs text-destructive shadow-overlay">
            <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-destructive motion-safe:animate-pulse" />
            <Elapsed since={flags.recording} />
            <TooltipIconButton tooltip={W.stopRecording} shortcut={SHOWN.record} side="top" size="icon-round" variant="destructive" onClick={() => run("record")}>
              <Stop />
            </TooltipIconButton>
          </span>
        )}
        <DriverTag driving={driving} small onTakeOver={on.takeOver} onContinue={on.continue} onStop={on.stop} />
        {showLogs && <DeviceLogs logs={logs} pip />}
        <Captures device={device.id} />
        {drop.overlay}
      </div>
      </MenuDevice>
    );
  }

  const grey = !live && "pointer-events-none opacity-disabled";
  return (
    <MenuDevice value={device.id}>
    <div data-pane="device" data-place={place} onKeyDown={keys} {...drop.handlers} className="@container flex min-h-0 flex-1 flex-col">
      {place === "window" ? (
        // Its own header holds the traffic lights, as the main window's does (D67); it drags the window. The window's own
        // ground with no rule under it, its title centred as a Mac window's, so header and card are one surface (D76).
        <div className={cx("app-drag relative flex h-10 shrink-0 items-center gap-1 pe-1.5", MAC ? "ps-20" : "ps-3")}>
          <div className={cx("pointer-events-none absolute inset-y-0 flex min-w-0 items-center justify-center gap-1.5", MAC ? "inset-x-20" : "start-3 end-46")}>
            {driven && <AgentCursor />}
            {/* Its title is the picker, as the panel's header is (D131). */}
            <div className="app-no-drag pointer-events-auto flex min-w-0">
              <Picker devices={devices} device={device} place={place} on={on} />
            </div>
          </div>
          <div className="flex-1" />
          <OpenIn place={place} on={on} className="app-no-drag" />
          <Icon tip={W.backToBrigadier} keys={SHOWN.back} className="app-no-drag" onClick={() => on.move?.("panel")}>
            <Undo />
          </Icon>
          {/* Windows and Linux draw their own buttons over the header's end. */}
          {!MAC && <div className="w-34 shrink-0" />}
        </div>
      ) : null}
      <div className="flex min-h-0 flex-1 flex-col @2xl:flex-row">
        <div data-slot="device-screen" className="relative flex min-h-0 min-w-0 flex-1 flex-col items-center gap-3 p-3 pb-3.5">
          {/* The pen's device pill (brigadier.pen ZPdqd): the picker, the device's buttons, More, and close, floating over the stage. */}
          <div data-slot="device-toolbar" className="glass flex h-control-md max-w-full shrink-0 items-center gap-0.5 rounded-capsule p-0.5">
            {place === "panel" && (
              <>
                {driven && <AgentCursor />}
                <Picker devices={devices} device={device} place={place} on={on} />
                <Line />
              </>
            )}
            {logsButton}
            {point && (
              <span className={cx("flex shrink-0", !point.available && "pointer-events-none opacity-disabled")}>
                <Icon round tip={point.pointing ? "Stop pointing" : "Point at things for the chat"} keys={SHOWN.point} pressed={point.pointing} className={cx(point.pointing && "text-link")} onClick={point.toggle}>
                  <Cursor />
                </Icon>
              </span>
            )}
            <MoreMenu live={live} ios={ios} action={shape.action !== false} flags={flags} apps={apps} app={app} place={place} on={on} run={run} className="rounded-capsule" />
            {place === "panel" && (
              <>
                <Line />
                <Icon round tip={W.close} onClick={on.close}>
                  <X />
                </Icon>
              </>
            )}
          </div>
          {point?.pointing && (
            <span className="glass flex h-control-md max-w-full shrink-0 items-center gap-2 rounded-capsule ps-3 pe-1 text-xs text-muted-foreground">
              <span aria-live="polite" className={point.count > 0 ? "whitespace-nowrap" : "truncate"}>{point.count > 0 ? `${point.count} picked` : "Click or drag on the screen"}</span>
              <Button size="xs" onClick={point.stop}>Done</Button>
            </span>
          )}
          {/* Only the device scrolls when zoomed past the card; the toolbar, dock, captures and agent bar stay put. */}
          <div className="relative flex min-h-0 w-full flex-1 flex-col">
            <div className={cx("flex min-h-0 w-full flex-1 flex-col items-center gap-3", width ? "overflow-auto" : "justify-center")}>
              {/* With no screen yet, what's happening shows inside the frame, so the card keeps its shape (run D5). */}
              <DeviceFrame
                shape={shape}
                ios={ios}
                turns={turns}
                live={live}
                width={width}
                onButton={onButton}
                className={width ? "m-auto" : cx("min-h-0 flex-1", turns % 2 ? "w-full" : "max-w-full")}
              >
                {notice ? <div className="m-auto w-full px-5">{notice}</div> : screen}
              </DeviceFrame>
            </div>
            <Captures device={device.id} className="end-0 bottom-0" />
          </div>
          {/* Bottom simulator dock: hardware buttons and capture controls; expands in place while recording. */}
          <div data-slot="device-dock" className={cx("glass flex h-control-md max-w-full shrink-0 items-center gap-0.5 rounded-capsule p-0.5", grey)}>
            {!ios && (
              <Icon round side="top" tip={W.back} onClick={() => on.button?.("back")}>
                <ArrowLeft />
              </Icon>
            )}
            <Icon round side="top" tip={W.home} keys={SHOWN.home} onClick={() => run("home")}>
              <House />
            </Icon>
            <Icon round side="top" tip={W.rotate} keys={SHOWN.rotate} onClick={() => run("rotate")}>
              <ArrowRotateCw />
            </Icon>
            <Line />
            <Icon round side="top" tip={W.screenshot} keys={SHOWN.screenshot} onClick={() => run("screenshot")}>
              <Camera />
            </Icon>
            {flags.recording ? (
              <>
                <span className="ms-0.5 flex h-control-xs shrink-0 items-center gap-1.5 rounded-capsule bg-destructive-wash px-2 text-xs font-medium text-destructive">
                  <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-destructive motion-safe:animate-pulse" />
                  <Elapsed since={flags.recording} />
                </span>
                <Icon round side="top" tip={W.stopRecording} keys={SHOWN.record} variant="destructive" onClick={() => run("record")}>
                  <Stop />
                </Icon>
              </>
            ) : (
              <Icon round side="top" tip={W.record} keys={SHOWN.record} onClick={() => run("record")}>
                <RecordCircle />
              </Icon>
            )}
          </div>
          <DriverTag driving={driving} onTakeOver={on.takeOver} onContinue={on.continue} onStop={on.stop} />
          {drop.overlay}
        </div>
        {showLogs && <DeviceLogs logs={logs} />}
      </div>
    </div>
    </MenuDevice>
  );
}

function Icon({ tip, keys, side, round, pressed, variant, className, onClick, children }: { tip: string; keys?: string; side?: "top" | "bottom" | "left" | "right"; round?: boolean; pressed?: boolean; variant?: "ghost" | "destructive"; className?: string; onClick?: () => void; children: ReactNode }) {
  return (
    <TooltipIconButton tooltip={tip} shortcut={keys} side={side} size="icon-md" variant={variant} pressed={pressed} className={cx(round && "rounded-capsule", pressed && "bg-fill", className)} onClick={onClick}>
      {children}
    </TooltipIconButton>
  );
}

/** The pill's rule between its groups, as the browser's capsule has. */
// Thin margins so the pill fits the narrowest panel (320) with Android's Back and the chat's Point.
const Line = () => <span aria-hidden className="mx-0.5 h-4 w-px shrink-0 bg-border" />;

const SpinnerIcon = ({ className }: { className?: string }) => <Spinner className={cx(className, "motion-safe:animate-spin")} />;

/** What the screen shows while there's no screen yet: what's happening, or what's wrong and the action to take. */
function Notice({ state, action, useHere }: { state: DeviceState; action?: () => void; useHere?: () => void }) {
  if (state.kind === "live" || state.kind === "paused" || state.kind === "reconnecting") return null;
  if (state.kind === "booting") return <EmptyState variant="centered" icon={SpinnerIcon} title={W.booting(state.seconds, state.step)} />;
  if (state.kind === "starting") return <EmptyState variant="centered" icon={SpinnerIcon} title={W.starting} detail={W.startingLine} />;
  if (state.kind === "downloading") return <ProgressLine title={W.downloading} done={state.done} total={state.size} meta={percent(state.done, state.size)} />;
  if (state.kind === "bootTimedOut" || state.kind === "helperFailed" || state.kind === "inputFailed" || state.kind === "downloadFailed") {
    return (
      <div className="flex flex-col items-center gap-3 text-center">
        <p className="text-sm font-medium">{W[state.kind]}</p>
        <ErrorLine error={state.reason} wrap />
        <Button variant="soft" size="sm" onClick={action}>
          {state.kind === "downloadFailed" ? W.tryAgain : state.kind === "inputFailed" ? W.reconnect : W.retry}
        </Button>
      </div>
    );
  }
  const [icon, title, detail, label] =
    state.kind === "off"
      ? [Phone, W.shutDownTitle, W.offLine, W.boot]
      : state.kind === "elsewhere"
        ? [ExternalLink, W.shownElsewhere, W.shownElsewhereLine(state.name), W.showHere]
        : state.kind === "notDownloaded"
          ? [Download, W.notDownloaded, W.notDownloadedLine(state.size), <><Download aria-hidden />{W.download}</>]
          : state.kind === "missing"
            ? [Phone, W.missing[state.what].title, W.missing[state.what].line, <>{W.missing[state.what].install}{state.what === "xcode" && <ArrowUpRight aria-hidden />}</>]
            : [Phone, W.inUse(state.session), W.inUseLine, W.openSession];
  return (
    // EmptyState's own padding spaces the button.
    <div className="flex flex-col items-center">
      <EmptyState variant="centered" icon={icon} title={title} detail={detail} />
      <div className="flex items-center gap-2">
        {state.kind === "inUse" && useHere && (
          <Button size="sm" onClick={useHere}>
            {W.useHere}
          </Button>
        )}
        <Button size="sm" variant={state.kind === "inUse" ? "soft" : "default"} onClick={action}>
          {label}
        </Button>
      </div>
    </div>
  );
}
