import { DragDropProvider } from "@dnd-kit/react";
import { isSortable, useSortable } from "@dnd-kit/react/sortable";
import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";

import { cx } from "../components/cx";
import { CLOSE_UNPLACED } from "../shell/chat-tab";
import { EmptyState } from "../components/empty-state";
import { TooltipIconButton } from "../components/icon-button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuShortcut, DropdownMenuTrigger } from "../components/menu";
import { useDaemon } from "../daemon";
import { RowMark } from "../sidebar/row";
import { AgentCursor } from "../browser/tab-icon";
import { Phone, Plus } from "../icons";
import { TabFace } from "../shell/other-tab";
import { SENSORS } from "../shell/tab-bar";
import { SLIDE } from "../shell/tab-group";
import { DEVICE_WORDS as W, type Listed, type Platform } from "../../../shared/device";
import { askClose, CloseDeviceDialog } from "./close";
import { bootOnShow, DeviceView } from "./live";
import { BootingRow, MAC, KEEP, MenusShown, SURFACE, Unbooted } from "./menus";
import { useAddDevice } from "./add";
import {
  closeTab,
  windowClosed,
  type Corner,
  moveWindow,
  placePip,
  reorderTabs,
  setExpanded,
  showTab,
  swap,
  toPanel,
  toPip,
  useDeviceList,
  useDeviceName,
  useHeld,
  useHolder,
  useViews,
  useViewsFromRust,
} from "./views";

/*
 * Where device views live besides a main-area tab (simulator.md "Several device views at once"): the Devices panel's
 * tabs, one device shown at a time (D64); pictures in picture floating over the chat (D51); windows of their own (D57).
 */

/**
 * A device tab's title, in the panel or the main area: its name, then what the session holding it is doing (owner).
 * `row`, that session; the device list's holder only till a watch hears it let go (views.ts).
 */
export function useDeviceTitle(device: string | undefined) {
  const name = useDeviceName(device);
  const holds = useHolder(device);
  const row = useDaemon().rows?.find((each) => each.id === holds);
  return { name, row, title: name && row?.title ? `${name} · ${row.title}` : name };
}

/** A device tab's icon: the sidebar's spinner while its holder's agent works, the agent's cursor while one drives it (D75, D104), else `idle`. */
export function DeviceTabIcon({ owner, device, idle = <Phone className="size-icon-md shrink-0" /> }: { owner: string; device?: string; idle?: ReactNode }) {
  const { row } = useDeviceTitle(device);
  const held = useHeld(device ?? `tab:${owner}`);
  return row?.mark === "working" ? <RowMark mark="working" label={row.title ?? ""} /> : held ? <AgentCursor /> : idle;
}

/** Every device, listed afresh when asked; each one's holder goes to the store (D75). */
function useDevices(active = false): [Listed[], () => void] {
  const { daemon } = useDaemon();
  const [listed, list] = useDeviceList();
  useEffect(() => {
    if (daemon) list();
  }, [daemon, list]);
  // Read again while the panel shows, so a tab not in front learns who holds its device (D75).
  useEffect(() => {
    if (!daemon || !active) return;
    const again = setInterval(list, 5000);
    return () => clearInterval(again);
  }, [daemon, active, list]);
  return [Array.isArray(listed) ? listed : [], list];
}

/** A drop at a page point: over the chat, a PiP. A window of its own is Open in's alone (D120). */
function dropped(device: string, at: { x: number; y: number }, chatEnd: number): boolean {
  if (at.x < chatEnd) {
    toPip(device, at.y < innerHeight / 2 ? (at.x < chatEnd / 2 ? "tl" : "tr") : at.x < chatEnd / 2 ? "bl" : "br");
    return true;
  }
  return false;
}

