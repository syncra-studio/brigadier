import { createContext, useContext, useEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";

import { DropdownMenu as Menu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuShortcut, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from "../components/menu";
import { TooltipIconButton } from "../components/icon-button";
import { Check, ChevronDown, ExternalLink, Spinner } from "../icons";
import { PictureInPicture } from "../icons/note";
import { Undo } from "../icons/thread";
import { cx } from "../components/cx";
import { useDaemon } from "../daemon";
import { openSettings } from "../settings/shell";
import { pressOf } from "../shortcuts";
import { DEVICE_WORDS as W, type Conditions as Known, type Control, type Device, type DeviceButton } from "../../../shared/device";
import type { DeviceActions, Flags, Place } from "./tab";
import { useViews, type Where } from "./views";
import { PermissionsMenu } from "./permissions";

/* A device card's keys and menus (simulator.md "Controls"): Open in, the picker, Edit, Device and View. */
export const MAC = window.brigadier ? window.brigadier.platform === "darwin" : /Mac/.test(navigator.platform);
/** The card's keys (simulator.md "Controls", D51), while it has focus; ⌘ is Ctrl off macOS. */
export const KEYS = {
  home: "CmdOrCtrl+Shift+H",
  rotate: "CmdOrCtrl+Right",
  screenshot: "CmdOrCtrl+S",
  record: "CmdOrCtrl+R",
  point: "CmdOrCtrl+Shift+P",
  zoomIn: "CmdOrCtrl+=",
  zoomOut: "CmdOrCtrl+-",
  fit: "CmdOrCtrl+0",
  physical: "CmdOrCtrl+Shift+1",
  pixel: "CmdOrCtrl+Shift+2",
  softwareKeyboard: "CmdOrCtrl+K",
  pip: "CmdOrCtrl+Alt+P",
  window: "CmdOrCtrl+Alt+N",
  back: "CmdOrCtrl+Alt+B",
  undo: "CmdOrCtrl+Z",
  redo: "CmdOrCtrl+Shift+Z",
  cut: "CmdOrCtrl+X",
  copy: "CmdOrCtrl+C",
  paste: "CmdOrCtrl+V",
  selectAll: "CmdOrCtrl+A",
} as const;
export type KeyName = keyof typeof KEYS;

/** Opaque, so neither the menu row nor the device's cut-out shows through over a live screen. */
export const SURFACE = "bg-popover!";
/** Whether the view is the one shown: its menus close as another tab comes to the front or the panel closes. */
export const MenusShown = createContext(true);
function DropdownMenu(props: ComponentProps<typeof Menu>) {
  const shown = useContext(MenusShown);
  const [open, setOpen] = useState(false);
  useEffect(() => void (shown || setOpen(false)), [shown]);
  return <Menu {...props} open={open && shown} onOpenChange={(next, details) => (setOpen(next), props.onOpenChange?.(next, details))} />;
}
export const SHOWN = Object.fromEntries(Object.entries(KEYS).map(([name, accelerator]) => [name, pressOf(accelerator)])) as Record<KeyName, string>;

// Where a device can go from where it is, each with its icon; × anywhere but the panel sends it home too.
const PLACES: { to: Where; title: string; icon: typeof Undo; keys?: KeyName }[] = [
  { to: "panel", title: W.inPanel, icon: Undo },
  { to: "pip", title: W.pip, icon: PictureInPicture, keys: "pip" },
  { to: "window", title: W.inWindow, icon: ExternalLink, keys: "window" },
];
const places = (place: Place, on: DeviceActions) =>
  PLACES.filter((each) => each.to !== place).map(({ to, title, icon: Glyph, keys }) => (
    <DropdownMenuItem key={to} onClick={() => on.move?.(to)}>
      <Glyph />
      {title}
      {keys && (to !== "pip" || place === "panel") && <DropdownMenuShortcut>{SHOWN[keys]}</DropdownMenuShortcut>}
    </DropdownMenuItem>
  ));

/** Open in: the device's other places (D77). */
export function OpenIn({ place, on, className }: { place: Place; on: DeviceActions; className?: string }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<TooltipIconButton tooltip={W.openIn} size="icon-md" className={className} />}>
        <PictureInPicture />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" collisionAvoidance={KEEP} className={cx("min-w-52", SURFACE)}>
        {places(place, on)}
        {place === "pip" && <Accurate on={on} />}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** A PiP's Point and Pixel accurate, which size the PiP itself: greyed where that size doesn't fit the chat's area. */
function Accurate({ on }: { on: DeviceActions }) {
  return (
    <>
      <DropdownMenuSeparator />
      {(["physical", "pixel"] as const).map((name) => (
        <DropdownMenuItem key={name} disabled={!on.fits?.(name === "pixel" ? name : 1)} onClick={() => on.zoom?.(name === "pixel" ? name : 1)}>
          {name === "pixel" ? W.pixelAccurate : W.physical}
          <DropdownMenuShortcut>{SHOWN[name]}</DropdownMenuShortcut>
        </DropdownMenuItem>
      ))}
    </>
  );
}

// Each menu under its trigger, at the side it opens from, shifted only as far as the window needs (never flipped, nor beside it; a tall list scrolls).
export const KEEP = { align: "shift", fallbackAxisSide: "none" } as const;
const MENU_TRIGGER = "rounded-control px-2 py-1 outline-none hover:bg-fill data-popup-open:bg-fill";
const item = (title: string, onClick?: () => void, keys?: string) => (
  <DropdownMenuItem onClick={onClick}>
    {title}
    {keys && <DropdownMenuShortcut>{keys}</DropdownMenuShortcut>}
  </DropdownMenuItem>
);

/** The device picker (D66): Booted, then Available (will boot), Add, Open in new window, Shut down. */
const KINDS = ["iPhone", "iPad", "Android"] as const;
const kindOf = (each: Device) => (each.platform === "android" ? "Android" : each.name.startsWith("iPad") ? "iPad" : "iPhone");
const newestFirst = (a: string, b: string) => b.localeCompare(a, undefined, { numeric: true });

/** Devices not booted, a submenu per kind: its newest runtime's devices straight in it, older runtimes a submenu deeper (D108, D113, D117). */
export function Unbooted({ devices, pick }: { devices: Device[]; pick: (id: string) => void }) {
  const plain = (each: Device) => (
    <DropdownMenuItem key={each.id} onClick={() => pick(each.id)}>
      {each.name}
    </DropdownMenuItem>
  );
  return KINDS.map((kind) => {
    const all = devices.filter((each) => kindOf(each) === kind);
    const [newest, ...older] = [...new Set(all.map((each) => each.os))].sort(newestFirst);
    if (!newest) return null;
    return (
      <DropdownMenuSub key={kind}>
        <DropdownMenuSubTrigger>{kind}</DropdownMenuSubTrigger>
        <DropdownMenuSubContent className={SURFACE}>
          <DropdownMenuLabel>{newest}</DropdownMenuLabel>
          {all.filter((each) => each.os === newest).map(plain)}
          {older.length > 0 && <DropdownMenuSeparator />}
          {older.map((os) => (
            <DropdownMenuSub key={os}>
              <DropdownMenuSubTrigger>{os}</DropdownMenuSubTrigger>
              <DropdownMenuSubContent className={SURFACE}>{all.filter((each) => each.os === os).map(plain)}</DropdownMenuSubContent>
            </DropdownMenuSub>
          ))}
        </DropdownMenuSubContent>
      </DropdownMenuSub>
    );
  });
}

type Shown = Device & { booted?: boolean; booting?: { seconds: number } | null; lease?: string | null };

/** A device still booting has a spinner in place of the booted dot. */
export function BootingRow({ device, onClick }: { device: Device; onClick: () => void }) {
  return (
    <DropdownMenuItem onClick={onClick}>
      <span className="flex w-4 shrink-0 justify-center"><Spinner className="size-icon-xs text-muted-foreground motion-safe:animate-spin" /></span>
      <span className="min-w-0 flex-1 truncate">{device.name}</span>
      <DropdownMenuShortcut>{device.os}</DropdownMenuShortcut>
    </DropdownMenuItem>
  );
}

export function Picker({ devices, device, place, on }: { devices: Shown[]; device: Shown; place: Place; on: DeviceActions }) {
  const { rows } = useDaemon();
  const { session } = useViews();
  const booting = devices.filter((each) => each.booting);
  const booted = devices.filter((each) => each.booted && !each.booting);
  const rest = devices.filter((each) => !each.booted && !each.booting);
  const sessionTitle = (id: string) => rows?.find((each) => each.id === id)?.title || W.agent;
  const row = (each: Shown) => {
    const otherLease = each.lease && each.lease !== session ? sessionTitle(each.lease) : undefined;
    return (
      <DropdownMenuItem key={each.id} onClick={() => on.device?.(each.id)}>
        <span className="flex w-4 shrink-0 justify-center">
          {each.id === device.id ? <Check className="size-icon-sm" /> : each.booted ? <span className={cx("size-1.5 rounded-full", otherLease ? "bg-warning" : "bg-success")} /> : null}
        </span>
        <span className="min-w-0 flex-1 truncate">{each.name}</span>
        <DropdownMenuShortcut className="max-w-36 truncate" title={otherLease ? W.inUseBy(otherLease) : each.os}>
          {otherLease ? W.inUseBy(otherLease) : each.os}
        </DropdownMenuShortcut>
      </DropdownMenuItem>
    );
  };
  return (
    <DropdownMenu>
      <DropdownMenuTrigger className="flex min-w-0 items-center gap-1 rounded-control px-1.5 py-1 text-label outline-none hover:bg-fill data-popup-open:bg-fill">
        <span className="truncate font-medium">{device.name}</span>
        <span className="shrink-0 text-muted-foreground">{device.os}</span>
        <ChevronDown className="size-icon-sm shrink-0 text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent native={false} align="start" collisionAvoidance={KEEP} className={cx("min-w-64", SURFACE)}>
        {booting.length > 0 && <DropdownMenuLabel>{W.bootingNow}</DropdownMenuLabel>}
        {booting.map((each) => (
          <BootingRow key={each.id} device={each} onClick={() => on.device?.(each.id)} />
        ))}
        {booted.length > 0 && <DropdownMenuLabel>{W.booted}</DropdownMenuLabel>}
        {booted.map(row)}
        {rest.length > 0 && <DropdownMenuLabel>{W.available}</DropdownMenuLabel>}
        <Unbooted devices={rest} pick={(id) => on.device?.(id)} />
        <DropdownMenuSeparator />
        {place !== "window" && item(W.newWindow, () => on.move?.("window"), SHOWN.window)}
        {device.booted && <DropdownMenuItem variant="destructive" onClick={on.shutDown}>{W.shutDown(device.name)}</DropdownMenuItem>}
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={() => openSettings("simulators")}>{W.manageSimulators}</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

type MenuProps = { ios: boolean; flags: Flags; on: DeviceActions; run: (name: KeyName) => void };

export function EditMenu({ ios, flags, on, run }: MenuProps) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger className={MENU_TRIGGER}>{W.edit}</DropdownMenuTrigger>
      <DropdownMenuContent align="start" collisionAvoidance={KEEP} className={cx("min-w-60", SURFACE)}>
        {item(W.undo, () => run("undo"), SHOWN.undo)}
        {item(W.redo, () => run("redo"), SHOWN.redo)}
        <DropdownMenuSeparator />
        {item(W.cut, () => run("cut"), SHOWN.cut)}
        {item(W.copy, () => run("copy"), SHOWN.copy)}
        {item(W.paste, () => run("paste"), SHOWN.paste)}
        {item(W.delete, () => on.chord?.("Backspace", []))}
        {item(W.selectAll, () => run("selectAll"), SHOWN.selectAll)}
        <DropdownMenuSeparator />
        <DropdownMenuCheckboxItem checked={flags.macClipboard} onCheckedChange={(macClipboard) => on.flags?.({ macClipboard })}>
          {W.macClipboard}
        </DropdownMenuCheckboxItem>
        {/* Xcode 27.2 syncs the Mac's clipboard into a simulator itself, so iOS has no Get (D81). */}
        {!ios && item(W.getClipboard, on.getClipboard)}
        {item(W.sendClipboard, on.sendClipboard)}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The device's own buttons, each `brigadier sim key`'s name; Home and Rotate are on the pill. */
function Buttons({ ios, action, on }: { ios: boolean; action: boolean; on: DeviceActions }) {
  const press = (title: string, name: DeviceButton) => item(title, () => on.button?.(name));
  // An emulator's volume through adb's key event: the live button only shows the panel (control.rs).
  const volume = (title: string, name: DeviceButton) => (ios ? press(title, name) : item(title, () => on.control?.({ control: "button", name })));
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>{W.buttons}</DropdownMenuSubTrigger>
      <DropdownMenuSubContent className={cx("min-w-48", SURFACE)}>
        {press(W.lock, "lock")}
        {volume(W.volumeUp, "volume-up")}
        {volume(W.volumeDown, "volume-down")}
        {ios && action && press(W.actionButton, "action")}
        {ios && press(W.siri, "siri")}
        {!ios && press(W.back, "back")}
        {press(W.switcher, "switcher")}
        {press(W.shake, "shake")}
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

/**
 * A row per `brigadier sim set` name the device has (Rust's list: a platform's own, posture on a foldable), each
 * calling the same set. A toggle's tick and the battery are the device's as last read; a change shows at once and
 * is read again once its answer comes, so a refused one goes back.
 */
function Conditions({ ios, known, on, mark, read }: { ios: boolean; known: Known; on: DeviceActions; mark: (state: Known["state"]) => void; read: () => void }) {
  const { names, state } = known;
  const set = (what: string, ...value: string[]) => on.control?.({ control: "set", what, value }, read);
  const sub = (title: string, rows: ReactNode) => (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>{title}</DropdownMenuSubTrigger>
      <DropdownMenuSubContent className={cx("min-w-48", SURFACE)}>{rows}</DropdownMenuSubContent>
    </DropdownMenuSub>
  );
  const tick = (title: string, what: string, words = (on: boolean) => [on ? "on" : "off"]) => (
    <DropdownMenuCheckboxItem checked={state[what] === true} disabled={state[what] === undefined} onCheckedChange={(on) => (mark({ ...state, [what]: on }), set(what, ...words(on)))}>
      {title}
    </DropdownMenuCheckboxItem>
  );
  // Each sends only what changed: a level alone keeps the charger as it is, the charger alone the level.
  const battery = state.battery;
  const level = (next: number) => (battery && mark({ ...state, battery: { ...battery, level: next } }), set("battery", String(next)));
  const charger = (charging: boolean) => battery && (mark({ ...state, battery: { ...battery, charging } }), set("battery", charging ? "charging" : "unplugged"));
  const has = (name: string) => names.includes(name);
  const route = () => void window.brigadier?.pickFile(W.routeFile).then((path) => path && set("route", path));
  return (
    <>
      {has("biometric") &&
        sub(
          W.biometrics,
          <>
            {ios && tick(W.enrolled, "biometric", (on) => ["enrolled", on ? "on" : "off"])}
            {item(W.matching, () => set("biometric", "match"))}
            {item(W.nonMatching, () => set("biometric", "nomatch"))}
          </>,
        )}
      {has("location") &&
        sub(
          W.location,
          <>
            {W.places.map((place) => (
              <DropdownMenuItem key={place.name} onClick={() => set("location", place.at)}>
                {place.name}
              </DropdownMenuItem>
            ))}
            {ios && item(W.clearLocation, () => set("location", "clear"))}
            <DropdownMenuSeparator />
            {ios &&
              W.scenarios.map((name) => (
                <DropdownMenuItem key={name} onClick={() => set("route", name)}>
                  {name}
                </DropdownMenuItem>
              ))}
            {item(W.routeFile, route)}
            {item(W.stopRoute, () => set("route", "stop"))}
          </>,
        )}
      {has("battery") &&
        sub(
          W.battery,
          <>
            <DropdownMenuRadioGroup value={String(battery?.level ?? "")} onValueChange={(next: string) => level(Number(next))}>
              {W.levels.map((level) => (
                <DropdownMenuRadioItem key={level} value={String(level)}>
                  {`${level}%`}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
            <DropdownMenuSeparator />
            <DropdownMenuCheckboxItem checked={battery?.charging ?? false} disabled={!battery} onCheckedChange={charger}>
              {W.charging}
            </DropdownMenuCheckboxItem>
          </>,
        )}
      {has("signal") && sub(W.signal, [4, 3, 2, 1, 0].map((n) => <DropdownMenuItem key={n} onClick={() => set("signal", String(n))}>{W.bars(n)}</DropdownMenuItem>))}
      {has("data") && tick(W.mobileData, "data")}
      {has("wifi") && tick(W.wifi, "wifi")}
      {has("airplane") && tick(W.airplane, "airplane")}
      {has("call") && item(W.incomingCall, () => set("call", W.caller))}
      {has("call") && item(W.hangUp, () => set("call", "hangup"))}
      {has("sms") && item(W.sms, () => set("sms", W.caller, W.smsText))}
      {has("posture") &&
        sub(
          W.posture,
          (["closed", "half", "open"] as const).map((each) => (
            <DropdownMenuItem key={each} onClick={() => set("posture", each)}>
              {W.postures[each]}
            </DropdownMenuItem>
          )),
        )}
      {has("sensor") && sub(W.sensors, W.sensorRows.map((row) => <DropdownMenuItem key={row.name} onClick={() => set("sensor", row.sensor, row.value)}>{row.name}</DropdownMenuItem>))}
      {/* The app in front as it's sent (an empty app), whichever it is: never the one Brigadier launched last. */}
      {has("trim-memory") &&
        sub(
          W.trimMemory,
          W.trims.map((row) => (
            <DropdownMenuItem key={row.level} onClick={() => set("trim-memory", "", row.level)}>
              {row.name}
            </DropdownMenuItem>
          )),
        )}
      {has("memory") && item(W.memoryWarning, () => set("memory", "warning"))}
      {has("contrast") && tick(W.contrast, "contrast")}
      {has("reduce-motion") && tick(W.reduceMotion, "reduce-motion")}
      {has("text-size") && sub(W.textSize, W.textSizes.map((scale) => <DropdownMenuItem key={scale} onClick={() => set("text-size", String(scale))}>{W.percent(scale)}</DropdownMenuItem>))}
    </>
  );
}

const NONE: Known = { names: [], state: {} };

export function DeviceMenu({ ios, action, flags, apps, app, on, run }: MenuProps & { action: boolean; apps: { id: string; name: string }[]; app?: string }) {
  const control = (each: Control) => on.control?.(each);
  // Asked each time the menu opens, the toggles after each change too. The card can show another device since, so
  // its rows go till this device's answer comes, and an answer to an older ask is dropped.
  const [known, setKnown] = useState<Known>(NONE);
  const asked = useRef(0);
  const read = (fresh: boolean) => {
    const n = ++asked.current;
    if (fresh) {
      setKnown(NONE);
      void on.conditions?.().then((names) => n === asked.current && setKnown((was) => ({ ...was, names })));
    }
    void on.toggles?.().then((state) => n === asked.current && setKnown((was) => ({ ...was, state })));
  };
  return (
    <DropdownMenu onOpenChange={(open) => open && read(true)}>
      <DropdownMenuTrigger className={MENU_TRIGGER}>{W.deviceMenu}</DropdownMenuTrigger>
      <DropdownMenuContent align="start" collisionAvoidance={KEEP} className={cx("min-w-60", SURFACE)}>
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>{W.appearance}</DropdownMenuSubTrigger>
          <DropdownMenuSubContent className={SURFACE}>
            {item(W.light, () => control({ control: "appearance", value: "light" }))}
            {item(W.dark, () => control({ control: "appearance", value: "dark" }))}
            {item(W.toggle, () => control({ control: "appearance", value: "toggle" }))}
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>{W.keyboard}</DropdownMenuSubTrigger>
          <DropdownMenuSubContent className={cx("min-w-64", SURFACE)}>
            {ios ? (
              <>
                <DropdownMenuCheckboxItem
                  checked={flags.hardwareKeyboard}
                  onCheckedChange={(value) => (on.flags?.({ hardwareKeyboard: value }), control({ control: "hardwareKeyboard", value }))}
                >
                  {W.hardwareKeyboard}
                </DropdownMenuCheckboxItem>
                {item(W.softwareKeyboard, () => run("softwareKeyboard"), SHOWN.softwareKeyboard)}
              </>
            ) : (
              <DropdownMenuCheckboxItem checked={flags.showKeyboard} onCheckedChange={(value) => (on.flags?.({ showKeyboard: value }), control({ control: "showKeyboard", value }))}>
                {W.showKeyboard}
              </DropdownMenuCheckboxItem>
            )}
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        {item(W.addMedia, on.addMedia)}
        <PermissionsMenu ios={ios} app={app} apps={apps} />
        <DropdownMenuCheckboxItem checked={flags.slow} onCheckedChange={(value) => (on.flags?.({ slow: value }), control({ control: "slowAnimations", value }))}>
          {W.slowAnimations}
        </DropdownMenuCheckboxItem>
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>{W.statusBar}</DropdownMenuSubTrigger>
          <DropdownMenuSubContent className={cx("min-w-64", SURFACE)}>
            <DropdownMenuRadioGroup
              value={flags.statusBar}
              onValueChange={(value: Flags["statusBar"]) => (on.flags?.({ statusBar: value }), control({ control: "statusBar", value }))}
            >
              <DropdownMenuRadioItem value="live">{W.statusLive}</DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="941">{W.status941}</DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="full">{W.statusFull}</DropdownMenuRadioItem>
            </DropdownMenuRadioGroup>
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        {apps.length > 0 && (
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>{W.openApp}</DropdownMenuSubTrigger>
            <DropdownMenuSubContent className={SURFACE}>
              <DropdownMenuRadioGroup value={app ?? ""} onValueChange={(id: string) => on.app?.(id)}>
                {apps.map((each) => (
                  <DropdownMenuRadioItem key={each.id} value={each.id}>
                    {each.name}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        )}
        <DropdownMenuSeparator />
        <Buttons ios={ios} action={action} on={on} />
        {known.names.length > 0 && <DropdownMenuLabel>{W.conditions}</DropdownMenuLabel>}
        <Conditions ios={ios} known={known} on={on} mark={(state) => setKnown((was) => ({ ...was, state }))} read={() => read(false)} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function ViewMenu({ place, on, run }: Omit<MenuProps, "ios" | "flags"> & { place: Place }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger className={MENU_TRIGGER}>{W.view}</DropdownMenuTrigger>
      <DropdownMenuContent align="start" collisionAvoidance={KEEP} className={cx("min-w-60", SURFACE)}>
        {item(W.zoomIn, () => run("zoomIn"), SHOWN.zoomIn)}
        {item(W.zoomOut, () => run("zoomOut"), SHOWN.zoomOut)}
        {item(W.zoomFit, () => run("fit"), SHOWN.fit)}
        {item(W.physical, () => run("physical"), SHOWN.physical)}
        {item(W.pixelAccurate, () => run("pixel"), SHOWN.pixel)}
        <DropdownMenuSeparator />
        {place === "panel" && item(W.expand, on.expand)}
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>{W.openIn}</DropdownMenuSubTrigger>
          <DropdownMenuSubContent className={SURFACE}>{places(place, on)}</DropdownMenuSubContent>
        </DropdownMenuSub>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

