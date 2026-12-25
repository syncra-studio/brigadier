import { useEffect, useRef, useState } from "react";

import { Button } from "../components/button";
import { cx } from "../components/cx";
import { EmptyState } from "../components/empty-state";
import { ErrorLine } from "../components/error-line";
import { useDaemonStatus } from "../daemon";
import { useRowsWord } from "../daemon-hooks";
import { own } from "../shell/tab-store";
import { ChevronDown, Phone, Spinner } from "../icons";
import { DEVICE_WORDS as W, shortList, type Listed } from "../../../shared/device";
import { bootOnShow, DeviceView } from "./live";
import { PipWidth } from "./zoom";
import { MenusShown, useDetail } from "./menus";
import { keepUp, placePip, setExpanded, toPanel, useDeviceList, useEveryWindow, useLooks, useViews, useViewsFromRust, windowHeard } from "./views";

/*
 * Where device views live besides a main-area tab (simulator.md "Several device views at once"): the Devices panel, one
 * device shown at a time (D64); pictures in picture, small windows above every app (D51); windows of their own (D57).
 */

/** The Devices panel (D64): the device in front, its bar's picker switching it; with none, the user's devices to open. */
export function DevicesPanel({ active, owner }: { active: boolean; owner: string }) {
  const { views } = useViews();
  const front = views.active && views.tabs.includes(views.active) ? views.active : views.tabs[0];
  return (
    <div data-slot="devices-panel" data-resting={active ? undefined : ""} className="flex min-h-0 flex-1 flex-col">
      {front ? (
        // Each tab's view stays mounted and laid out, the ones behind invisible and paused on their last frame, so a switch
        // never starts one over (D101) nor redraws a resized canvas (D110).
        <div className="relative min-h-0 flex-1">
          {views.tabs.map((id) => (
            // Invisible keeps its video's last frame shown; with no transitions, as a button's would fade its inherited visibility,
            // leaving its bar over the front one's (theme.css undrawn).
            <div key={id} className={cx("absolute inset-0 flex flex-col", id !== front && "invisible **:transition-none!")}>
              <MenusShown value={active && id === front}>
                <DeviceView id={id} owner={owner} place="panel" active={active && id === front} onExpand={() => setExpanded(!views.expanded)} />
              </MenusShown>
            </div>
          ))}
        </div>
      ) : (
        <Empty active={active} owner={owner} />
      )}
    </div>
  );
}

/**
 * The panel with no device in it: the ones away in a window or PiP, each with Bring back, then the user's devices short
 * as the picker's (`shortList`), the rest under More devices; one click opens one, starting it if it's off.
 */
