import { useEffect } from "react";

import { cx } from "../components/cx";
import { TooltipIconButton } from "../components/icon-button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "../components/menu";
import { useDaemon } from "../daemon";
import { Plus } from "../icons";
import { setPanelDevice } from "../panel/memory";
import { openSettings } from "../settings/shell";
import { own } from "../shell/tab-store";
import { DEVICE_WORDS as W } from "../../../shared/device";
import { bootOnShow } from "./live";
import { BootingRow, DeviceRow, KEEP, SURFACE, Unbooted } from "./menus";
import { showTab, toPanel, useDeviceList, useDeviceName, useEveryWindow, useViews, whereIs, type Where } from "./views";

/** Every device on this machine, listed afresh when asked. */
export function useDevices(active: boolean) {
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
  return <DeviceRow name={name ?? known ?? W.unnamed} detail={placement} onClick={reveal} />;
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
      setPanelDevice(owner, true);
      return;
    }
    if (views.expanded) setPanelDevice(owner, false);
  };

  return (
    <DropdownMenu onOpenChange={(isOpen) => isOpen && list()}>
      <DropdownMenuTrigger render={<TooltipIconButton tooltip="Attach a device" size="icon-md" className="shrink-0" />}>
        <Plus />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" collisionAvoidance={KEEP} className={cx("min-w-64", SURFACE)}>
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
        {booting.map((each) => (
          <BootingRow key={each.id} device={each} onClick={() => toPanel(each.id)} />
        ))}
        {booted.map((each) => {
          const otherLease = each.lease && each.lease !== key ? sessionTitle(each.lease) : undefined;
          return <DeviceRow key={each.id} name={each.name} detail={otherLease ? W.inUseBy(otherLease) : `${each.os} · ${W.booted}`} warn={Boolean(otherLease)} onClick={() => toPanel(each.id)} />;
        })}
        {resting.length > 0 && <DropdownMenuLabel>{W.available}</DropdownMenuLabel>}
        <Unbooted devices={resting} pick={(id) => (bootOnShow.add(id), toPanel(id))} />
        {(open.length > 0 || otherWindows.length > 0 || unopened.length > 0) && <DropdownMenuSeparator />}
        <DropdownMenuItem onClick={() => openSettings("simulators")}>{W.manageSimulators}</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
