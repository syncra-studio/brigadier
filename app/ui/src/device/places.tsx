import { DragDropProvider } from "@dnd-kit/react";
import { isSortable, useSortable } from "@dnd-kit/react/sortable";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";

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
import { askClose } from "./close";
import { bootOnShow, DeviceView } from "./live";
import { PipWidth } from "./zoom";
import { BUBBLE, BUBBLE_TALL, nearest, type Spot, spotsIn } from "./spots";
import { BootingRow, MAC, KEEP, MenusShown, SURFACE, Unbooted } from "./menus";
import { useAddDevice } from "./add";
import {
  closeTab,
  type Corner,
  placePip,
  reorderTabs,
  setBubble,
  setExpanded,
  showTab,
  swap,
  toPanel,
  toPip,
  useDeviceList,
  useDeviceName,
  useEveryWindow,
  useHeld,
  useHolder,
  useViews,
  useViewsFromRust,
  windowHeard,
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
  const { views } = useViews();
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
/** The driver's tag under a PiP's phone and the gap above it (tab.tsx, driver.tsx; theme.css device-pip). */
const BAR = 36;
const BUTTONS = 40; // Its buttons' column beside it (tab.tsx's -start-10, -end-10).
/** How far its resize handles reach past its edges (HANDLES), kept inside the chat's area too. */
const REACH = 12;
const clamp = (value: number, least: number, most: number) => Math.min(Math.max(value, least), Math.max(most, least));

/**
 * A PiP's resize handles, wholly outside its edges and corners so the whole bezel still drags it and the screen's
 * corners stay the device's: which way each side moves (-1 its start or top, 1 its end or bottom), its place and cursor.
 */
const HANDLES: { x: -1 | 0 | 1; y: -1 | 0 | 1; className: string }[] = [
  { x: 0, y: -1, className: "inset-x-0 -top-2 h-2 cursor-ns-resize" },
  { x: 0, y: 1, className: "inset-x-0 -bottom-2 h-2 cursor-ns-resize" },
  { x: -1, y: 0, className: "inset-y-0 -start-2 w-2 cursor-ew-resize" },
  { x: 1, y: 0, className: "inset-y-0 -end-2 w-2 cursor-ew-resize" },
  { x: -1, y: -1, className: "-start-3 -top-3 size-3 cursor-nwse-resize" },
  { x: 1, y: 1, className: "-end-4 -bottom-4 flex size-5 cursor-nwse-resize items-end justify-end p-0.5 text-muted-foreground hover:text-foreground" },
  { x: 1, y: -1, className: "-end-3 -top-3 size-3 cursor-nesw-resize" },
  { x: -1, y: 1, className: "-start-3 -bottom-3 size-3 cursor-nesw-resize" },
];
type Handle = (typeof HANDLES)[number];

/** The pictures in picture over the chat (D51): new ones at a corner; dragged by the bar above the phone or its bezel and left where dropped (D121); resized from every edge and corner. */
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
  // Each one's phone height to its width, heard from it (FloatingDevice), so its height as drawn is known here.
  const [ratios, setRatios] = useState<Record<string, number>>({});
  const heardRatio = useCallback((device: string, ratio: number) => setRatios((now) => (now[device] === ratio ? now : { ...now, [device]: ratio })), []);
  // Each corner's stack, from the corner along the chat's height; one that would pass its far edge starts a column
  // beside, so every bar stays in reach and none sits over another. With no room for a column, clear of the corner
  // across (its columns, or its widest PiP before they're placed), it goes a bar's height further from the corner than
  // the one before, over its phone but clear of its bar: at a bottom corner it's drawn under the one before (`drawn`),
  // whose bar it would else cover. One left where dropped isn't in a stack. A right corner's that would reach the
  // left one's steps clear of its bar (`stepped`, `step`): at the top a bar's height further down, drawn over it; at
  // the bottom, with the bars on top, so its own bar is a bar's height above the left one's top, drawn under it. Where
  // that step would pass the chat's far edge, both corners' narrow to sit side by side instead (`wide`).
  const wide = new Map(views.pips.map((each) => [each.device, each.bubble ? BUBBLE : each.width]));
  const most = new Map<string, number>();
  const tallOf = (pip: (typeof views.pips)[number]) => (pip.bubble ? BUBBLE_TALL : BAR + (wide.get(pip.device) ?? pip.width) * (ratios[pip.device] ?? 19 / 9));
  const stacked = new Map<string, { offset: number; aside: number }>();
  const stack = (corner: string) => views.pips.filter((each) => each.corner === corner && each.x === undefined);
  const reach = new Map<string, number>();
  const stepped = new Set<string>();
  // How far the right corner's first goes from its corner, below or above the left corner's top `across`.
  const step = (side: string, across: number, first: (typeof views.pips)[number]) => (side === "t" ? BAR + GAP : Math.max(0, across - tallOf(first) + BAR + GAP));
  for (const side of ["t", "b"]) {
    const [start, end] = [stack(`${side}l`), stack(`${side}r`)];
    const widest = (pips: typeof start) => Math.max(0, ...pips.map((each) => wide.get(each.device) ?? each.width));
    if (!room || !start.length || !end.length || widest(start) + GAP + widest(end) <= room.width - 2 * GAP) continue;
    if (step(side, Math.max(...start.map(tallOf)), end[0]) + Math.max(...end.map(tallOf)) <= room.height - 2 * GAP) continue;
    const half = (room.width - 3 * GAP) / 2;
    for (const pip of [...start, ...end]) {
      wide.set(pip.device, Math.min(pip.width, half));
      most.set(pip.device, half);
    }
  }
  for (const corner of ["tl", "tr", "bl", "br"]) {
    const across = `${corner[0]}${corner[1] === "l" ? "r" : "l"}`;
    const taken = reach.get(across) ?? Math.max(0, ...stack(across).map((each) => wide.get(each.device) ?? each.width));
    if (corner[1] === "r" && room && taken && stack(corner).length && taken + GAP + Math.max(0, ...stack(corner).map((each) => wide.get(each.device) ?? each.width)) > room.width - 2 * GAP) stepped.add(corner);
    const top = Math.max(0, ...stack(across).map((each) => (stacked.get(each.device)?.offset ?? 0) + tallOf(each)));
    let [offset, aside, widest, last] = [stepped.has(corner) ? step(corner[0], top, stack(corner)[0]) : 0, 0, 0, 0];
    for (const pip of stack(corner)) {
      const [width, tall] = [wide.get(pip.device) ?? pip.width, tallOf(pip)];
      if (widest && room && offset + tall > room.height - 2 * GAP) {
        const beside = aside + widest + GAP;
        if (beside + width <= room.width - 2 * GAP - (taken && taken + GAP)) [offset, aside, widest] = [0, beside, 0];
        else offset = last + BAR + GAP;
      }
      stacked.set(pip.device, { offset, aside });
      [last, offset, widest] = [offset, offset + tall + GAP, Math.max(widest, width)];
    }
    reach.set(corner, widest && aside + widest);
  }
  const order = (pip: (typeof views.pips)[number], i: number) => (pip.x !== undefined ? i : (stepped.has(pip.corner) ? 1e4 : 0) + i) * (pip.corner[0] === "b" && pip.x === undefined ? -1 : 1);
  const drawn = views.pips.map((pip, i) => ({ pip, at: order(pip, i) })).sort((a, b) => a.at - b.at).map((each) => each.pip);
  return (
    // A size container, so a PiP's width can follow the chat's height.
    <div ref={area} className={cx("device-pips pointer-events-none absolute inset-x-0 bottom-0 z-20 overflow-hidden", below ? "top-17" : "top-0")}>
      {drawn.map((pip) => (
        <FloatingDevice key={pip.device} active={active} device={pip.device} bubble={pip.bubble} corner={pip.corner} width={wide.get(pip.device) ?? pip.width} most={most.get(pip.device)} onRatio={heardRatio} at={pip.x === undefined || pip.y === undefined ? undefined : { x: pip.x, y: pip.y }} {...(stacked.get(pip.device) ?? { offset: 0, aside: 0 })} area={area} room={room} />
      ))}
    </div>
  );
}