function Empty({ active, owner }: { active: boolean; owner: string }) {
  const { views, session } = useViews();
  // Keyed as the panel's live view keys its own (live.tsx).
  const key = owner ? own(owner) : session;
  const [listed] = useDevices(active, key);
  const looking = useLooks(key);
  const detailOf = useDetail();
  const all = Array.isArray(listed) ? listed : [];
  const running = (each: Listed) => Boolean(each.booted || each.booting);
  const { top, more } = shortList(all);
  const [showMore, setShowMore] = useState(false);
  const away = [...views.windows.map((each) => [each.device, "window"] as const), ...views.pips.map((each) => [each.device, "pip"] as const)];
  const open = (each: Listed) => (running(each) || bootOnShow.add(each.id), toPanel(each.id));
  const row = (each: Listed) => {
    const { detail, warn } = detailOf({ ...each, looking: looking(each.id) });
    return (
    <li key={each.id}>
      <button type="button" onClick={() => open(each)} className="group/row flex w-full cursor-pointer items-center gap-2.5 rounded-control px-2 py-2 text-start hover:bg-fill-subtle">
        <span className="flex size-7 shrink-0 items-center justify-center rounded-control bg-fill-subtle text-muted-foreground">
          {each.booting ? <Spinning className="size-icon-md" /> : <Phone className={cx("size-icon-md", /iPad|Tablet/.test(each.name) && "scale-x-125")} />}
        </span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-label">{each.name}</span>
          <span className="truncate text-xs text-muted-foreground">
            <span className={cx(warn && "text-warning")}>{each.booting ? `${each.os} · ${W.bootingNow}` : detail}</span>
          </span>
        </span>
        <span className="shrink-0 text-xs text-link opacity-0 group-hover/row:opacity-100 group-focus-visible/row:opacity-100">{running(each) ? W.open : W.start}</span>
      </button>
    </li>
    );
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto py-4">
      <div className="m-auto flex w-full max-w-80 flex-col gap-2 px-4">
        {away.map(([id, where]) => (
          <div key={id} className="flex items-center justify-between gap-2 rounded-control bg-fill-subtle px-3 py-2 text-xs">
            <span className="min-w-0 truncate text-muted-foreground">{W.away(all.find((each) => each.id === id)?.name ?? W.unnamed, where)}</span>
            <Button size="xs" variant="soft" onClick={() => toPanel(id)}>
              {W.bringBack}
            </Button>
          </div>
        ))}
        {listed === undefined ? (
          <EmptyState variant="centered" icon={Spinning} title={W.finding} />
        ) : !Array.isArray(listed) ? (
          <ErrorLine error={listed.error} wrap />
        ) : all.length === 0 ? (
          <EmptyState variant="centered" icon={Phone} title={W.noDevices} detail={W.noDevicesLine} />
        ) : (
          <>
            <span className={cx("px-2 text-xs font-medium text-muted-foreground", away.length > 0 && "pt-2")}>{W.yourDevices}</span>
            <ul className="flex flex-col gap-0.5">
              {top.map(row)}
              {more.length > 0 && (
                <li>
                  <button type="button" aria-expanded={showMore} onClick={() => setShowMore(!showMore)} className="flex w-full cursor-pointer items-center gap-1 rounded-control px-2 py-1.5 text-xs text-muted-foreground hover:bg-fill-subtle">
                    {W.moreDevices}
                    <ChevronDown className={cx("size-icon-xs", !showMore && "-rotate-90")} />
                  </button>
                </li>
              )}
              {showMore && more.map(row)}
            </ul>
          </>
        )}
      </div>
    </div>
  );
}

/** Every device on this machine, listed afresh while the panel shows. */
function useDevices(active: boolean, session: string) {
  const { daemon } = useDaemonStatus();
  const [listed, list] = useDeviceList(session);
  useEffect(() => {
    if (daemon) list();
  }, [daemon, list]);
  useEffect(() => {
    if (!daemon || !active) return;
    const again = setInterval(list, 5000);
    return () => clearInterval(again);
  }, [daemon, active, list]);
  return [listed, list] as const;
}

const Spinning = ({ className }: { className?: string }) => <Spinner className={cx(className, "motion-safe:animate-spin")} />;

/**
 * The main window keeps every active session's detached device windows open, whichever chat shows,
 * and hears one closed, moved or resized.
 */
export function useDeviceWindows(): void {
  useViewsFromRust(true);
  const every = useEveryWindow();
  // The chat in front's pictures in picture, windows of their own above every app; new ones at their corner.
  const { views, session: shown } = useViews();
  const pips = JSON.stringify(views.pips.map(({ device, corner, width, x, y }) => ({ device, x: x ?? 0, y: y ?? 0, w: width + 16, h: Math.round(width * 2.2 + 100), session: shown, pip: true, ...(x === undefined && { corner }) })));
  const liveSessions = useRowsWord((all) => (all ? all.filter((each) => !each.archived).map((each) => each.id).join("\n") : "\0"));
  useEffect(() => {
    if (!every || liveSessions === "\0") return;
    const live = new Set(liveSessions.split("\n").filter(Boolean));
    const list = Object.entries(every)
      .filter(([session]) => session.startsWith("@home") || live.has(session))
      .flatMap(([session, each]) => each.windows.map((win) => ({ ...win, session })));
    const all = [...JSON.parse(pips), ...list];
    window.brigadier?.deviceWindows(all.filter((each, at) => all.findIndex((other) => other.device === each.device) === at));
  }, [every, liveSessions, pips]);
  // A PiP moved is kept where it was left; one closed by the system goes home to the panel.
  const corners = useRef(views.pips);
  corners.current = views.pips;
  useEffect(
    () =>
      window.brigadier?.onDeviceWindow((what, device, session, bounds, pip) => {
        if (!pip) return windowHeard(device, session, what === "closed" ? undefined : bounds);
        const was = corners.current.find((each) => each.device === device);
        if (what === "closed") return void (was && toPanel(device));
        if (was && bounds) placePip(device, was.corner, was.width, { x: bounds.x, y: bounds.y });
      }),
    [],
  );
}

