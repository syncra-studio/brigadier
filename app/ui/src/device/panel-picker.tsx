import { useEffect, useState } from "react";

import { cx } from "../components/cx";
import { TooltipIconButton } from "../components/icon-button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuShortcut, DropdownMenuTrigger } from "../components/menu";
import { ask, useDaemon } from "../daemon";
import { draftKey, newSession } from "../home/start";
import { Plus } from "../icons";
import { setPanelOpen, setPanelView } from "../panel/memory";
import { useProjects } from "../projects/projects";
import { openSettings } from "../settings/shell";
import { openTab, own } from "../shell/tab-store";
import { DEVICE_WORDS as W, type Listed, type Platform } from "../../../shared/device";
import { useAddDevice } from "./add";
import { openChat } from "./driver";
import { bootOnShow } from "./live";
import { BootingRow, MAC, KEEP, SURFACE, Unbooted } from "./menus";
import { closeTab, setBubble, showTab, swap, toPanel, useDeviceList, useDeviceName, useEveryWindow, useViews, whereIs, type DeviceWindow, type Where } from "./views";

/** Every device, listed afresh when asked; each one's holder goes to the store (D75). */
function useDevices(active: boolean) {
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
  return [listed, list] as const;
}

const OPEN_PLACEMENT: Record<Where, string> = { panel: W.inPanel, tab: "Main tab", pip: W.pip, window: "Detached window" };

function OpenDeviceRow({ id, name, placement, reveal }: { id: string; name?: string; placement: string; reveal: () => void }) {
  const known = useDeviceName(id);
  return (
    <DropdownMenuItem onClick={reveal}>
      <span className="min-w-0 flex-1 truncate">{name ?? known ?? W.unnamed}</span>
      <DropdownMenuShortcut className="max-w-40 truncate" title={placement}>{placement}</DropdownMenuShortcut>
    </DropdownMenuItem>
  );
}

/** The window layout supplies the ids, and the owning project's device list supplies their names. */
function OtherDeviceWindows({ project, name, windows }: { project: string; name: string; windows: DeviceWindow[] }) {
  const { daemon } = useDaemon();
  const [devices, setDevices] = useState<Listed[]>();
  const ids = JSON.stringify(windows.map(({ device }) => device));
  useEffect(() => {
    if (!daemon) return;
    let current = true;
    ask({ op: "sim_devices", project }, (reply) => {
      if (current) setDevices(reply.ok ? reply.devices : []);
    });
    return () => {
      current = false;
    };
  }, [daemon, project, ids]);
  if (!devices) return <DropdownMenuLabel>Loading devices…</DropdownMenuLabel>;
  return windows.map(({ device }) => {
    const listed = devices.find(({ id }) => id === device);
    return listed && <OpenDeviceRow key={device} id={device} name={listed.name} placement={`${OPEN_PLACEMENT.window} · ${name}`} reveal={() => window.brigadier?.focusDeviceWindow(device)} />;
  });
}

/** Show an open device from the Devices panel, or add one. */
export function DevicePanelPicker({ active, owner }: { active: boolean; owner: string }) {
  const { views, loaded, project } = useViews();
  const [listed, list] = useDevices(active);
  const devices = Array.isArray(listed) ? listed : [];
  const every = useEveryWindow();
  const projects = useProjects();
  // A device added since the list was read (Add simulator, Add emulator) is read again for its name.
  const unknown = views.tabs.some((id) => !devices.some((each) => each.id === id));
  useEffect(() => {
    if (unknown) list();
  }, [unknown, views.tabs.length, list]);
  const open = [...new Set([
    ...views.tabs,
    ...views.mains.map((each) => each.device),
    ...views.pips.map((each) => each.device),
    ...views.windows.map((each) => each.device),
  ])];
  const otherWindows = Object.entries(every ?? {}).flatMap(([id, { windows }]) => {
    if (id === project || !windows.length) return [];
    const name = id ? projects?.find((each) => each.id === id)?.name : "Chats";
    return name ? [{ id, name, windows }] : [];
  });
  const unopened = loaded ? devices.filter((each) => !open.includes(each.id)) : [];
  const [booting, booted, resting] = [unopened.filter((each) => each.booting), unopened.filter((each) => each.booted && !each.booting), unopened.filter((each) => !each.booted && !each.booting)];
  const status = listed && !Array.isArray(listed) ? listed.error
    : !loaded || !listed ? "Loading devices…"
    : !open.length && !devices.length && !otherWindows.length ? W.noDevices
    : undefined;
  const reveal = (device: string, place: Where) => {
    if (place === "window") return window.brigadier?.focusDeviceWindow(device);
    if (place === "panel") {
      showTab(device);
      setPanelView(owner, "device");
      return;
    }
    if (views.expanded) setPanelOpen(owner, false);
    if (place === "pip") {
      if (views.pips.find((each) => each.device === device)?.bubble) setBubble(device, false);
      return;
    }
    const target = views.mains.find((each) => each.device === device)?.owner;
    if (target && target !== own(owner)) {
      if (target === draftKey({ project: project || null })) newSession(project || null);
      else openChat(target);
    }
    openTab(target || owner, "device", device);
  };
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
    <>
      <DropdownMenu onOpenChange={(open) => open && list()}>
        <DropdownMenuTrigger render={<TooltipIconButton tooltip="Show or add a device" size="icon-md" className="shrink-0" />}>
          <Plus />
        </DropdownMenuTrigger>
        {/* Its end under "+", never flipped: "+" sits at the panel's end once tabs fill the row. */}
        <DropdownMenuContent native={false} align="end" collisionAvoidance={KEEP} className={cx("min-w-60", SURFACE)}>
          {(open.length > 0 || otherWindows.length > 0) && <DropdownMenuLabel>Open devices</DropdownMenuLabel>}
          {open.map((id) => {
            const place = whereIs(views, id);
            return place && <OpenDeviceRow key={id} id={id} name={devices.find((each) => each.id === id)?.name} placement={OPEN_PLACEMENT[place]} reveal={() => reveal(id, place)} />;
          })}
          {otherWindows.map(({ id, name, windows }) => <OtherDeviceWindows key={id} project={id} name={name} windows={windows} />)}
          {status && <DropdownMenuLabel>{status}</DropdownMenuLabel>}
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
          {(open.length > 0 || otherWindows.length > 0 || unopened.length > 0) && <DropdownMenuSeparator />}
          {MAC && <DropdownMenuItem onClick={() => add("ios")}>{W.addSimulator}</DropdownMenuItem>}
          <DropdownMenuItem onClick={() => add("android")}>{W.addEmulator}</DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onClick={() => openSettings("simulators")}>Simulator setup…</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {adder.dialog}
    </>
  );
}