function FloatingDevice({ active, device, bubble, corner, width, most, onRatio, at, offset, aside, area, room }: { active: boolean; device: string; bubble?: boolean; corner: Corner; width: number; most?: number; onRatio: (device: string, ratio: number) => void; at?: { x: number; y: number }; offset: number; aside: number; area: React.RefObject<HTMLDivElement | null>; room?: DOMRect }) {
  // While dragged or resized: where it is, in the window's pixels (fixed, so it can pass over the sidebar), and by which handle.
  const [moving, setMoving] = useState<{ x: number; y: number; w: number; handle?: Handle; spots?: Spot[]; near?: Spot; h?: number } | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const [top, left] = [corner[0] === "t", corner[1] === "l"];
  // Where it was dropped, moved in only as far as a smaller window or a wider right panel needs (D107, D121): inside the
  // chat's area, never up over the tab bar, whose window-drag band would take its presses.
  const [fit, setFit] = useState(at);
  // Its height as drawn (the bar, and the phone once its shape is known), and the phone's height to its width, turned
  // as it is, which theme.css's device-pip keeps it no taller than the chat by.
  const [tall, setTall] = useState(0);
  const [ratio, setRatio] = useState<number>();
  useLayoutEffect(() => {
    const own = box.current;
    if (!own) return;
    const heard = new ResizeObserver(() => {
      setTall(own.offsetHeight);
      const phone = own.querySelector(".device-box")?.getBoundingClientRect();
      if (phone?.width) setRatio(Math.round((1000 * phone.height) / phone.width) / 1000);
    });
    heard.observe(own);
    return () => heard.disconnect();
  }, []);
  useEffect(() => void (ratio && onRatio(device, ratio)), [ratio, device, onRatio]);
  useLayoutEffect(() => {
    const own = box.current;
    if (!at || !own || !room) return setFit(at);
    setFit({ x: clamp(at.x, 0, room.right - REACH - own.offsetWidth), y: clamp(at.y, room.top + REACH, room.bottom - REACH - tall) });
  }, [at?.x, at?.y, room, width, tall]);

  function start(event: ReactPointerEvent<HTMLElement>, handle?: Handle) {
    const own = box.current?.getBoundingClientRect();
    const room = area.current?.getBoundingClientRect();
    const phone = box.current?.querySelector(".device-box")?.getBoundingClientRect();
    if (!own || !room || !phone || event.button !== 0) return;
    // The bar and the bezel move it; its screen is the device's, a button stays a click, and a press in a menu
    // portaled from it isn't in it at all.
    const target = event.target as HTMLElement;
    if (!handle && (!box.current?.contains(target) || target.closest("button, [data-screen]"))) return;
    event.preventDefault();
    event.stopPropagation();
    // Held by what was pressed, so its cursor stays while the pointer runs ahead of it.
    event.currentTarget.setPointerCapture(event.pointerId);
    const from = { x: event.clientX, y: event.clientY, left: own.left, top: own.top, w: own.width, h: own.height };
    // The phone's height to its width, and the bar's, which count in its bounds (BAR).
    const [k, bar] = [phone.height / phone.width, own.height - phone.height];
    let now: NonNullable<typeof moving> = { x: from.left, y: from.top, w: from.w, handle };
    // While it moves, where it would snap (spotsIn), the near one brighter; a resize keeps its place.
    const spots = handle ? undefined : spotsIn(room, from.w, from.h, GAP);
    setMoving({ ...now, spots, h: from.h });
    // Kept inside the chat's area, left of the right panels; the sidebar may be crossed (D107).
    const onMove = (move: PointerEvent) => {
      const [dx, dy] = [move.clientX - from.x, move.clientY - from.y];
      if (!handle) now = { ...now, x: clamp(from.left + dx, 0, room.right - REACH - from.w), y: clamp(from.top + dy, room.top + REACH, room.bottom - REACH - from.h) };
      else {
        // Its aspect kept: a side gives the width, a top or bottom the phone's height; a corner, whichever moved more.
        const byX = from.w + handle.x * dx;
        const byY = (from.h - bar + handle.y * dy) / k;
        const asked = !handle.y ? byX : !handle.x ? byY : Math.abs(byX - from.w) > Math.abs(byY - from.w) ? byX : byY;
        // The room from the edges that stay put, so the side or corner across from the handle never moves; a top or
        // bottom handle keeps no side, so it may shift across.
        const right = room.right - REACH;
        const across = handle.x > 0 ? right - from.left : handle.x < 0 ? from.left + from.w : right;
        const topStays = handle.y > 0 || (!handle.y && top);
        const down = topStays ? room.bottom - REACH - from.top : from.top + from.h - room.top - REACH;
        // As theme.css's device-pip caps it too, before it's anchored: by this body's own proportions, turned as it is,
        // and the chat's width, which a PiP over the sidebar could else ask past.
        const w = clamp(asked, PIP_MIN, Math.min(PIP_MAX, across, room.width - 2 * GAP, (down - bar) / k, (room.height - 2 * GAP - bar) / k));
        const h = bar + w * k;
        const x = handle.x < 0 ? from.left + from.w - w : handle.x > 0 ? from.left : from.left + (from.w - w) / 2;
        const y = topStays ? from.top : from.top + from.h - h;
        now = { ...now, w, x: clamp(x, 0, room.right - REACH - w), y: clamp(y, room.top + REACH, room.bottom - REACH - h) };
      }
      setMoving({ ...now, spots, h: from.h, near: spots && nearest(spots, now) });
    };
    const onUp = (up: PointerEvent) => {
      removeEventListener("pointermove", onMove);
      removeEventListener("pointerup", onUp);
      setMoving(null);
      // A bubble pressed and let go where it was opens again; one dragged moves, its width still the open PiP's.
      if (bubble && Math.hypot(up.clientX - from.x, up.clientY - from.y) < 4) return setBubble(device, false);
      const near = spots && nearest(spots, now);
      if (near) now = { ...now, ...near };
      const middle = { x: now.x - room.left + now.w / 2, y: now.y - room.top + (bar + now.w * k) / 2 };
      const next = `${middle.y < room.height / 2 ? "t" : "b"}${middle.x < room.width / 2 ? "l" : "r"}` as Corner;
      placePip(device, next, bubble ? undefined : now.w, now);
    };
    addEventListener("pointermove", onMove);
    addEventListener("pointerup", onUp);
  }

  // The height is the bar's and the frame's own, from the device's shape.
  // Placed by theme.css's device-pip, which also keeps it no taller than the chat, GAP clear of its edges; in its
  // corner's stack at `offset`, in the column `aside` from the corner (Pips), kept inside the chat.
  const free = moving ?? (fit && { ...fit, w: width });
  const across = room ? clamp(aside, 0, room.width - 2 * GAP - width) : aside;
  // Its buttons go beside it, before it in the chat's right half, else on the side with room; with room on neither, inside it.
  const [w, x] = free ? [free.w, free.x] : room ? [Math.min(width, room.width - 2 * GAP), left ? room.left + GAP + across : room.right - GAP - across - Math.min(width, room.width - 2 * GAP)] : [width];
  const fits = (side: "before" | "after") => !room || x === undefined || (side === "before" ? x - room.left : room.right - x - w) >= BUTTONS;
  const bar = (x !== undefined && room ? x + w / 2 > room.left + room.width / 2 : !left) ? (fits("before") ? "before" : fits("after") ? "after" : "inside") : fits("after") ? "after" : fits("before") ? "before" : "inside";
  const place = free ? { "data-left": free.x, "data-top": free.y, "data-width": free.w } : { [`data-${left ? "left" : "right"}`]: GAP + across, [`data-${top ? "top" : "bottom"}`]: GAP + (room ? clamp(offset, 0, room.height - 2 * GAP - tall) : offset), "data-width": width };
  return (
    <>
    {moving?.spots?.map((spot, i) => (
      <div key={i} aria-hidden data-left={spot.x} data-top={spot.y} data-width={moving.w} data-height={moving.h} className={cx("device-spot pointer-events-none fixed rounded-card border-2 border-dashed", spot === moving.near ? "border-foreground bg-fill" : "border-input")} />
    ))}
    {/* Never part of the window's drag band, which Electron keeps over whatever is stacked on it (theme.css [D716]). */}
    <div
      ref={box}
      data-slot="device-pip"
      {...place}
      data-ratio={ratio}
      onPointerDown={(event) => start(event)}
      className={cx("device-pip app-no-drag pointer-events-auto flex flex-col", free ? "fixed" : "absolute", moving && !moving.handle ? "cursor-grabbing" : "cursor-grab")}
    >
      {/* No line or colour: only the cursor says it resizes. Under the device, drawn after: a body button standing past
          its edge takes the press there, the rest of the edge still resizes. */}
      {!bubble &&
        HANDLES.map((handle) => (
          <div key={handle.className} aria-hidden onPointerDown={(event) => start(event, handle)} className={cx("absolute", handle.className)}>
            {/* The bottom right one drawn, so it's found. */}
            {handle.x === 1 && handle.y === 1 && (
              <svg viewBox="0 0 10 10" className="size-2.5">
                <path d="M9 1 L1 9 M9 5 L5 9" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
              </svg>
            )}
          </div>
        ))}
      <PipWidth value={{ width: moving?.w ?? width, most, bar, bubble, toBubble: (to) => setBubble(device, to) }}>
        <DeviceView id={device} place="pip" active={active} />
      </PipWidth>
    </div>
    </>
  );
}