/** The Devices panel (D64): a tab per device with "+", the one in front live; Expand takes the whole area (D51). */
export function DevicesPanel({ active, owner }: { active: boolean; owner: string }) {
  const { views, project } = useViews();
  const [devices, list] = useDevices(active);
  const panel = useRef<HTMLDivElement>(null);
  // A device added since the list was read (Add simulator, Add emulator) is read again for its name.
  const unknown = views.tabs.some((id) => !devices.some((each) => each.id === id));
  useEffect(() => {
    if (unknown) list();
  }, [unknown, views.tabs.length, list]);
  const front = views.active && views.tabs.includes(views.active) ? views.active : views.tabs[0];
  const strip = useRef<HTMLDivElement>(null);
  // The front tab in sight, as the main tabs keep theirs (a new device's tab opens at the end), and again as a tab's
  // title grows with its holder's task.
  useEffect(() => {
    const show = () => strip.current?.querySelector(`[data-tab-id="${CSS.escape(front ?? "")}"]`)?.scrollIntoView({ block: "nearest", inline: "nearest" });
    const sizes = new ResizeObserver(show);
    for (const tab of strip.current?.children ?? []) sizes.observe(tab);
    return () => sizes.disconnect();
  }, [front, views.tabs]);
  const unopened = devices.filter((each) => !views.tabs.includes(each.id) && !views.pips.some((pip) => pip.device === each.id));
  const [booting, booted, resting] = [unopened.filter((each) => each.booting), unopened.filter((each) => each.booted && !each.booting), unopened.filter((each) => !each.booted && !each.booting)];
  // Add's chooser; the new device opens here as Creating and boots as it shows, as the picker's Add does; with none
  // yet, this is the only Add.
  const adder = useAddDevice();
  const add = (platform: Platform) =>
    adder.open(platform, {
      placed: toPanel,
      made: (temp, real) => {
        if (!real) return closeTab(temp);
        bootOnShow.add(real);
        swap(temp, real);
        list();
      },
    });
  return (
    <div ref={panel} data-slot="devices-panel" data-resting={active ? undefined : ""} className="flex min-h-0 flex-1 flex-col">
      <DragDropProvider
        sensors={SENSORS}
        onDragEnd={({ operation, canceled }) => {
          const { source, position } = operation;
          if (canceled || !isSortable(source)) return;
          const left = panel.current?.getBoundingClientRect().left ?? innerWidth;
          if (dropped(String(source.id), position.current, left)) return;
          if (source.index !== source.initialIndex) {
            const tabs = views.tabs.filter((each) => each !== source.id);
            tabs.splice(source.index, 0, String(source.id));
            reorderTabs(tabs);
          }
        }}
      >
        {/* "+" outside the tabs' scroll, so it stays in sight however many there are. */}
        {/* One line that scrolls sideways, as the main tabs' strip: no scrollbar to push "+" down, its edges fading. */}
        <div className="flex h-10 shrink-0 items-center gap-0.5 border-b border-divider px-1.5 text-xs">
          <div
            ref={strip}
            role="tablist"
            aria-label={W.devices}
            onWheel={(event) => Math.abs(event.deltaY) > Math.abs(event.deltaX) && (event.currentTarget.scrollLeft += event.deltaY)}
            className="tab-scroll scroll-edge-fade-x hide-scrollbar flex min-w-0 items-center gap-0.5 self-stretch overflow-x-auto"
          >
            {views.tabs.map((id, index) => (
              <DeviceTab key={id} id={id} index={index} front={id === front} />
            ))}
          </div>
          <DropdownMenu onOpenChange={(open) => open && list()}>
            <DropdownMenuTrigger render={<TooltipIconButton tooltip={W.addDevice} size="icon-md" className="shrink-0" />}>
              <Plus />
            </DropdownMenuTrigger>
            {/* Its end under "+", never flipped: "+" sits at the panel's end once tabs fill the row. */}
            <DropdownMenuContent align="end" collisionAvoidance={KEEP} className={cx("min-w-60", SURFACE)}>
              {unopened.length === 0 && devices.length > 0 && <DropdownMenuLabel>{W.noMore}</DropdownMenuLabel>}
              {/* As the picker: booted ones listed, the rest a submenu per kind (D117). */}
              {booting.length > 0 && <DropdownMenuLabel>{W.bootingNow}</DropdownMenuLabel>}
              {booting.map((each) => (
                <BootingRow key={each.id} device={each} onClick={() => toPanel(each.id)} />
              ))}
              {booted.length > 0 && <DropdownMenuLabel>{W.booted}</DropdownMenuLabel>}
              {booted.map((each) => (
                <DropdownMenuItem key={each.id} onClick={() => toPanel(each.id)}>
                  <span className="flex w-4 shrink-0 justify-center">
                    <span className="size-1.5 rounded-full bg-success" />
                  </span>
                  <span className="min-w-0 flex-1 truncate">{each.name}</span>
                  <DropdownMenuShortcut>{each.os}</DropdownMenuShortcut>
                </DropdownMenuItem>
              ))}
              {resting.length > 0 && <DropdownMenuLabel>{W.available}</DropdownMenuLabel>}
              <Unbooted devices={resting} pick={(id) => (bootOnShow.add(id), toPanel(id))} />
              {devices.length > 0 && <DropdownMenuSeparator />}
              {MAC && <DropdownMenuItem onClick={() => add("ios")}>{W.addSimulator}</DropdownMenuItem>}
              <DropdownMenuItem onClick={() => add("android")}>{W.addEmulator}</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </DragDropProvider>
      {adder.dialog}
      {front ? (
        // Each tab's view stays mounted and laid out, the ones behind invisible and paused on their last frame, so a switch
        // never starts one over (D101) nor redraws a resized canvas (D110).
        <div className="relative min-h-0 flex-1">
          {views.tabs.map((id) => (
            // Invisible keeps its video's last frame shown; with no transitions, as a button's would fade its inherited visibility,
            // leaving its pill over the front one's (theme.css undrawn).
            <div key={id} className={cx("absolute inset-0 flex flex-col", id !== front && "invisible **:transition-none!")}>
              <MenusShown value={active && id === front}>
                <DeviceView id={id} owner={owner} place="panel" active={active && id === front} onExpand={() => setExpanded(!views.expanded)} />
              </MenusShown>
            </div>
          ))}
        </div>
      ) : (
        <EmptyState variant="centered" icon={Phone} title={W.noDevices} detail={W.noDevicesLine} className="m-auto" />
      )}
      <CloseDeviceDialog key={project} />
    </div>
  );
}

