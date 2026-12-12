import { useEffect } from "react";

import { cx } from "../components/cx";
import { TooltipIconButton } from "../components/icon-button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuShortcut, DropdownMenuTrigger } from "../components/menu";
import { useDaemon } from "../daemon";
import { Plus } from "../icons";
import { setPanelOpen, setPanelView } from "../panel/memory";
import { openSettings } from "../settings/shell";
import { own } from "../shell/tab-store";
import { DEVICE_WORDS as W } from "../../../shared/device";
import { bootOnShow } from "./live";
import { BootingRow, KEEP, SURFACE, Unbooted } from "./menus";
import { showTab, toPanel, useDeviceList, useDeviceName, useEveryWindow, useViews, whereIs, type Where } from "./views";

/** Every device on this machine, listed afresh when asked. */
function useDevices(active: boolean) {
  const { daemon } = useDaemon();
  const [listed, list] = useDeviceList();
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

const OPEN_PLACEMENT: Record<Where, string> = { panel: W.inPanel, pip: W.pip, window: "Detached window" };

function OpenDeviceRow({ id, name, placement, reveal }: { id: string; name?: string; placement: string; reveal: () => void }) {
  const known = useDeviceName(id);
  return (
    <DropdownMenuItem onClick={reveal} className="gap-3">
      <span className="min-w-0 flex-1 truncate">{name ?? known ?? W.unnamed}</span>
      <DropdownMenuShortcut className="max-w-44 truncate" title={placement}>{placement}</DropdownMenuShortcut>
    </DropdownMenuItem>
  );
}

/** Show an open device from the Devices panel, or attach/boot an existing one from the shared pool. */
export function DevicePanelPicker({ active, owner }: { active: boolean; owner: string }) {
  const { rows } = useDaemon();
  const { views, loaded, session } = useViews();
  const [listed, list] = useDevices(active);
  const devices = Array.isArray(listed) ? listed : [];
  const every = useEveryWindow();
  const key = own(owner);
  const sessionTitle = (id: string) => rows?.find((each) => each.id === id)?.title || (id.startsWith("@home") ? "New chat" : W.agent);

  const open = [...new Set([...views.tabs, ...views.pips.map((each) => each.device), ...views.windows.map((each) => each.device)])];
  const otherWindows = Object.entries(every ?? {}).flatMap(([id, { windows }]) => {
    if (id === session || !windows.length) return [];
    return windows.map((win) => ({ device: win.device, ownerTitle: sessionTitle(id) }));
  });
  const unopened = loaded ? devices.filter((each) => !open.includes(each.id)) : [];
  const [booting, booted, resting] = [
    unopened.filter((each) => each.booting),
    unopened.filter((each) => each.booted && !each.booting),
    unopened.filter((each) => !each.booted && !each.booting),
  ];
  const status =
    listed && !Array.isArray(listed)
      ? listed.error
      : !loaded || !listed
        ? "Loading devices…"
        : !open.length && !devices.length && !otherWindows.length
          ? W.noDevices
          : undefined;

  const reveal = (device: string, place: Where) => {
    if (place === "window") return window.brigadier?.focusDeviceWindow(device);
    if (place === "panel") {
      showTab(device);
      setPanelView(owner, "device");
      return;
    }
    if (views.expanded) setPanelOpen(owner, false);
  };

  return (
    <DropdownMenu onOpenChange={(isOpen) => isOpen && list()}>
      <DropdownMenuTrigger render={<TooltipIconButton tooltip="Attach a device" size="icon-md" className="shrink-0" />}>
        <Plus />
      </DropdownMenuTrigger>
      <DropdownMenuContent native={false} align="end" collisionAvoidance={KEEP} className={cx("min-w-64", SURFACE)}>
        {(open.length > 0 || otherWindows.length > 0) && <DropdownMenuLabel>Open devices</DropdownMenuLabel>}
        {open.map((id) => {
          const place = whereIs(views, id);
          return place && <OpenDeviceRow key={id} id={id} name={devices.find((each) => each.id === id)?.name} placement={OPEN_PLACEMENT[place]} reveal={() => reveal(id, place)} />;
        })}
        {otherWindows.map(({ device, ownerTitle }) => (
          <OpenDeviceRow
            key={`win-${device}`}
            id={device}
            name={devices.find((each) => each.id === device)?.name}
            placement={`${OPEN_PLACEMENT.window} · ${ownerTitle}`}
            reveal={() => window.brigadier?.focusDeviceWindow(device)}
          />
        ))}
        {status && <DropdownMenuLabel>{status}</DropdownMenuLabel>}
        {booting.length > 0 && <DropdownMenuLabel>{W.bootingNow}</DropdownMenuLabel>}
        {booting.map((each) => (
          <BootingRow key={each.id} device={each} onClick={() => toPanel(each.id)} />
        ))}
        {booted.length > 0 && <DropdownMenuLabel>{W.booted}</DropdownMenuLabel>}
        {booted.map((each) => {
          const otherLease = each.lease && each.lease !== key ? sessionTitle(each.lease) : undefined;
          return (
            <DropdownMenuItem key={each.id} onClick={() => toPanel(each.id)}>
              <span className="flex w-4 shrink-0 justify-center">
                <span className={cx("size-1.5 rounded-full", otherLease ? "bg-warning" : "bg-success")} />
              </span>
              <span className="min-w-0 flex-1 truncate">{each.name}</span>
              <DropdownMenuShortcut className="max-w-36 truncate" title={otherLease ? W.inUseBy(otherLease) : each.os}>
                {otherLease ? W.inUseBy(otherLease) : each.os}
              </DropdownMenuShortcut>
            </DropdownMenuItem>
          );
        })}
        {resting.length > 0 && <DropdownMenuLabel>{W.available}</DropdownMenuLabel>}
        <Unbooted devices={resting} pick={(id) => (bootOnShow.add(id), toPanel(id))} />
        {(open.length > 0 || otherWindows.length > 0 || unopened.length > 0) && <DropdownMenuSeparator />}
        <DropdownMenuItem onClick={() => openSettings("simulators")}>{W.manageSimulators}</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