/**
 * The main window keeps every project's device windows to their layouts, open whichever project it shows (owner, 2026-12-07),
 * and hears one closed, moved or resized (D57).
 */
export function useDeviceWindows(): void {
  useViewsFromRust(true);
  const every = useEveryWindow();
  // A removed project's windows close; its saved layout stays, as before.
  const projects = useDaemon().projects?.map((each) => each.id).join("\n");
  useEffect(() => {
    if (!every || projects === undefined) return;
    const list = Object.entries(every).filter(([project]) => project === "" || projects.split("\n").includes(project)).flatMap(([project, each]) => each.windows.map((window) => ({ ...window, project })));
    window.brigadier?.deviceWindows(list.filter((each, at) => list.findIndex((other) => other.device === each.device) === at));
  }, [every, projects]);
  useEffect(() => window.brigadier?.onDeviceWindow((what, device, project, bounds) => windowHeard(device, project, what === "closed" ? undefined : bounds)), []);
}

/** A device's own window (D67): its header, then the card; it hears the layout as every window does. */
export function DeviceWindowPage({ device }: { device: string }) {
  useViewsFromRust();
  const { views, loaded } = useViews();
  // Its device gone from the layout's windows: closed, by the main page or, with that one gone, by itself.
  const placed = views.windows.some((each) => each.device === device);
  useEffect(() => {
    if (loaded && !placed) window.brigadier?.deviceWindowLeft();
  }, [loaded, placed]);
  return (
    <div className="flex h-dvh min-h-0 flex-col bg-background">
      <DeviceView id={device} place="window" />
    </div>
  );
}