/**
 * A device's tab: the main tabs' face and behaviour (D98) in the panel's own look (D114); dragged to reorder, or out to a PiP or a window of its own (D77).
 * Its title is the device's name, then what the session holding it is doing, spinning while its agent works (owner).
 */
function DeviceTab({ id, index, front }: { id: string; index: number; front: boolean }) {
  const { ref, handleRef, isDragging } = useSortable({ id, index, transition: SLIDE });
  // The last name any list told, so a list read afresh (or none yet after a remount) never shows the raw id for a moment.
  const { name = W.unnamed, row: holder, title } = useDeviceTitle(id);
  const classes = {
    // One weight front or back, so no tab changes width as another comes to the front.
    tab: cx("group/tab relative flex shrink-0 items-center rounded-control select-none", front ? "bg-fill text-foreground" : "text-muted-foreground hover:bg-fill", isDragging && "opacity-60"),
    button: cx("flex cursor-pointer items-center gap-1 py-1.5 ps-2.5 pe-1.75 outline-none", holder?.title ? "max-w-64" : "max-w-40"),
    // Room for the × kept always, so a tab never widens as it shows; the main tabs' ×, a size smaller and nearer the end, clear of the title (D116, D118).
    title: "me-4 truncate",
    close: cx(CLOSE_UNPLACED, "end-1 size-4 *:size-3"),
  };
  // No icon but the sidebar's spinner while the holder's agent works, or the agent's cursor while one holds it (D104).
  return <TabFace id={id} name={title ?? name} icon={<DeviceTabIcon owner="" device={id} idle={null} />} selected={front} classes={classes} separator={false} closing={false} fresh={false} onFresh={() => undefined} sortRef={ref} handleRef={handleRef} onSelect={() => showTab(id)} onClose={() => askClose(id, name)} />;
}

