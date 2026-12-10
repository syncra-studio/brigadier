import { useContext, useState, type KeyboardEvent, type ReactNode } from "react";

import { Button } from "../components/button";
import { cx } from "../components/cx";
import { EmptyState } from "../components/empty-state";
import { ErrorLine } from "../components/error-line";
import { TooltipIconButton } from "../components/icon-button";
import { ProgressLine } from "../components/progress-line";
import { Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip";
import { ArrowLeft, ArrowRotateCw, ArrowUpRight, Download, ExternalLink, House, Minus, Phone, Plus, Spinner, X } from "../icons";
import { Camera } from "../icons/browser";
import { DragDots, MinimizeRight } from "../icons/note";
import { Cursor } from "../icons/settings";
import { Terminal, Undo } from "../icons/thread";
import { AgentCursor } from "../browser/tab-icon";
import { Captures, Elapsed } from "./capture";
import { DriverTag, type Driving } from "./driver";
import { PipWidth } from "./zoom";
import { useDeviceDrop } from "./drop";
import { DeviceLogs } from "./logs";
import { MenuDevice } from "./permissions";
import { type BodyButton, DeviceFrame, PLAIN, type Shape } from "./frame";
import { DeviceMenu, EditMenu, KEYS, type KeyName, MAC, OpenIn, Picker, SHOWN, ViewMenu } from "./menus";
import { useDensity } from "./picture";
import type { Where } from "./views";
import { pressOf, strokeOf } from "../shortcuts";
import { DEVICE_WORDS as W, type Control, type Device, type DeviceButton, type DeviceState, type LogLine, type Platform, type Toggles, percent } from "../../../shared/device";
import { DEVICE_TOOL_WORDS as T } from "../../../shared/device-tools";

/** Where a device view sits (simulator.md "Several device views at once"): a main-area tab (D56), the Devices panel (D64), a picture in picture or a window of its own (D57). */
export type Place = "tab" | "panel" | "pip" | "window";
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
 * Its header holds the picker and where it can go; then who holds it, the Edit, Device and View menus with zoom, the
 * phone, and a floating pill: Back (Android), Home, Rotate, Screenshot, Record. A PiP shows the phone with a bar above it
 * on hover; a window has its own header (D67). live.tsx puts the helper's frames on a canvas where `screen` is.
 */
export function DeviceTab({
  devices,
  device,
  place = "tab",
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
  point?: { pointing: boolean; count: number; toggle: () => void; stop: () => void };
  on?: DeviceActions;
}) {
  const live = state.kind === "live" || state.kind === "paused";
  // A PiP's place over the chat: which side its buttons go, and whether it's a bubble (places.tsx).
  const floating = useContext(PipWidth);
  // Reconnecting keeps its last frame on the screen (live.tsx).
  const notice = live || state.kind === "reconnecting" ? null : <Notice state={state} action={on.action} />;
  const ios = device.platform === "ios";
  // Pixel accurate: a device pixel to each of the display's, whichever display it's on now.
  const density = useDensity();
  const width = zoom !== "fit" && physical ? physical * (zoom === "pixel" ? (scale ?? 1) / density : zoom) : undefined;
  const onButton = live ? on.bodyButton : undefined;
  // Every view's Logs toggle opens the one list; the wide main-area tab starts with it open.
  const [showLogs, setShowLogs] = useState(place === "tab");
  const logsButton = (
    <Icon tip={showLogs ? T.hideLogs : T.showLogs} pressed={showLogs} onClick={() => setShowLogs(!showLogs)}>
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
    // A bubble: its screen in a circle ringed in its driver's hue, the agent's cursor on it; a click opens it (places.tsx).
    if (floating?.bubble)
      return (
        // Focusable, so Enter or Space opens it as a click does; its screen inert, so no key reaches the device.
        <div
          data-pane="device"
          data-place="pip"
          role="button"
          tabIndex={0}
          aria-label={W.fromBubble(device.name)}
          onKeyDown={(event) => (event.key === "Enter" || event.key === " ") && (event.preventDefault(), floating.toBubble?.(false))}
          className="relative flex w-18 flex-col items-center gap-1 rounded-full outline-none focus-visible:focus-ring"
        >
          <div data-hue={driving?.hue} className="device-bubble relative size-18 overflow-hidden rounded-full bg-surface-under">
            <div inert className="absolute -top-2 left-1/2 w-28 -translate-x-1/2">
              <DeviceFrame shape={shape} ios={ios} turns={turns} live={live} className="w-full">
                {notice ? null : screen}
              </DeviceFrame>
            </div>
            {/* Over the screen, so a press drags or opens the bubble and never reaches the device. */}
            <div className="absolute inset-0" />
          </div>
          {driving && (
            <span className="absolute -end-1 top-12 flex size-6 items-center justify-center rounded-full bg-menu shadow-overlay">
              <AgentCursor />
            </span>
          )}
          <span className="max-w-24 truncate rounded-capsule bg-menu px-1.5 text-2xs shadow-overlay">{driving ? driving.title : device.name}</span>
        </div>
      );
    return (
      <MenuDevice value={device.id}>
      <div data-pane="device" data-place="pip" tabIndex={-1} onKeyDown={keys} {...drop.handlers} className="group/pip relative flex min-h-0 flex-1 flex-col items-center gap-2 outline-none">
        {/* Its buttons beside the phone, never over it, brighter while the pointer is near; its drag handle moves it (places.tsx). */}
        <div className={cx("absolute top-6 z-10 flex flex-col gap-0.5 rounded-capsule border border-border bg-menu p-0.5 opacity-40 shadow-overlay transition-opacity group-hover/pip:opacity-100 group-focus-within/pip:opacity-100", { before: "-start-10", after: "-end-10", inside: "end-1" }[floating?.bar ?? "after"])}>
          <Icon tip={W.toBubble} round onClick={() => floating?.toBubble?.(true)}>
            <Minus />
          </Icon>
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
      ) : (
        <div data-slot="device-toolbar" className="flex h-9 shrink-0 items-center gap-1 border-b border-divider px-1.5">
          {driven && <AgentCursor />}
          <Picker devices={devices} device={device} place={place} on={on} />
          <div className="flex-1" />
          {point?.pointing && (
            <span className={cx("flex min-w-0 items-center gap-2 text-xs text-muted-foreground", point.count > 0 && "shrink-0")}>
              <span aria-live="polite" className={point.count > 0 ? "whitespace-nowrap" : "truncate"}>{point.count > 0 ? `${point.count} picked` : "Click or drag on the screen"}</span>
              <Button size="sm" onClick={point.stop}>Done</Button>
            </span>
          )}
          <OpenIn place={place} on={on} />
          {place === "panel" && (
            <Icon tip={W.close} onClick={on.close}>
              <X />
            </Icon>
          )}
        </div>
      )}
      <div className={cx("flex h-8 shrink-0 items-center gap-0.5 px-1.5 text-label", grey)}>
        <EditMenu ios={ios} flags={flags} on={on} run={run} />
        <DeviceMenu ios={ios} action={shape.action !== false} flags={flags} apps={apps} app={app} on={on} run={run} />
        <ViewMenu place={place} on={on} run={run} />
        <div className="flex-1" />
        {logsButton}
        <Icon tip={W.zoomOut} keys={SHOWN.zoomOut} onClick={() => on.zoom?.("out")}>
          <Minus />
        </Icon>
        <button type="button" onClick={() => on.zoom?.("fit")} className={cx("rounded-control px-1.5 py-1 text-xs", zoom === "fit" ? "bg-fill" : "text-muted-foreground hover:bg-fill")}>
          {W.fit}
        </button>
        <button type="button" onClick={() => on.zoom?.(1)} className={cx("rounded-control px-1.5 py-1 text-xs", zoom === 1 ? "bg-fill" : "text-muted-foreground hover:bg-fill")}>
          {W.point}
        </button>
        <button type="button" onClick={() => on.zoom?.("pixel")} className={cx("rounded-control px-1.5 py-1 text-xs", zoom === "pixel" ? "bg-fill" : "text-muted-foreground hover:bg-fill")}>
          {W.pixel}
        </button>
        <Icon tip={W.zoomIn} keys={SHOWN.zoomIn} onClick={() => on.zoom?.("in")}>
          <Plus />
        </Icon>
      </div>
      <div className="flex min-h-0 flex-1 flex-col @2xl:flex-row">
        <div data-slot="device-screen" className={cx("relative flex min-w-0 flex-1 flex-col items-center gap-3 p-4", width ? "overflow-auto" : "justify-center")}>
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
          <DriverTag driving={driving} onTakeOver={on.takeOver} onContinue={on.continue} onStop={on.stop} />
          <div className={cx("flex shrink-0 items-center gap-0.5 rounded-capsule border border-border bg-menu p-0.5 shadow-overlay", grey)}>
            {!ios && (
              <Icon tip={W.back} round onClick={() => on.button?.("back")}>
                <ArrowLeft />
              </Icon>
            )}
            <Icon tip={W.home} keys={SHOWN.home} round onClick={() => run("home")}>
              <House />
            </Icon>
            <Icon tip={W.rotate} keys={SHOWN.rotate} round onClick={() => run("rotate")}>
              <ArrowRotateCw />
            </Icon>
            <Icon tip={W.screenshot} keys={SHOWN.screenshot} round onClick={() => run("screenshot")}>
              <Camera />
            </Icon>
            <Icon tip={flags.recording ? W.stopRecording : W.record} keys={SHOWN.record} round onClick={() => run("record")}>
              <svg viewBox="0 0 16 16" aria-hidden>
                {flags.recording ? <rect x="4" y="4" width="8" height="8" rx="1.5" className="fill-destructive" /> : <circle cx="8" cy="8" r="5" className="fill-destructive" />}
              </svg>
            </Icon>
            {flags.recording && <Elapsed since={flags.recording} />}
            {point && (
              <>
                <span aria-hidden className="mx-0.5 h-icon-md w-px bg-input" />
                <TooltipIconButton tooltip={point.pointing ? "Stop pointing" : "Point at things for the chat"} shortcut={SHOWN.point} size="icon-md" pressed={point.pointing} className={cx("rounded-capsule", point.pointing && "bg-fill text-link")} onClick={point.toggle}>
                  <Cursor />
                </TooltipIconButton>
              </>
            )}
          </div>
          <Captures device={device.id} />
          {drop.overlay}
        </div>
        {showLogs && <DeviceLogs logs={logs} />}
      </div>
    </div>
    </MenuDevice>
  );
}

function Icon({ tip, keys, round, pressed, className, onClick, children }: { tip: string; keys?: string; round?: boolean; pressed?: boolean; className?: string; onClick?: () => void; children: ReactNode }) {
  return (
    <TooltipIconButton tooltip={tip} shortcut={keys} size="icon-md" pressed={pressed} className={cx(round && "rounded-capsule", pressed && "bg-fill", className)} onClick={onClick}>
      {children}
    </TooltipIconButton>
  );
}

const SpinnerIcon = ({ className }: { className?: string }) => <Spinner className={cx(className, "motion-safe:animate-spin")} />;

/** What the screen shows while there's no screen yet: what's happening, or what's wrong and the one thing to do. */
function Notice({ state, action }: { state: DeviceState; action?: () => void }) {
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
      <Button size="sm" variant={state.kind === "inUse" ? "soft" : "default"} onClick={action}>
        {label}
      </Button>
    </div>
  );
}
