import { useContext, useEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";

import { Button } from "../components/button";
import { cx } from "../components/cx";
import { EmptyState } from "../components/empty-state";
import { ErrorLine } from "../components/error-line";
import { TooltipIconButton } from "../components/icon-button";
import { ProgressLine } from "../components/progress-line";
import { ArrowUpRight, Download, ExternalLink, Phone, Spinner, X } from "../icons";
import { Chat } from "../icons/thread";
import { DeviceBar } from "./bar";
import { Captures } from "./capture";
import { ChatDot, StatusPill, type Driving } from "./driver";
import { PipWidth } from "./zoom";
import { useDeviceDrop } from "./drop";
import { DeviceLogs } from "./logs";
import { MenuDevice } from "./permissions";
import { type BodyButton, DeviceFrame, PLAIN, type Shape } from "./frame";
import { KEYS, type KeyName, SHOWN, SURFACE } from "./menus";
import { useDensity } from "./picture";
import type { Where } from "./views";
import { pressOf, strokeOf } from "../shortcuts";
import { DEVICE_WORDS as W, type Control, type Device, type DeviceButton, type DeviceState, type LogLine, type Platform, type Toggles, percent } from "../../../shared/device";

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
  /** Set while this view only looks on: another chat's agent works on the device. Opens that chat. */
  openChat?: () => void;
  /** Takes the device into this chat, offered while the other chat's agent isn't driving it. */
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
 * A device card: one iOS Simulator or Android emulator, its screen in a device frame (simulator.md "The tab", D65),
 * as "Bare phone, v3": one bar over the phone (bar.tsx), one pill under it saying who drives (driver.tsx). A window has
 * the bar under its title row; a PiP is the bare phone, its bar and pill on hover. live.tsx puts the helper's frames on a
 * canvas where `screen` is.
 */
export function DeviceTab({
  devices,
  device,
  place = "panel",
  driving,
  owner,
  chat,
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
  /** The chat this view is in: Send to chat on a capture attaches there. */
  owner?: string;
  /** The chat whose panel this is, sent with its changes: Rust refuses them while another chat's agent works on it. */
  chat?: string;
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
  point?: { available: boolean; pointing: boolean; count: number; trail: string[]; toggle: () => void; stop: () => void };
  on?: DeviceActions;
}) {
  const live = state.kind === "live" || state.kind === "paused";
  // A PiP's phone width (places.tsx).
  const pipWidth = useContext(PipWidth)?.width ?? 180;
  // Reconnecting keeps its last frame on the screen (live.tsx).
  const notice = live || state.kind === "reconnecting" ? null : <Notice name={device.name} state={state} action={on.action} />;
  // Shown, but the owner's presses and the bar's controls stay in the chat whose agent works on it.
  const acts = live && !on.openChat;
  const ios = device.platform === "ios";
  // Pixel accurate: a device pixel to each of the display's, whichever display it's on now.
  const density = useDensity();
  const width = zoom !== "fit" && physical ? physical * (zoom === "pixel" ? (scale ?? 1) / density : zoom) : undefined;
  const onButton = acts ? on.bodyButton : undefined;
  const [showLogs, setShowLogs] = useState(false);
  const own = useRef<HTMLDivElement>(null);
  const { onTop, fold } = useWindowFit(place, own, zoom !== "fit");
  // A file from Finder dropped anywhere on the view installs or adds it (drop.tsx); the gallery's views have no device.
  const drop = useDeviceDrop(device, chat, acts && Boolean(on.control), own);

  // The card's keys while it has focus; the rest go on to the app, or to the device from its screen.
  function keys(event: KeyboardEvent<HTMLDivElement>) {
    const name = keyOf(event.nativeEvent);
    if (!name) return;
    const screenKey = ["undo", "redo", "cut", "copy", "paste", "selectAll", "screenshot", "record"].includes(name);
    // Edit chords and the capture keys are the device's only from its screen; elsewhere in the card they're the app's.
    if (screenKey && !(event.target instanceof HTMLCanvasElement)) return;
    const done = run(name);
    if (done === false) return;
    event.preventDefault();
    event.stopPropagation();
  }
  function run(name: KeyName): false | void {
    const can = acts || ["pip", "window", "back"].includes(name);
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
    if (name === "back") return place !== "panel" ? on.move?.("panel") : false;
    if (name === "paste") return on.paste?.();
    const [key, mods] = EDIT[name];
    on.chord?.(key, [...mods, ios ? "meta" : "ctrl"]);
  }

  const pill = point?.pointing ? (
    // Picking: what's picked and Send to chat take the pill's place.
    <>
      <span data-slot="device-picking" className={cx("glass flex h-control-md w-full max-w-96 shrink-0 items-center gap-2 rounded-capsule p-0.5 ps-3 text-xs", SURFACE)}>
        {point.trail.length > 0 ? (
          <span className="min-w-0 flex-1 truncate text-muted-foreground">
            {point.trail.map((role, i) => <span key={i} className={cx(i === point.trail.length - 1 && "text-foreground")}>{i > 0 && " › "}{role}</span>)}
          </span>
        ) : (
          <span aria-live="polite" className={cx("min-w-0 flex-1 truncate", point.count === 0 && "text-muted-foreground")}>{point.count > 0 ? W.picked(point.count) : W.pickHint}</span>
        )}
        <Button size="xs" onClick={point.stop}>
          <Chat />
          {W.sendToChat}
        </Button>
      </span>
    </>
  ) : (
    <StatusPill driving={driving} recording={flags.recording} onTakeOver={on.takeOver} onContinue={on.continue} onStop={on.stop} onOpenChat={on.openChat} />
  );
  const bar = (side: "top" | "bottom") => (
    <DeviceBar
      devices={devices}
      device={device}
      place={place}
      live={acts}
      flags={flags}
      apps={apps}
      app={app}
      action={shape.action !== false}
      point={point}
      logs={{ shown: showLogs, toggle: () => setShowLogs(!showLogs) }}
      onTop={onTop}
      fold={fold}
      on={on}
      run={run}
      side={side}
    />
  );
  const phone = (className?: string) => (
    <DeviceFrame shape={shape} ios={ios} turns={turns} live={live} width={width} onButton={onButton} className={className}>
      {notice ? <div className="m-auto w-full px-4">{notice}</div> : screen}
    </DeviceFrame>
  );

  if (place === "pip") {
    // Picture in picture, a window of its own above every app (places.tsx): the bare phone; the bar above it, the pill
    // under it and × at its corner show on hover; otherwise a dot in the chat's colour says an agent drives.
    const reveal = "transition-opacity duration-200 ease-out opacity-0 pointer-events-none group-hover/pip:pointer-events-auto group-hover/pip:opacity-100 group-focus-within/pip:pointer-events-auto group-focus-within/pip:opacity-100";
    return (
      <MenuDevice value={{ device: device.id, chat }}>
        <div ref={own} data-pane="device" data-ground data-place="pip" tabIndex={-1} onKeyDown={keys} {...drop.handlers} className="group/pip flex w-max flex-col items-center gap-2 p-2 outline-none">
          <div className={cx("flex justify-center", reveal)}>{bar("top")}</div>
          <div data-width={pipWidth} className="device-wide relative flex justify-center">
            {phone(width ? undefined : "w-full")}
            <TooltipIconButton tooltip={W.backToPanel} shortcut={SHOWN.pip} side="top" size="icon-round" onClick={() => on.move?.("panel")} className={cx("glass app-no-drag absolute -start-1 -top-1", SURFACE, reveal)}>
              <X />
            </TooltipIconButton>
            {driving && (
              <span className="app-no-drag absolute -end-0.5 -top-0.5 flex group-hover/pip:invisible">
                <ChatDot driving={driving} className="size-2.5 shadow-overlay motion-safe:animate-pulse" tip={W.isDriving(driving.title)} />
              </span>
            )}
          </div>
          <div className={cx("flex w-max max-w-96 justify-center", reveal)}>{pill}</div>
          {showLogs && <DeviceLogs logs={logs} pip />}
          <Captures device={device.id} />
          {drop.overlay}
        </div>
      </MenuDevice>
    );
  }

  return (
    <MenuDevice value={{ device: device.id, chat }}>
      <div ref={own} data-pane="device" data-place={place} onKeyDown={keys} {...drop.handlers} className="@container flex min-h-0 flex-1 flex-col">
        {/* Its title row: the window's own buttons alone, and where it's dragged by (D67); the bar sits under it, as in the panel. */}
        {place === "window" && <div className="app-drag h-control-lg shrink-0" />}
        <div className="flex min-h-0 flex-1 flex-col @2xl:flex-row">
          <div data-slot="device-screen" className={cx("relative flex min-h-0 min-w-0 flex-1 flex-col items-center gap-2 p-3 pb-3.5", place === "window" && "pt-0")}>
            {bar("bottom")}
            {/* Only the device scrolls when zoomed past the view; the bar, the pill and the captures stay put. */}
            <div data-slot="device-stage" className="relative flex min-h-0 w-full flex-1 flex-col">
              <div className={cx("flex min-h-0 w-full flex-1 flex-col items-center", width ? "overflow-auto" : "justify-center")}>
                {phone(width ? "m-auto" : cx("min-h-0 flex-1", turns % 2 ? "w-full" : "max-w-full"))}
              </div>
              <Captures device={device.id} owner={place === "panel" ? owner : undefined} className="end-0 bottom-0" />
            </div>
            {pill}
            {drop.overlay}
          </div>
          {showLogs && <DeviceLogs logs={logs} />}
        </div>
      </div>
    </MenuDevice>
  );
}

/** The most of a device's name a window's bar shows, in CSS pixels. */
const NAME = 160;

/**
 * Its own window kept to the phone (app/main/device-windows.ts): a window's resize keeps the phone's shape, the folded
 * bar's width the least it goes to, and Stay on top (on at first); a PiP's window is just the size of what it shows. As
 * the window narrows, its bar first drops the device's name (the window's title has it), then folds Open in and Stay on
 * top under More (`fold`), so a phone resizes over the screen's whole range.
 */
function useWindowFit(place: Place, own: RefObject<HTMLDivElement | null>, zoomed: boolean) {
  const [top, setTop] = useState(true);
  const [fold, setFold] = useState(0);
  // What folds away, measured while shown: the name's room in the picker, and the end buttons.
  const folds = useRef({ name: 0, end: 0 });
  useEffect(() => void (place === "window" && window.brigadier?.deviceWindowSet?.({ top })), [place, top]);
  useEffect(() => {
    const root = own.current;
    if (place === "panel" || !root) return;
    const tell = () => {
      if (place === "pip") {
        const box = root.getBoundingClientRect();
        return window.brigadier?.deviceWindowSet?.({ size: { w: Math.ceil(box.width), h: Math.ceil(box.height) } });
      }
      const stage = root.querySelector("[data-slot=device-stage]")?.getBoundingClientRect();
      // The phone's own shape: its box takes the stage's, the drawn phone centred in it.
      const box = root.querySelector<HTMLElement>(".device-box");
      const phone = box?.getBoundingClientRect();
      const bar = root.querySelector("[data-slot=device-bar]");
      if (!stage?.height || !phone?.height || !bar) return;
      const extraH = innerHeight - stage.height;
      // The bar folded is the least, plus the screen's padding either side; the name shows whole (up to NAME) or not at all.
      const name = root.querySelector<HTMLElement>("[data-slot=device-name]");
      const end = root.querySelector("[data-fold]")?.getBoundingClientRect().width;
      // The name and its gap, and the picker's start padding past a bare chevron's (menus.tsx); the end and its gap.
      if (fold === 0) folds.current.name = (name?.getBoundingClientRect().width ?? 0) + 8;
      if (fold < 2 && end) folds.current.end = end + 2;
      const now = (fold > 0 ? 0 : folds.current.name) + (fold > 1 ? 0 : folds.current.end);
      // Its content's width, as the window may be narrower now.
      const least = bar.scrollWidth - now + 24;
      // The text's own width: scrollWidth rounds, cutting a name a fraction too long.
      const text = document.createRange();
      if (name) text.selectNodeContents(name);
      const full = Math.min(name ? text.getBoundingClientRect().width : 0, NAME);
      setFold(innerWidth >= least + folds.current.end + full + 8 ? 0 : innerWidth >= least + folds.current.end ? 1 : 2);
      window.brigadier?.deviceWindowSet?.({ aspect: { ratio: Number(box?.dataset.ratio) || phone.width / phone.height, extraW: innerWidth - stage.width, extraH, minW: Math.ceil(least), x: stage.left, y: stage.top, zoomed } });
    };
    const sizes = new ResizeObserver(tell);
    sizes.observe(root);
    for (const each of root.querySelectorAll(".device-box, [data-slot=device-bar]")) sizes.observe(each);
    return () => sizes.disconnect();
  }, [place, own, zoomed, fold]);
  return { onTop: place === "window" ? { on: top, set: setTop } : undefined, fold: place === "window" ? fold : 0 };
}

const SpinnerIcon = ({ className }: { className?: string }) => <Spinner className={cx(className, "motion-safe:animate-spin")} />;

/** What the screen shows while there's no screen yet: what's happening, or what's wrong and the action to take. */
function Notice({ name, state, action }: { name: string; state: DeviceState; action?: () => void }) {
  if (state.kind === "live" || state.kind === "paused" || state.kind === "reconnecting") return null;
  // Its name, and how far along: a first boot's setup runs longer, so its bar fills slower; it never fills before the screen comes.
  if (state.kind === "booting")
    return (
      <div className="flex flex-col items-center gap-3 text-center">
        <span className="text-sm font-medium">{name}</span>
        <ProgressLine title={W.booting(state.seconds, state.step)} done={100 * (1 - Math.exp(-state.seconds / (state.step === "setup" ? 40 : 12)))} total={100} className="text-xs" />
      </div>
    );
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
      ? [Phone, W.shutDownTitle, W.offLine, W.start]
      : state.kind === "elsewhere"
        ? [ExternalLink, W.shownElsewhere, W.shownElsewhereLine(state.name, state.chat), W.bringBack]
        : state.kind === "notDownloaded"
          ? [Download, W.notDownloaded, W.notDownloadedLine(state.size), <><Download aria-hidden />{W.download}</>]
          : [Phone, W.missing[state.what].title, W.missing[state.what].line, <>{W.missing[state.what].install}{state.what === "xcode" && <ArrowUpRight aria-hidden />}</>];
  return (
    // EmptyState's own padding spaces the button.
    <div className="flex flex-col items-center">
      <EmptyState variant="centered" icon={icon} title={title} detail={detail} />
      <Button size="sm" onClick={action}>
        {label}
      </Button>
    </div>
  );
}