const PIP_MIN = 140;
const PIP_MAX = 520;
const GAP = 12;
const clamp = (value: number, least: number, most: number) => Math.min(Math.max(value, least), Math.max(most, least));

/** The pictures in picture over the chat (D51): new ones at a corner; dragged by the hover header and left where dropped (D121); resized from their side edges. */
/** `active` false (the panel expanded over them) stops their streams; they keep their last frame (D74). */
/** `below`, a device tab in front: they keep clear of its two header rows, its picker, Open in and zoom (D107). */
export function Pips({ active = true, below = false }: { active?: boolean; below?: boolean }) {
  const { views } = useViews();
  const area = useRef<HTMLDivElement>(null);
  // The chat's area, heard as the window or the right panels change, so a dropped PiP stays inside (D107).
  const [room, setRoom] = useState<DOMRect>();
  useEffect(() => {
    const own = area.current;
    if (!own) return;
    const heard = new ResizeObserver(() => setRoom(own.getBoundingClientRect()));
    heard.observe(own);
    return () => heard.disconnect();
  }, []);
  return (
    // A size container, so a PiP's width can follow the chat's height.
    <div ref={area} className={cx("device-pips pointer-events-none absolute inset-x-0 bottom-0 z-20 overflow-hidden", below ? "top-17" : "top-0")}>
      {views.pips.map((pip) => {
        const before = views.pips.filter((each) => each.corner === pip.corner && views.pips.indexOf(each) < views.pips.indexOf(pip));
        return <FloatingDevice key={pip.device} active={active} device={pip.device} corner={pip.corner} width={pip.width} at={pip.x === undefined || pip.y === undefined ? undefined : { x: pip.x, y: pip.y }} offset={before.reduce((sum, each) => sum + (each.width * 19) / 9 + GAP, 0)} area={area} room={room} below={below} />;
      })}
    </div>
  );
}