/**
 * A device's own window, or its picture in picture's (`pip`): the device alone, on the window's ground or, a PiP, on
 * none, a press on the bare ground going through to the app under it.
 */
export function DeviceWindowPage({ device, pip }: { device: string; pip?: boolean }) {
  useViewsFromRust();
  const { views, loaded, session } = useViews();
  // Its device gone from the layout's windows: closed, by the main page or, with that one gone, by itself.
  const own = pip ? views.pips.find((each) => each.device === device) : undefined;
  const placed = pip ? Boolean(own) : views.windows.some((each) => each.device === device);
  useEffect(() => {
    if (loaded && !placed) window.brigadier?.deviceWindowLeft();
  }, [loaded, placed]);
  useEffect(() => {
    if (!pip) return;
    document.body.classList.replace("bg-background", "bg-transparent");
    // Ground is what's marked so: over it, presses go through; over the phone, its bar and pill, they're the PiP's.
    let through: boolean | undefined;
    const heard = (event: MouseEvent) => {
      const under = document.elementFromPoint(event.clientX, event.clientY);
      const now = !under || under === document.documentElement || under === document.body || under.hasAttribute("data-ground");
      if (now !== through) window.brigadier?.deviceWindowSet?.({ through: (through = now) });
    };
    // Dragged by anything but its live screen and its controls, as macOS's own PiP is: the window follows the pointer.
    // A native drag region would take the presses the lines above need, so the page moves it.
    let drag: { x: number; y: number; dx: number; dy: number; moved: boolean } | undefined;
    let dropped = 0;
    const down = (event: PointerEvent) => {
      const at = event.target instanceof Element ? event.target : null;
      if (event.button !== 0 || !at || at.closest("[data-screen], button, a, input, select, textarea, [role=menuitem], [role=switch], [data-slot=popover-content], [data-slot=dropdown-menu-content], [data-slot=device-logs]")) return;
      drag = { x: event.screenX, y: event.screenY, dx: window.screenX - event.screenX, dy: window.screenY - event.screenY, moved: false };
    };
    const move = (event: PointerEvent, done = false) => {
      if (!drag || (!drag.moved && Math.hypot(event.screenX - drag.x, event.screenY - drag.y) < 4)) return;
      drag.moved = true;
      window.brigadier?.deviceWindowSet?.({ move: { x: event.screenX + drag.dx, y: event.screenY + drag.dy, done } });
    };
    const up = (event: PointerEvent) => {
      if (drag?.moved) (move(event, true), keepUp(device), (dropped = event.timeStamp));
      drag = undefined;
    };
    // The click a drag ends with isn't one.
    const click = (event: MouseEvent) => void (event.timeStamp - dropped < 300 && (event.stopPropagation(), event.preventDefault()));
    const on = [["mousemove", heard], ["pointerdown", down], ["pointermove", move], ["pointerup", up], ["pointercancel", up], ["click", click]] as const;
    for (const [name, listen] of on) addEventListener(name, listen as EventListener, true);
    return () => on.forEach(([name, listen]) => removeEventListener(name, listen as EventListener, true));
  }, [pip, device]);
  if (pip)
    return (
      <div data-ground className="flex min-h-dvh items-start justify-center">
        <PipWidth value={{ width: own?.width ?? 180 }}>
          <DeviceView owner={session} id={device} place="pip" />
        </PipWidth>
      </div>
    );
  return (
    <div className="flex h-dvh min-h-0 flex-col bg-background">
      <DeviceView owner={session} id={device} place="window" />
    </div>
  );
}