function FloatingDevice({ active, device, corner, width, at, offset, area, room, below }: { active: boolean; device: string; corner: Corner; width: number; at?: { x: number; y: number }; offset: number; area: React.RefObject<HTMLDivElement | null>; room?: DOMRect; below: boolean }) {
  // While dragged or resized: where it is, in the window's pixels (fixed, so it can pass over the sidebar), and which edge lights.
  const [moving, setMoving] = useState<{ x: number; y: number; w: number; edge?: "left" | "right" } | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const [top, left] = [corner[0] === "t", corner[1] === "l"];
  const height = (w: number) => (w * 19) / 9;
  // Where it was dropped, moved in only as far as a smaller window or a wider right panel needs (D107, D121).
  const [fit, setFit] = useState(at);
  useLayoutEffect(() => {
    const own = box.current;
    if (!at || !own || !room) return setFit(at);
    setFit({ x: clamp(at.x, 0, room.right - own.offsetWidth), y: clamp(at.y, below ? room.top : 0, innerHeight - own.offsetHeight) });
  }, [at?.x, at?.y, room, below, width]);

  function start(event: ReactPointerEvent, edge?: "left" | "right") {
    const own = box.current?.getBoundingClientRect();
    const room = area.current?.getBoundingClientRect();
    if (!own || !room || event.button !== 0) return;
    // A press on a header button stays a click.
    if (!edge && (event.target as HTMLElement).closest("button")) return;
    event.preventDefault();
    const from = { x: event.clientX, y: event.clientY, left: own.left, top: own.top, w: own.width, h: own.height };
    let now = { x: from.left, y: from.top, w: from.w, edge };
    setMoving(now);
    // Kept inside the window and left of the right panels, which end the chat's area; the sidebar may be crossed (D107).
    const onMove = (move: PointerEvent) => {
      const [dx, dy] = [move.clientX - from.x, move.clientY - from.y];
      if (!edge) now = { ...now, x: clamp(from.left + dx, 0, room.right - from.w), y: clamp(from.top + dy, below ? room.top : 0, innerHeight - from.h) };
      else {
        // Also no taller than theme.css's device-pip lets it be; at a bottom corner it grows upward, so it stays in the window.
        const most = Math.min(edge === "right" ? room.right - from.left : from.left + from.w, ((room.height - 2 * GAP) * 9) / 19);
        const w = Math.min(PIP_MAX, most, Math.max(PIP_MIN, from.w + (edge === "right" ? dx : -dx)));
        now = { ...now, w, x: edge === "left" ? from.left + from.w - w : from.left, y: top ? from.top : from.top + from.h - (from.h * w) / from.w };
      }
      setMoving(now);
    };
    const onUp = () => {
      removeEventListener("pointermove", onMove);
      removeEventListener("pointerup", onUp);
      setMoving(null);
      const middle = { x: now.x - room.left + now.w / 2, y: now.y - room.top + (box.current?.offsetHeight ?? height(now.w)) / 2 };
      const next = `${middle.y < room.height / 2 ? "t" : "b"}${middle.x < room.width / 2 ? "l" : "r"}` as Corner;
      placePip(device, next, now.w, now);
    };
    addEventListener("pointermove", onMove);
    addEventListener("pointerup", onUp);
  }

  // The height is the frame's own, from the device's shape.
  // Placed by theme.css's device-pip, which also keeps it no taller than the chat, GAP clear of its edges.
  const free = moving ?? (fit && { ...fit, w: width });
  const place = free ? { "data-left": free.x, "data-top": free.y, "data-width": free.w } : { [`data-${left ? "left" : "right"}`]: GAP, [`data-${top ? "top" : "bottom"}`]: GAP + offset, "data-width": width };
  return (
    <div
      ref={box}
      data-slot="device-pip"
      {...place}
      className={cx("device-pip pointer-events-auto flex flex-col", free ? "fixed" : "absolute", moving && !moving.edge && "cursor-grabbing")}
    >
      <DeviceView id={device} place="pip" active={active} grip={{ onPointerDown: (event) => start(event) }} />
      {(["left", "right"] as const).map((edge) => (
        <div
          key={edge}
          aria-hidden
          onPointerDown={(event) => start(event, edge)}
          className={cx("absolute inset-y-0 z-20 w-1.5 cursor-ew-resize hover:bg-primary", edge === "left" ? "start-0" : "end-0", moving?.edge === edge && "bg-primary")}
        />
      ))}
    </div>
  );
}

/** The main window keeps the device windows to the layout, and hears one closed, moved or resized (D57). */
export function useDeviceWindows(): void {
  useViewsFromRust(true);
  const { views, loaded, project } = useViews();
  // Its project's windows: another project's close as it shows (owner, 2026-12-06).
  useEffect(() => {
    if (loaded) window.brigadier?.deviceWindows(views.windows.map((each) => ({ ...each, project })));
  }, [loaded, views.windows, project]);
  useEffect(
    () =>
      window.brigadier?.onDeviceWindow((what, device, bounds) => {
        if (what === "closed") windowClosed(device);
        else if (bounds) moveWindow(device, bounds);
      }),
    [],
  );
}

/** A device's own window (D67): its header, then the card; it hears the layout as every window does. */
export function DeviceWindowPage({ device }: { device: string }) {
  useViewsFromRust();
  return (
    <div className="flex h-dvh min-h-0 flex-col bg-background">
      <DeviceView id={device} place="window" />
    </div>
  );
}
